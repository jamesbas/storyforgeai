import type { ZodType, ZodTypeDef } from "zod";
import { config } from "@/lib/config";
import { logEvent } from "@/lib/telemetry";
import { withSchemaHint } from "@/lib/agents/llm/schema-hint";
import { resolveSystemPrompt, type SystemPromptScope } from "@/lib/agents/llm/system-prompt";
import type { FailureReason } from "@/lib/schemas/provenance";
import { getPlanningEngine, getPlanningModel, getVisionModel, getWangpThinkingBudget } from "@/lib/services/planning-model-settings-service";
import { startWangpLlm, wangpLlmBaseUrl } from "@/lib/services/wangp-llm-service";

/**
 * The outcome of one generation, with the metadata provenance needs.
 *
 * `generateJson` collapses this to `T | null`, which is why a model returning
 * malformed JSON used to be indistinguishable from no model at all.
 */
export type ProviderResult<T> =
  | {
      ok: true;
      value: T;
      provider: string;
      model?: string;
      format?: string;
      /**
       * Something the caller should know about an answer that is otherwise
       * usable — such as part of it that could not be written. Recorded as the
       * execution's detail.
       */
      note?: string;
    }
  | {
      ok: false;
      reason: FailureReason;
      detail?: string;
      provider: string;
      model?: string;
      format?: string;
    };

/**
 * Planning provider abstraction. The deterministic pipeline runs without any
 * provider; when AI planning is enabled and a key is present, a real provider
 * supplies JSON that is validated against the artifact's Zod schema. Providers
 * are null-tolerant: any failure returns null so callers fall back to the
 * deterministic builder (generic-build-spec Section 5.3).
 */
export interface PlanningProvider {
  readonly name: string;
  // Input is left `unknown` so `T` binds to the schema's parsed output. A schema
  // with a defaulted field has a wider input than output, and binding to both
  // hands the caller a type where that field is still optional.
  generateJson<T>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options?: GenerateOptions,
  ): Promise<T | null>;
  /**
   * The same call, reporting why it failed.
   *
   * Optional so the many test fakes that implement `generateJson` alone still
   * satisfy the interface; provenance then records reason `unknown` for them.
   */
  generate?<T>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options?: GenerateOptions,
  ): Promise<ProviderResult<T>>;
  /**
   * Have a local server process the start of a prompt without answering, so
   * the calls that open with it can resume from there instead of re-reading it.
   *
   * Pass exactly the system prompt, schema and options the real calls will use,
   * and a `user` that is a byte-for-byte prefix of theirs. Best effort: a
   * failure is logged and otherwise ignored, and it is a no-op for hosted APIs.
   */
  prime?<T>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options?: GenerateOptions,
  ): Promise<void>;
}

export type GenerateOptions = {
  /** Data URLs to send alongside the text. Requires a vision model (Settings or OPENAI_VISION_MODEL). */
  images?: readonly string[];
  /** App-wide custom prompt policy to apply to this workflow. */
  systemPromptScope?: SystemPromptScope;
  /** Most thinking tokens this call is worth on WanGP's engine. A smaller budget in Settings still wins. */
  maxThinking?: number;
};

/**
 * Whether images sent with a call would actually be looked at.
 *
 * A vision model is a separate deployment, so without one the provider drops
 * images and answers from the text alone. Callers ask here rather than
 * discovering it from output that reads as though the pictures were seen.
 */
export async function visionAvailable(): Promise<boolean> {
  return Boolean(await getVisionModel());
}

/**
 * Whether the vision model is a different model from the one planning calls use.
 *
 * When it is, it is often the smaller of the two — chosen because it can see,
 * not because it writes well — so callers that need prose can have it read the
 * images and leave the writing to the planning model.
 */
export async function visionIsSeparateModel(): Promise<boolean> {
  const vision = await getVisionModel();
  return Boolean(vision) && vision !== (await getPlanningModel());
}

/**
 * OpenAI-compatible provider. Works against the OpenAI API or any compatible
 * local server (LM Studio, Ollama, llama.cpp) by pointing OPENAI_BASE_URL at it.
 *
 * The SDK is loaded via a guarded dynamic import with a non-literal specifier so
 * a missing package degrades to the deterministic builders instead of crashing.
 */
