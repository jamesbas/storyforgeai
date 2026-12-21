import { randomUUID } from "node:crypto";
import path from "node:path";
import type { WangpClient } from "@/lib/wangp/client";
import type { WangpJob, WangpModel, WangpModelSchema } from "@/lib/schemas/wangp";
import { FILESYSTEM_READS_FLAG, WangpMcpTransport } from "@/lib/wangp/mcp/transport";
import { asRecord, normalizeJob, normalizeModel, normalizeModelSchema } from "@/lib/wangp/mcp/normalize";
import { toWangpSettings, type FieldMap } from "@/lib/wangp/mcp/aliases";
import { produces } from "@/lib/wangp/model-router";
import { parseProfileSummaries, type AcceleratorProfileSummary } from "@/lib/wangp/accelerator-profile";
import { logEvent } from "@/lib/telemetry";

/** How long a catalogue listing stays good. Matches the LoRA catalogue. */
const MODEL_CACHE_TTL_MS = 60_000;

/**
 * How many models one `wangp_list_models` call returns.
 *
 * WanGP clamps the argument with `max(1, min(limit, 10))` and defaults it to
 * ten, so asking for more is silently ignored. Ten is the whole page.
 */
const MODEL_PAGE_SIZE = 10;

/** MCP v2 uses opaque cursors and allows up to one hundred rows per search. */
const V2_MODEL_PAGE_SIZE = 100;

/** A stop so a server that ignores `offset` cannot page for ever. */
const MAX_DISCOVERED_MODELS = 2_000;

/** Return a resumable job before the MCP SDK's one-minute default deadline. */
const V2_INITIAL_WAIT_SECONDS = 30;
const V2_INITIAL_REQUEST_TIMEOUT_MS = 45_000;

function nestedRecord(value: unknown, keys: string[]): Record<string, unknown> {
  const record = asRecord(value) ?? {};
  for (const key of keys) {
    const nested = asRecord(record[key]);
    if (nested) return nested;
  }
  return record;
}

function waitIsForced(value: unknown): boolean {
  const visit = (candidate: unknown): boolean => {
    const record = asRecord(candidate);
    if (!record) return false;
    if (asRecord(record.wait)?.const === true) return true;
    return Object.entries(record).some(([key, child]) => key !== "examples" && visit(child));
  };
  return visit(value);
}

/**
 * Live WanGP MCP client (spec Section 23).
 *
 * Implements the same `WangpClient` interface as `MockWangpClient`, so the
 * agent, service, and UI layers are unchanged. All WanGP field-name drift is
 * absorbed by `mcp/aliases.ts` + `mcp/normalize.ts`.
 */
export class LiveWangpClient implements WangpClient {
  readonly mode = "live" as const;

  private readonly transport: WangpMcpTransport;
  private readonly metadataCache = new Map<string, Record<string, unknown>>();
  private readonly schemaCache = new Map<string, { schema: WangpModelSchema; fieldMap: FieldMap }>();
  /**
   * The catalogue, cached briefly rather than for the life of the process.
   *
   * Availability is mutable state: it flips the moment WanGP finishes fetching
   * a model's weights. Cached permanently, a model downloaded while
   * StoryForgeAI was running stayed "not installed" in every picker until the
   * app was restarted — with WanGP itself reporting it available the whole
   * time. Sixty seconds matches the LoRA catalogue, which was given a TTL for
   * the same reason. The metadata and schema caches are left alone, so a
   * refresh costs one call rather than one per model.
   */
  private modelCache?: { at: number; models: WangpModel[] };

  /** The discovery walk in flight, so parallel callers share one. */
  private modelRefresh?: Promise<WangpModel[]>;
  private contractVersion?: Promise<1 | 2>;
  private asyncGeneration?: Promise<boolean>;

  constructor(endpoint: string) {
    this.transport = new WangpMcpTransport(endpoint);
  }

  async health(): Promise<boolean> {
    try {
      return (await this.transport.ping()).connected;
    } catch (err) {
      logEvent("wangp.health.failed", { message: err instanceof Error ? err.message : "unknown" });
      return false;
    }
  }