type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };
type ChatMessage = { role: "system" | "user"; content: string | ContentPart[] };
type ChatChoice = {
  message?: { content?: string | null; reasoning_content?: string | null };
  finish_reason?: string | null;
};
type ChatResponse = { choices?: ChatChoice[] };
type ResponseFormat =
  | { type: "json_object" }
  | { type: "text" }
  | { type: "json_schema"; json_schema: Record<string, unknown> };
interface OpenAiClient {
  chat: {
    completions: {
      create(
        args: {
          model: string;
          messages: ChatMessage[];
          response_format?: ResponseFormat;
          temperature?: number;
          max_tokens?: number;
          /** WanGP's engine only: thinking tokens before it is told to answer; 0 is no thinking. */
          thinking_budget?: number;
        },
        options?: { timeout?: number; signal?: AbortSignal },
      ): Promise<ChatResponse>;
    };
  };
}
type OpenAiCtor = new (opts: {
  apiKey: string;
  baseURL?: string;
  timeout?: number;
  maxRetries?: number;
}) => OpenAiClient;

/**
 * Small local models often wrap JSON in prose or a fenced block even when asked
 * for raw JSON. Reasoning models may also inline a <think> block in the content
 * rather than splitting it into `reasoning_content`. Recover the JSON either way.
 *
 * With `closeUnfinished`, a reply that ends one or two brackets short is closed
 * as well. Live, a story-arc continuation came back complete apart from its
 * final `}` and the whole arc fell back to the template. Only for a reply the
 * model ended itself: one cut off by the token limit is missing content, not
 * punctuation, and closing it would pass a truncated answer off as whole.
 */
export function extractJsonObject(
  content: string,
  options: { closeUnfinished?: boolean; onRepair?: () => void } = {},
): unknown | null {
  const withoutThinking = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const trimmed = withoutThinking || content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidates = [fenced?.[1], trimmed].filter((c): c is string => Boolean(c));

  const parse = (text: string): { value: unknown } | null => {
    try {
      return { value: JSON.parse(text) };
    } catch {
      const repaired = repairJson(text);
      if (repaired === undefined) return null;
      try {
        const value: unknown = JSON.parse(repaired);
        options.onRepair?.();
        return { value };
      } catch {
        return null;
      }
    }
  };

  for (const candidate of candidates) {
    const whole = parse(candidate);
    if (whole) return whole.value;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const sliced = parse(candidate.slice(start, end + 1));
      if (sliced) return sliced.value;
    }
  }
  const last = lastJsonObject(trimmed);
  if (last !== undefined) return last;
  if (options.closeUnfinished) {
    for (const candidate of candidates) {
      const start = candidate.indexOf("{");
      const closed = start >= 0 ? closedJson(candidate.slice(start)) : undefined;
      if (closed === undefined) continue;
      const parsed = parse(closed);
      if (parsed) return parsed.value;
    }
  }
  return null;
}

/**
 * The object a reply ends with, or undefined when it ends with none.
 *
 * Live, a model whose thinking was cut off went on thinking in its answer, wrote
 * a draft there, and then the finished object. From the first brace to the last
 * is both of them and the prose between, so the whole reply was thrown away.
 * Starting from the last brace that opens, the first text that parses is the
 * whole object: from any brace inside it, the closing ones do not match. One that
 * stands where a value would is a piece of an object that was never finished.
 */