  /**
   * The catalogue, answered from cache the moment there is one.
   *
   * A cold walk is one MCP call per ten models — around fifteen for a WanGP
   * install of any size — so waiting for it stalled every visit to project
   * settings that fell outside the TTL. An expired copy is handed back and
   * refreshed behind the caller instead: the picker opens instantly, and a
   * model that finished downloading appears on the next read or on Refresh.
   */
  async listModels(mainOutput?: "image" | "video" | "audio"): Promise<WangpModel[]> {
    const cached = this.modelCache;
    if (!cached || Date.now() - cached.at >= MODEL_CACHE_TTL_MS) {
      const refresh = this.refreshModels();
      // Nothing to show on the first load, so that one waits. A failed
      // background walk leaves the stale copy standing and is retried by the
      // next caller.
      if (!cached) await refresh;
      else void refresh.catch(() => undefined);
    }

    const models = this.modelCache?.models ?? [];
    return mainOutput ? models.filter((m) => produces(m, mainOutput)) : models;
  }

  /** One walk at a time, however many callers are waiting on it. */
  private refreshModels(): Promise<WangpModel[]> {
    if (!this.modelRefresh) {
      this.modelRefresh = this.discoverModels()
        .then((models) => {
          this.modelCache = { at: Date.now(), models };
          return models;
        })
        .finally(() => {
          this.modelRefresh = undefined;
        });
    }
    return this.modelRefresh;
  }

  private async discoverModels(): Promise<WangpModel[]> {
    const { entries, pages } = await this.listModelEntries();

    const models: WangpModel[] = [];
    for (const entry of entries) {
      // Discovery payloads often omit media_inputs; enrich only when needed so
      // a large model catalog does not trigger a metadata call per model.
      const source = asRecord(entry);
      const modelType =
        typeof source?.model_type === "string"
          ? source.model_type
          : typeof source?.modelType === "string"
            ? source.modelType
            : undefined;
      const needsMetadata = Boolean(modelType) && !source?.media_inputs && !source?.mediaInputs;
      const metadata = needsMetadata ? await this.getMetadata(modelType!) : undefined;

      const model = normalizeModel(entry, metadata);
      if (model) models.push(model);
    }

    logEvent("wangp.discovery", { mode: "live", count: models.length, pages, listed: entries.length });
    return models;
  }

  /**
   * Every model the server has, gathered a page at a time.
   *
   * WanGP capped `wangp_list_models` at ten records per call and made ten the
   * default. One unpaged request therefore returns the first ten model types
   * alphabetically — nine music models and one video model — which is how a
   * 216-model catalogue turned into an empty picker with no error anywhere.
   */
  private async listModelEntries(): Promise<{ entries: unknown[]; pages: number }> {
    if ((await this.getContractVersion()) === 2) return this.listModelEntriesV2();

    const entries: unknown[] = [];
    const seen = new Set<string>();
    let pages = 0;

    /** New rows in this page. Zero means the server is repeating itself. */
    const collect = (raw: unknown): { added: number; size: number } => {
      const page = Array.isArray(raw) ? raw : [];
      let added = 0;
      for (const entry of page) {
        const source = asRecord(entry);
        const key = source?.model_type ?? source?.modelType;
        const id = typeof key === "string" && key ? key : undefined;
        // A row with no model type cannot be de-duplicated, and normalizeModel
        // will drop it anyway.
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        entries.push(entry);
        added += 1;
      }
      return { added, size: page.length };
    };

    for (let offset = 0; offset < MAX_DISCOVERED_MODELS; offset += MODEL_PAGE_SIZE) {
      let raw: unknown;
      try {
        raw = await this.transport.call("wangp_list_models", {
          include_availability: true,
          limit: MODEL_PAGE_SIZE,
          offset,
        });
      } catch (err) {
        // A server predating these arguments rejects them outright — and has no
        // cap, so one plain call is the entire catalogue.
        if (offset > 0) throw err;
        logEvent("wangp.discovery.unpaged", {
          reason: err instanceof Error ? err.message : "unknown",
        });
        collect(await this.transport.call("wangp_list_models", { include_availability: true }));
        return { entries, pages: 1 };
      }

      pages += 1;
      const { added, size } = collect(raw);
      // A short page is the end of the catalogue. A page longer than we asked
      // for, or one carrying nothing new, is a server ignoring the arguments —
      // in both cases there is nothing further to ask for.
      if (size < MODEL_PAGE_SIZE || size > MODEL_PAGE_SIZE || added === 0) break;
    }

    return { entries, pages };
  }

  private async getContractVersion(): Promise<1 | 2> {
    if (!this.contractVersion) {
      const detection = this.transport
        .findTool(["wangp_models", "wangp_list_models"])
        .then((tool): 1 | 2 => (tool === "wangp_models" ? 2 : 1))
        .catch((err) => {
          if (this.contractVersion === detection) this.contractVersion = undefined;
          throw err;
        });
      this.contractVersion = detection;
    }
    return this.contractVersion;
  }

  private async listModelEntriesV2(): Promise<{ entries: unknown[]; pages: number }> {
    const entries: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;

    do {
      const raw = await this.transport.call("wangp_models", {
        action: "search",
        arguments: {
          limit: V2_MODEL_PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        },
      });
      const result = asRecord(raw);
      const page = Array.isArray(raw)
        ? raw
        : ([result?.models, result?.results, result?.items, result?.entries].find(Array.isArray) ?? []);

      let added = 0;
      for (const entry of page) {
        const source = asRecord(entry);
        const key = source?.model_type ?? source?.modelType;
        if (typeof key !== "string" || !key || seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
        added += 1;
      }

      pages += 1;
      const next = result?.next_cursor;
      cursor = result?.has_more === true && typeof next === "string" && next ? next : undefined;
      if (added === 0) cursor = undefined;
    } while (cursor && entries.length < MAX_DISCOVERED_MODELS);

    return { entries, pages };
  }


  /**
   * Drop the cached catalogue, for an explicit refresh.
   *
   * A walk already in flight is left alone — it started after the reset was
   * asked for in every case that matters, and its result is as fresh as one
   * begun now.
   */
  resetModelCache(): void {
    this.modelCache = undefined;
  }

  /**
   * Whether this server accepts a file path where a reference image is wanted.
   *
   * `wangp_list_files` proves that reads are enabled when advertised. Its
   * absence is inconclusive: newer WanGP builds can accept generation paths
   * without exposing the file-browser tool. A real refusal is still explained
   * by the generation transport without spending a render on this probe.
   */
  async allowsFilesystemPaths(): Promise<boolean | undefined> {
    return (await this.transport.findTool(["wangp_list_files"])) ? true : undefined;
  }

  async getModelSchema(modelType: string): Promise<WangpModelSchema> {
    return (await this.resolveSchema(modelType)).schema;
  }

  async generate(settings: Record<string, unknown>): Promise<WangpJob> {
    const modelType = settings.model_type;
    if (typeof modelType !== "string" || !modelType) {
      throw new Error("WanGP generate requires a model_type in the settings manifest.");
    }

    const { fieldMap } = await this.resolveSchema(modelType);
    const canonical = this.applyImagePromptType({ ...settings }, fieldMap);
    const payload = toWangpSettings(canonical, fieldMap);
    payload.model_type = modelType;

    if ((await this.getContractVersion()) === 2) {
      const contract = await this.generationContract();
      const asyncEnabled = contract.async;
      const options = asyncEnabled
        ? { wait: false }
        : { wait: true, timeout_s: V2_INITIAL_WAIT_SECONDS, event_limit: 20 };
      const raw = await this.transport.call(
        "wangp_generate",
        contract.form === "settings"
          ? { settings: payload, ...options }
          : { action: "generate", arguments: { source: payload, ...options } },
        asyncEnabled ? undefined : { timeout: V2_INITIAL_REQUEST_TIMEOUT_MS },
      );
      const source = asRecord(raw);
      const jobId = source?.job_id ?? source?.jobId ?? source?.id;
      if (asyncEnabled) {
        if (typeof jobId !== "string" || !jobId) {
          throw new Error("WanGP did not return a job id.");
        }
        return { id: jobId, status: "submitted", progress: 0, generatedFiles: [], errors: [] };
      }
      return this.resolveJob(raw, typeof jobId === "string" && jobId ? jobId : `sync-${randomUUID()}`);
    }

    const raw = asRecord(await this.transport.call("wangp_generate", { source: payload, wait: false }));
    const jobId = raw?.job_id ?? raw?.jobId ?? raw?.id;
    if (typeof jobId !== "string" || !jobId) {
      throw new Error("WanGP did not return a job id.");
    }

    return { id: jobId, status: "submitted", progress: 0, generatedFiles: [], errors: [] };
  }

  async getJob(jobId: string): Promise<WangpJob> {
    if ((await this.getContractVersion()) === 2) {
      return this.resolveJob(
        await this.transport.call("wangp_session", {
          action: "get_job",
          arguments: { job_id: jobId },
        }),
        jobId,
      );
    }
    return this.resolveJob(await this.transport.call("wangp_get_job", { job_id: jobId }), jobId);
  }

  private async resolveJob(raw: unknown, fallbackId: string): Promise<WangpJob> {
    const job = normalizeJob(raw, fallbackId);
    if (job.status !== "completed") return job;
    if (!job.generatedFiles.length) {
      throw new Error(`WanGP job ${job.id} completed but returned no final media outputs.`);
    }
    const isAbsolute = (value: string) => path.isAbsolute(value) || path.win32.isAbsolute(value);
    const generatedFiles = await Promise.all(job.generatedFiles.map(async (reference) => {
      if (isAbsolute(reference)) return reference;
      const info = asRecord(await this.transport.call("wangp_io", {
        action: "info",
        arguments: { path: reference },
      }));
      if (info?.status === "error" || info?.error) {
        throw new Error(
          `WanGP could not resolve output ${reference} for job ${job.id}: ${String(info.error ?? "file lookup failed")}`,
        );
      }
      if (typeof info?.path !== "string" || !isAbsolute(info.path)) {
        throw new Error(
          `WanGP did not return a filesystem path for output ${reference} of job ${job.id}. ` +
            `Enable filesystem reads with ${FILESYSTEM_READS_FLAG} (Read Everywhere), ` +
            "and ensure WANGP_OUTPUT_DIR points to the outputs folder accessible to StoryForgeAI.",
        );
      }
      return info.path;
    }));
    return { ...job, generatedFiles };
  }

  async cancelJob(jobId: string): Promise<WangpJob> {
    if ((await this.getContractVersion()) === 2) {
      await this.transport.call("wangp_session", {
        action: "cancel_job",
        arguments: { job_id: jobId },
      });
      return {
        id: jobId,
        status: "cancelled",
        progress: 0,
        generatedFiles: [],
        errors: [],
      };
    }
    await this.transport.call("wangp_cancel_job", { job_id: jobId });
    return this.getJob(jobId).catch(() => ({
      id: jobId,
      status: "cancelled" as const,
      progress: 0,
      generatedFiles: [],
      errors: [],
    }));
  }

  async listAcceleratorProfiles(modelType: string): Promise<AcceleratorProfileSummary[]> {
    // v1 servers predate the profiles action; they simply offer none.
    if ((await this.getContractVersion()) !== 2) return [];
    const result = await this.transport.call("wangp_model", {
      model_type: modelType,
      action: "profiles",
      arguments: {},
    });
    return parseProfileSummaries(result);
  }

  async getAcceleratorProfile(
    modelType: string,
    profileId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const offered = await this.listAcceleratorProfiles(modelType);
    if (!offered.some((profile) => profile.id === profileId)) return undefined;
    const result = await this.transport.call("wangp_model", {
      model_type: modelType,
      action: "profiles",
      arguments: { setting_id: profileId },
    });
    return asRecord(asRecord(result)?.content);
  }

  private async getMetadata(modelType: string): Promise<Record<string, unknown> | undefined> {
    const cached = this.metadataCache.get(modelType);
    if (cached) return cached;
    try {
      if ((await this.getContractVersion()) === 2) {
        const result = await this.transport.call("wangp_model", {
          model_type: modelType,
          action: "capabilities",
          arguments: {},
        });
        const metadata = nestedRecord(result, ["metadata"]);
        this.metadataCache.set(modelType, metadata);
        return metadata;
      }
      const metadata = asRecord(
        await this.transport.call("wangp_get_model_metadata", { model_type: modelType }),
      );
      if (metadata) this.metadataCache.set(modelType, metadata);
      return metadata;
    } catch {
      // A model that refuses metadata still works for text-only generation.
      return undefined;
    }
  }

  /**
   * The server's version, or undefined when it cannot be read.
   *
   * It only ever decides whether a recipe is trusted (SPEC-014 Q1), and a
   * version nobody could read is an untrusted one; it must never fail the
   * schema read it accompanies.
   */
  private async serverVersion(): Promise<string | undefined> {
    try {
      return await this.transport.serverVersion();
    } catch {
      return undefined;
    }
  }

  private async resolveSchema(modelType: string) {
    const cached = this.schemaCache.get(modelType);
    if (cached) return cached;

    if ((await this.getContractVersion()) === 2) {
      const [rawCapabilities, rawDefinition, rawDefaults, serverVersion] = await Promise.all([
        this.transport.call("wangp_model", {
          model_type: modelType,
          action: "capabilities",
          arguments: {},
        }),
        this.transport.call("wangp_model", {
          model_type: modelType,
          action: "definition",
          arguments: {},
        }),
        this.transport.call("wangp_model", {
          model_type: modelType,
          action: "defaults",
          arguments: {},
        }),
        this.serverVersion(),
      ]);
      const metadata = nestedRecord(rawCapabilities, ["metadata"]);
      const definition = nestedRecord(rawDefinition, ["definition"]);
      const defaults = nestedRecord(rawDefaults, ["defaults", "settings"]);
      const schemaRecord = {
        ...definition,
        metadata: { ...(asRecord(definition.metadata) ?? {}), ...metadata },
      };
      this.metadataCache.set(modelType, metadata);
      const normalized = normalizeModelSchema(modelType, schemaRecord, defaults, { serverVersion });
      this.schemaCache.set(modelType, normalized);
      return normalized;
    }

    const [rawSchema, rawDefaults] = await Promise.all([
      this.transport.call("wangp_get_model_schema", { model_type: modelType }),
      this.transport.call("wangp_get_default_settings", { model_type: modelType }),
    ]);

    const schemaRecord = asRecord(rawSchema) ?? {};
    const defaults = asRecord(rawDefaults) ?? {};
    const metadata = await this.getMetadata(modelType);
    // Capability flags live on metadata, not the settings schema; merge them so
    // image_start/image_end are discoverable as fields.
    if (metadata && schemaRecord.metadata === undefined) schemaRecord.metadata = metadata;

    const normalized = normalizeModelSchema(modelType, schemaRecord, defaults);
    this.schemaCache.set(modelType, normalized);
    return normalized;
  }

  /**
   * How this v2 server wants `wangp_generate` called.
   *
   * Current WanGP advertises `settings` (plus `wait`/`timeout_s`/`event_limit`)
   * in the tool's input schema, pins `wait` to `true` there when `--mcp-async`
   * is off, and no longer answers the `action`/`arguments: null` discovery
   * call — it fails with "settings is required". Earlier v2 builds only had the
   * action form, so they keep the discovery probe.
   */
  private async generationContract(): Promise<{ form: "settings" | "action"; async: boolean }> {
    const schema = await this.transport.getToolInputSchema("wangp_generate");
    const properties = asRecord(schema?.properties);
    if (properties?.settings !== undefined) {
      const wait = asRecord(properties.wait);
      return { form: "settings", async: Boolean(wait) && wait?.const !== true };
    }
    return { form: "action", async: await this.allowsAsyncGeneration() };
  }

  private async allowsAsyncGeneration(): Promise<boolean> {
    if (!this.asyncGeneration) {
      const detection = this.transport
        .call("wangp_generate", { action: "generate", arguments: null })
        .then((contract) => !waitIsForced(contract))
        .catch((err) => {
          if (this.asyncGeneration === detection) this.asyncGeneration = undefined;
          throw err;
        });
      this.asyncGeneration = detection;
    }
    return this.asyncGeneration;
  }

  /**
   * WanGP signals keyframe usage through `image_prompt_type` ("S" = start image,
   * "SE" = start + end). Derived from the manifest so callers never hand-code it.
   */
  private applyImagePromptType(
    settings: Record<string, unknown>,
    fieldMap: FieldMap,
  ): Record<string, unknown> {
    if (!fieldMap.image_prompt_type || settings.image_prompt_type !== undefined) return settings;
    const hasStart = Boolean(settings.image_start);
    const hasEnd = Boolean(settings.image_end);
    if (!hasStart && !hasEnd) return settings;
    settings.image_prompt_type = `${hasStart ? "S" : ""}${hasEnd ? "E" : ""}`;
    return settings;
  }
}