const INSIDE_JSON = /(?:"\s*:|[,[{])\s*$/;
function lastJsonObject(text: string): unknown {
  const end = text.lastIndexOf("}");
  for (let start = text.lastIndexOf("{", end); start >= 0 && end > 0; start = start ? text.lastIndexOf("{", start - 1) : -1) {
    if (INSIDE_JSON.test(text.slice(Math.max(0, start - 40), start))) continue;
    const slice = text.slice(start, end + 1);
    for (const candidate of [slice, repairJson(slice)]) {
      try {
        if (candidate !== undefined) return JSON.parse(candidate) as unknown;
      } catch {
        // Not a whole object from here; try from the brace before.
      }
    }
  }
  return undefined;
}

/**
 * The text with two slips a model makes without a grammar corrected, or
 * undefined when it has neither.
 *
 * Live, WanGP's engine wrote `"title": "…", sceneObjective: "…"` — keys that
 * lost their quotes partway through a card — and the whole batch of cards was
 * discarded for it. A bare identifier is quoted only where a key belongs (after
 * `{` or `,`, followed by `:`), so `true`, `null` and numbers in arrays are left
 * alone, and a trailing comma before `}` or `]` is dropped. Nothing inside a
 * string is touched.
 */
export function repairJson(text: string): string | undefined {
  let out = "";
  let inString = false;
  let escaped = false;
  let changed = false;
  // Index in `out` of the last character outside a string that is not whitespace.
  let lastSignificant = -1;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        inString = false;
        lastSignificant = out.length - 1;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if ((char === "}" || char === "]") && lastSignificant >= 0 && out[lastSignificant] === ",") {
      out = out.slice(0, lastSignificant) + out.slice(lastSignificant + 1);
      changed = true;
    } else if (/[A-Za-z_$]/.test(char) && lastSignificant >= 0 && /[{,]/.test(out[lastSignificant]!)) {
      const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))![0];
      const after = /^\s*:/.test(text.slice(i + name.length));
      if (after) {
        out += `"${name}"`;
        changed = true;
      } else {
        out += name;
      }
      i += name.length - 1;
      lastSignificant = out.length - 1;
      continue;
    }
    out += char;
    if (!/\s/.test(char)) lastSignificant = out.length - 1;
  }
  return changed ? out : undefined;
}

/** Most brackets a reply may be missing and still count as finished. */
const MAX_MISSING_CLOSERS = 2;

/**
 * The text with its unclosed brackets closed, or undefined when it does not end
 * like a finished answer: inside a string, after a comma or colon, or so many
 * levels short that something other than punctuation is missing.
 */
function closedJson(text: string): string | undefined {
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") open.push("}");
    else if (char === "[") open.push("]");
    else if (char === "}" || char === "]") {
      if (open.pop() !== char) return undefined;
    }
  }
  const body = text.trimEnd();
  if (inString || open.length === 0 || open.length > MAX_MISSING_CLOSERS || /[,:[{]$/.test(body)) {
    return undefined;
  }
  return body + open.reverse().join("");
}

/**
 * Whether a failure is the server rejecting the response_format we asked for.
 * LM Studio, for example, accepts only `json_schema` or `text`.
 *
 * Grammar failures count. llama.cpp compiles the JSON schema into GBNF to
 * constrain decoding, and constructs it cannot express — `maxLength` is one —
 * come back as `Failed to initialize samplers: failed to parse grammar`. That
 * names neither the format nor the schema, so without this the ladder never
 * advanced and a fixable schema looked like a dead server.
 */
export function isResponseFormatRejection(message: string): boolean {
  return /response_format|json_schema|response format|parse grammar|initialize samplers/i.test(
    message,
  );
}

/**
 * Preference order for how we ask for JSON, best first.
 *
 * `json_schema` constrains generation to the artifact's exact shape, which is
 * the only reliable way to get a small local model to produce a conforming
 * object — without it they return plausible JSON with the wrong keys. Each call
 * walks the ladder from the top, skipping formats the server has already
 * refused.
 */
const FORMAT_LADDER = ["json_schema", "json_object", "text"] as const;
type FormatKind = (typeof FORMAT_LADDER)[number];

/**
 * Formats each model has proven it cannot use.
 *
 * Only server rejections land here. A schema that cannot be expressed as JSON
 * Schema is a fact about that one schema, and used to be recorded here too —
 * so the first agent with an `.optional()` field (which OpenAI's strict mode
 * refuses) permanently demoted *every* later agent to `json_object`, and from
 * there to `text` once LM Studio rejected that. The result was a process where
 * almost nothing ran under structured output, which is exactly the condition
 * that makes a small local model return plausible JSON with the wrong keys.
 */
const unsupportedByModel = new Map<string, Set<FormatKind>>();

function unsupportedFormats(model: string): Set<FormatKind> {
  const cached = unsupportedByModel.get(model);
  if (cached) return cached;
  const unsupported = new Set<FormatKind>();
  unsupportedByModel.set(model, unsupported);
  const pinned = config.openai.responseFormat;
  if (!(FORMAT_LADDER as readonly string[]).includes(pinned)) return unsupported;
  // A pinned format means "start here", so rule out everything above it.
  for (const kind of FORMAT_LADDER) {
    if (kind === pinned) break;
    unsupported.add(kind);
  }
  return unsupported;
}

/** The model answered, but nothing in the answer can be used. */
const UNUSABLE: ReadonlySet<FailureReason> = new Set(["unparseable_json", "schema_mismatch", "empty_response"]);

/** Build a `json_schema` response format from a Zod schema, or null if unsupported. */
async function jsonSchemaFormat<T>(schema: ZodType<T>, name: string): Promise<ResponseFormat | null> {
  try {
    const specifier = "openai/helpers/zod";
    const helper = (await import(/* webpackIgnore: true */ specifier).catch(() => null)) as {
      zodResponseFormat?: (s: ZodType<T>, n: string) => ResponseFormat;
    } | null;
    if (!helper?.zodResponseFormat) return null;
    return helper.zodResponseFormat(schema, name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 60));
  } catch {
    // Schemas using records, unions, or defaults may not convert; fall back.
    return null;
  }
}

function createOpenAiProvider(): PlanningProvider {
  const serverLabel = config.openai.baseUrl ? "openai-compatible" : "openai";
  const label = serverLabel;

  /**
   * Where this call goes. Read per call, like the model, so switching engines
   * in Settings applies to the next call without a restart.
   */
  const endpoint = async (): Promise<{ wangp: boolean; label: string; baseURL?: string }> =>
    (await getPlanningEngine()) === "wangp"
      ? { wangp: true, label: "wangp-engine", baseURL: wangpLlmBaseUrl() }
      : { wangp: false, label: serverLabel, ...(config.openai.baseUrl ? { baseURL: config.openai.baseUrl } : {}) };

  const loadClient = async (baseURL?: string): Promise<OpenAiClient | null> => {
    const specifier = "openai";
    const imported = await import(/* webpackIgnore: true */ specifier).catch(() => null);
    const mod = imported as { default?: OpenAiCtor; OpenAI?: OpenAiCtor } | null;
    const Ctor = mod?.default ?? mod?.OpenAI;
    if (!Ctor) return null;
    return new Ctor({
      // Local servers ignore the key but the SDK requires a non-empty value.
      apiKey: config.openai.apiKey || "local",
      ...(baseURL ? { baseURL } : {}),
      timeout: config.openai.timeoutMs,
      maxRetries: 1,
    });
  };

  // Shared by generate and prime: a primed prefix only helps if the system
  // message it was processed with is the one the real call sends.
  const systemMessage = async <T,>(
    system: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    scope: SystemPromptScope | undefined,
  ): Promise<ChatMessage> => ({
    role: "system",
    content: withSchemaHint(await resolveSystemPrompt(system, scope), schema),
  });

  const prime = async <T,>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options: GenerateOptions = {},
  ): Promise<void> => {
    if (!config.openai.baseUrl || !config.openai.primePromptCache) return;
    const startedAt = Date.now();
    try {
      const target = await endpoint();
      // WanGP's engine resets its context on every request, so a primed prefix
      // would only cost an extra prompt read.
      if (target.wangp) return;
      const client = await loadClient(target.baseURL);
      if (!client) return;
      const model = await getPlanningModel(options.systemPromptScope);
      const unsupported = unsupportedFormats(model);
      // The first format the real call will try, so the request matches it.
      let format: ResponseFormat | null = null;
      for (const kind of FORMAT_LADDER) {
        if (unsupported.has(kind)) continue;
        format = kind === "json_schema"
          ? await jsonSchemaFormat(schema, system.slice(0, 40))
          : ({ type: kind } as ResponseFormat);
        if (format) break;
      }
      await client.chat.completions.create(
        {
          model,
          messages: [
            await systemMessage(system, schema, options.systemPromptScope),
            { role: "user", content: user },
          ],
          ...(format ? { response_format: format } : {}),
          temperature: config.openai.temperature,
          max_tokens: 1,
        },
        { timeout: config.openai.timeoutMs },
      );
      logEvent("agent.llm.primed", { provider: label, model, chars: user.length, ms: Date.now() - startedAt });
    } catch (err) {
      logEvent("agent.llm.prime_failed", {
        provider: label,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * On WanGP's engine, asked again once without thinking when the answer cannot
   * be used. When thinking runs out, the engine interrupts the model and tells it
   * to answer, and some answers after that are not JSON: 24 of 362 prompt calls,
   * against none of the 197 that were not interrupted.
   */
  const generate = async <T,>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options: GenerateOptions = {},
  ): Promise<ProviderResult<T>> => {
    const asked = { thought: false, cutShort: false };
    const first = await attempt(system, user, schema, options, asked);
    // A longer answer than there is room for would be cut short again.
    if (first.ok || !asked.thought || asked.cutShort || !UNUSABLE.has(first.reason)) return first;
    logEvent("agent.llm.retried_without_thinking", { provider: first.provider, model: first.model, reason: first.reason });
    return attempt(system, user, schema, { ...options, maxThinking: 0 });
  };

  const attempt = async <T,>(
    system: string,
    user: string,
    schema: ZodType<T, ZodTypeDef, unknown>,
    options: GenerateOptions,
    asked: { thought: boolean; cutShort: boolean } = { thought: false, cutShort: false },
  ): Promise<ProviderResult<T>> => {
    let model: string | undefined;
    let usedFormat: string | undefined;
    let label = serverLabel;
    const fail = (
      reason: FailureReason,
      detail?: string,
      extra: Record<string, unknown> = {},
    ): ProviderResult<T> => {
      logEvent("agent.llm.failed", { provider: label, reason, ...extra });
      return { ok: false, reason, detail, provider: label, model, format: usedFormat };
    };

    try {
      const target = await endpoint();
      label = target.label;
      if (!target.wangp && !config.openai.apiKey && !config.openai.baseUrl) {
        return fail("request_failed", "No planning server is configured: set OPENAI_BASE_URL, or choose WanGP's engine in Settings.");
      }
      // A local server loads a model on its first request; WanGP's engine has to
      // be started, so this does the same for it.
      if (target.wangp) await startWangpLlm();
      const client = await loadClient(target.baseURL);
      if (!client) return fail("sdk_missing");

        // A vision model is a separate deployment, so images decide the model.
        const images = options.images ?? [];
        const visionModel = images.length > 0 ? await getVisionModel() : "";
        const useVision = Boolean(visionModel);
        const activeModel = useVision
          ? visionModel
          : await getPlanningModel(options.systemPromptScope);
        model = activeModel;
        const unsupported = unsupportedFormats(activeModel);
        // Silently answering from the text alone is the worst outcome here: the
        // caller's prompt usually says "the attached images show", and a model
        // asked about attachments it never received describes them anyway.
        if (images.length > 0 && !useVision) {
          logEvent("agent.llm.images_dropped", {
            provider: label,
            images: images.length,
            reason: "no_vision_model",
          });
        }

        const messages: ChatMessage[] = [
          // Agent prompts name a schema the model has never seen, so spell out
          // the expected keys. Without this, small local models return
          // plausible JSON with the wrong shape.
          await systemMessage(system, schema, options.systemPromptScope),
          {
            role: "user",
            content: useVision
              ? [
                  { type: "text", text: user },
                  ...images.map((url) => ({ type: "image_url" as const, image_url: { url } })),
                ]
              : user,
          },
        ];
        // Name the schema after the agent so server-side logs stay traceable.
        const schemaName = system.slice(0, 40);
        // Read per call, like the model, so a Settings change applies to the next call.
        const thinking = target.wangp
          ? { thinking_budget: Math.min(await getWangpThinkingBudget(options.systemPromptScope), options.maxThinking ?? Infinity) }
          : {};
        // Images are read without thinking whatever is asked for.
        asked.thought = Boolean(thinking.thinking_budget) && !useVision;

        const call = (format: ResponseFormat | null) =>
          client.chat.completions.create(
            {
              model: activeModel,
              messages,
              ...(format ? { response_format: format } : {}),
              temperature: config.openai.temperature,
              // Reasoning models spend this budget thinking before any content.
              max_tokens: config.openai.maxTokens,
              ...thinking,
            },
            { timeout: config.openai.timeoutMs },
          );

        let res: ChatResponse | null = null;
        let used: FormatKind | null = null;
        for (const kind of FORMAT_LADDER) {
          if (res !== null) break;
          if (unsupported.has(kind)) continue;

          let format: ResponseFormat | null;
          if (kind === "json_schema") {
            format = await jsonSchemaFormat(schema, schemaName);
            // Only this schema is inexpressible. Others still get json_schema.
            if (!format) continue;
          } else {
            format = { type: kind } as ResponseFormat;
          }

          try {
            res = await call(format);
            used = kind;
            usedFormat = kind;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (!isResponseFormatRejection(message)) {
              return fail("request_failed", message, { message, format: kind });
            }
            // Reuse the rejection for this model without demoting other models.
            unsupported.add(kind);
            logEvent("agent.llm.failed", {
              provider: label,
              reason: "format_unsupported",
              format: kind,
              message,
            });
          }
        }
        if (res === null) {
          return fail("format_unsupported", "no usable response format", {
            message: "no usable response format",
          });
        }

        const choice = res.choices?.[0];
        asked.cutShort = choice?.finish_reason === "length";
        const content = choice?.message?.content ?? undefined;
        if (!content) {
          // Some servers accept a format but return nothing under it with a
          // reasoning model — "supported" yet unusable, so record it as such
          // rather than failing every later call the same way.
          if (choice?.finish_reason === "stop" && used && used !== "text") {
            logEvent("agent.llm.failed", {
              provider: label,
              reason: "format_produced_no_content",
              format: used,
              reasoningChars: choice?.message?.reasoning_content?.length ?? 0,
            });
            unsupported.add(used);
          }
          // A reasoning model spends max_tokens on thinking before it emits any
          // content, so an exhausted budget looks like an empty reply. Surface
          // finish_reason so that is diagnosable rather than mysterious.
          return fail(
            "empty_response",
            `finish_reason ${choice?.finish_reason ?? "unknown"}`,
            {
              finishReason: choice?.finish_reason ?? "unknown",
              reasoningChars: choice?.message?.reasoning_content?.length ?? 0,
              ...(choice?.finish_reason === "length"
                ? { hint: "raise OPENAI_MAX_TOKENS; reasoning tokens count toward it" }
                : {}),
            },
          );
        }

        let repaired = false;
        const json = extractJsonObject(content, {
          closeUnfinished: choice?.finish_reason === "stop",
          onRepair: () => {
            repaired = true;
          },
        });
        if (repaired) logEvent("agent.llm.json_repaired", { provider: label, model, format: used ?? "none" });
        if (json === null) {
          // Truncation and garbage look alike in the sample, but need opposite
          // fixes: finish_reason=length means the budget ran out mid-object
          // (raise max_tokens), anything else means malformed output.
          // The 200-character sample below is for the console only. It is a raw
          // model response and must never reach the stored execution record.
          return fail(
            "unparseable_json",
            choice?.finish_reason === "length"
              ? "response truncated; raise OPENAI_MAX_TOKENS"
              : "model output was not recoverable JSON",
            {
              finishReason: choice?.finish_reason ?? "unknown",
              contentChars: content.length,
              reasoningChars: choice?.message?.reasoning_content?.length ?? 0,
              ...(choice?.finish_reason === "length"
                ? { hint: "response truncated; raise OPENAI_MAX_TOKENS" }
                : {}),
              sample: content.slice(0, 200),
            },
          );
        }

        const parsed = schema.safeParse(json);
        if (!parsed.success) {
          // Distinct from a transport failure: the model answered, but not in
          // the shape the artifact requires. Silently falling back here is how
          // a local model can look like it is working when it is not.
          const issues = parsed.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join(".")}: ${i.message}`);
          return fail("schema_mismatch", issues.slice(0, 2).join("; "), {
            format: used ?? "none",
            issues,
          });
        }
        return { ok: true, value: parsed.data, provider: label, model, format: usedFormat };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return fail("request_failed", message, { message });
      }
  };

  return {
    name: label,
    generate,
    prime,
    async generateJson<T>(
      system: string,
      user: string,
      schema: ZodType<T, ZodTypeDef, unknown>,
      options?: GenerateOptions,
    ): Promise<T | null> {
      const result = await generate<T>(system, user, schema, options);
      return result.ok ? result.value : null;
    },
  };
}

/** Reset negotiated JSON mode (tests, or after changing servers). */
export function resetResponseFormat(): void {
  unsupportedByModel.clear();
}

/**
 * Serialize planning calls when the provider is a local server.
 *
 * LM Studio and its peers serve with limited parallelism: firing several
 * structured-output calls at one local model is slower than issuing them in
 * turn, and on a single GPU can exhaust VRAM outright. Nothing in the app
 * prevented that — the Agentic Canvas disables only the button you clicked, so
 * four agents could be started at once and collide inside the model.
 *
 * A hosted API has no such limit and would only be slowed by this, so the chain
 * engages solely when a local base URL is configured. Held on `globalThis` so a
 * module reload cannot hand out a second chain and defeat the point.
 */
const planningQueue = globalThis as unknown as {
  __storyforgePlanningQueue?: Promise<unknown>;
  __storyforgePlanningPending?: number;
};

/** Exported for tests: the serialization is invisible when it regresses. */
export function enqueuePlanning<T>(task: () => Promise<T>): Promise<T> {
  if (!config.openai.baseUrl && !config.wangpLlm.enabled) return task();
  const previous = planningQueue.__storyforgePlanningQueue ?? Promise.resolve();
  planningQueue.__storyforgePlanningPending = (planningQueue.__storyforgePlanningPending ?? 0) + 1;
  // Swallow a predecessor's failure so one bad call cannot poison the chain.
  const run = previous.catch(() => undefined).then(task).finally(() => {
    planningQueue.__storyforgePlanningPending = Math.max(0, (planningQueue.__storyforgePlanningPending ?? 1) - 1);
  });
  planningQueue.__storyforgePlanningQueue = run.catch(() => undefined);
  return run;
}

/** Calls on the planning chain that have not finished, the one running included. */
export function planningCallsPending(): number {
  return planningQueue.__storyforgePlanningPending ?? 0;
}

/**
 * Returns the active provider, or null when AI planning is disabled or
 * unconfigured (the default demo path). A base URL alone is enough for a local
 * server, which needs no API key.
 *
 * Wrapping here rather than inside the provider means every consumer is
 * serialized by construction, including callers that fan out per scene.
 */
export function getPlanningProvider(): PlanningProvider | null {
  if (!config.flags.aiPlanning) return null;
  // WanGP's engine is local and needs neither a key nor OPENAI_BASE_URL.
  if (!config.openai.apiKey && !config.openai.baseUrl && !config.wangpLlm.enabled) return null;

  const provider = createOpenAiProvider();
  return {
    name: provider.name,
    generateJson: (system, user, schema, options) =>
      enqueuePlanning(() => provider.generateJson(system, user, schema, options)),
    // Forwarded, or provenance would record `unknown` for every real run: this
    // wrapper rebuilds the object, so anything not listed here is dropped.
    ...(provider.generate
      ? {
          generate: <T,>(
            system: string,
            user: string,
            schema: ZodType<T, ZodTypeDef, unknown>,
            options?: GenerateOptions,
          ) => enqueuePlanning(() => provider.generate!(system, user, schema, options)),
        }
      : {}),
    ...(provider.prime
      ? {
          prime: <T,>(
            system: string,
            user: string,
            schema: ZodType<T, ZodTypeDef, unknown>,
            options?: GenerateOptions,
          ) => enqueuePlanning(() => provider.prime!(system, user, schema, options)),
        }
      : {}),
  };
}
