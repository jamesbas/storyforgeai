import { z } from "zod";
import { asRecord } from "@/lib/wangp/mcp/normalize";

/**
 * Minimal MCP transport wrapper for a WanGP server.
 *
 * Ported from easynediacreator `lib/wan-gp/live-client.ts`. Responsibilities:
 * lazy single-flight connect, a hard allow-list of callable tools, and
 * unwrapping WanGP's structured-vs-text tool results into plain JSON.
 *
 * The allow-list is the security boundary: no caller can reach an arbitrary
 * tool on the MCP server even if a tool name flows in from data.
 */

export const ALLOWED_TOOLS = new Set([
  "wangp_models",
  "wangp_model",
  "wangp_session",
  "wangp_io",
  "wangp_list_models",
  "wangp_get_model_metadata",
  "wangp_get_model_availability",
  "wangp_get_default_settings",
  "wangp_get_model_schema",
  "wangp_generate",
  "wangp_get_job",
  "wangp_cancel_job",
  "wangp_list_lora_presets",
  "wangp_list_loras",
  "wangp_get_loras",
]);

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .default([]),
});

/** WanGP wraps single-value results in `{ result: ... }`; unwrap it. */
export function unwrapStructuredContent(value: unknown): unknown {
  const source = asRecord(value);
  if (source && Object.keys(source).length === 1 && "result" in source) return source.result;
  return value;
}

export function parseTextContent(content: { type: string; text?: string }[]): unknown {
  const texts = content
    .filter((item) => item.type === "text" && item.text)
    .map((item) => item.text as string);
  if (!texts.length) throw new Error("WanGP tool returned no structured data.");
  try {
    const values = texts.map((text) => JSON.parse(text));
    return values.length === 1 ? values[0] : values;
  } catch {
    throw new Error("WanGP tool returned invalid JSON.");
  }
}

type McpClient = {
  connect(transport: unknown): Promise<void>;
  callTool(
    request: { name: string; arguments: Record<string, unknown> },
    resultSchema?: unknown,
    options?: ToolCallOptions,
  ): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string; inputSchema?: unknown }[] }>;
  getServerVersion(): { version?: string } | undefined;
  close(): Promise<void>;
};

export type ToolCallOptions = {
  /** MCP SDK request deadline in milliseconds. Its default is 60 seconds. */
  timeout?: number;
};

/**
 * Tools that can safely be called twice.
 *
 * A reconnect retry replays the request, so anything that starts work must not
 * be on this list: a `wangp_generate` whose response was lost has still queued
 * a generation, and replaying it would submit a second one.
 */
const IDEMPOTENT_TOOLS = new Set([
  "wangp_models",
  "wangp_model",
  "wangp_list_models",
  "wangp_get_model_metadata",
  "wangp_get_model_availability",
  "wangp_get_default_settings",
  "wangp_get_model_schema",
  "wangp_get_job",
  "wangp_list_lora_presets",
  "wangp_list_loras",
  "wangp_get_loras",
]);

function isIdempotentCall(toolName: string, args: Record<string, unknown>): boolean {
  if (IDEMPOTENT_TOOLS.has(toolName)) return true;
  if (toolName === "wangp_io") return args.action === "info";
  return toolName === "wangp_session" && args.action === "get_job";
}

/**
 * A failure of the connection itself rather than of the tool.
 *
 * `fetch failed` is what undici reports for a dropped socket, and it is the
 * shape a long batch actually hits: the MCP session outlives an hour of
 * generation and then goes away underneath us.
 */
function isTransportFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /fetch failed|econnreset|econnrefused|etimedout|epipe|socket hang up|network|terminated|not connected|closed/i.test(
    message,
  );
}

/**
 * The flag whose absence rejects every render StoryForgeAI submits.
 *
 * `wgp.py --mcp` takes the `--mcp-` prefixed spelling; running
 * `shared/mcp_server.py` directly takes the bare one.
 */
export const FILESYSTEM_READS_FLAG = "--mcp-allow-read-file-system";

/**
 * Say what a tool failure means for this app.
 *
 * WanGP made server filesystem paths opt-in, and every keyframe StoryForgeAI
 * renders hands it a path — a character photograph, the frame carried over from
 * the last scene. The server's own wording asks for a Gallery id, which is a
 * WanGP concept the operator has no way to act on from here.
 */
function explainToolFailure(toolName: string, details: string): string {
  if (/direct filesystem paths are disabled/i.test(details)) {
    return (
      "WanGP rejected the reference images this render needs: its MCP server was started " +
      `without filesystem reads. Restart Wan2GP with ${FILESYSTEM_READS_FLAG} ` +
      "(or --allow-read-file-system if you launch shared/mcp_server.py directly). " +
      `Original error: ${details}`
    );
  }
  return `WanGP tool ${toolName} failed${details ? `: ${details}` : "."}`;
}

export class WangpMcpTransport {
  private client?: McpClient;
  private connecting?: Promise<McpClient>;
  private toolNames?: Set<string>;
  private toolSchemas = new Map<string, Record<string, unknown>>();
  /** The connected server's version; cleared with the client it came from. */
  private version?: { value: string | undefined };

  constructor(private readonly endpoint: string) {}

  async connect(): Promise<McpClient> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        // Dynamic import keeps the SDK (and its ESM-only deps) out of the
        // bundle when the live client is flag-disabled.
        const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
        const { StreamableHTTPClientTransport } = await import(
          "@modelcontextprotocol/sdk/client/streamableHttp.js"
        );
        const client = new Client({ name: "storyforgeai", version: "0.1.0" }) as unknown as McpClient;
        await client.connect(new StreamableHTTPClientTransport(new URL(this.endpoint)));
        this.client = client;
        return client;
      })().finally(() => {
        this.connecting = undefined;
      });
    }
    return this.connecting;
  }

  /**
   * Throw away the cached client so the next call dials again.
   *
   * Without this a single dropped socket is permanent: every later call reuses
   * the dead client and fails with the same `fetch failed`, which is how one
   * network blip ended a batch that still had four hours of work queued.
   */
  private discard(): void {
    const dead = this.client;
    this.client = undefined;
    this.toolNames = undefined;
    this.version = undefined;
    void dead?.close().catch(() => undefined);
  }

  async ping(): Promise<{ connected: boolean; version?: string }> {
    try {
      const client = await this.connect();
      await this.refreshToolNames();
      return { connected: true, version: client.getServerVersion()?.version };
    } catch (err) {
      if (isTransportFailure(err)) this.discard();
      throw err;
    }
  }

  /**
   * The version the server reported when it connected, read once per
   * connection. A reconnect reads it again, since WanGP may have been upgraded
   * in between.
   */
  async serverVersion(): Promise<string | undefined> {
    if (this.version) return this.version.value;
    try {
      const client = await this.connect();
      const value = client.getServerVersion()?.version;
      // Only cache against the client it came from; a discard in between wins.
      if (this.client === client) this.version = { value };
      return value;
    } catch (err) {
      if (isTransportFailure(err)) this.discard();
      throw err;
    }
  }

  async call(
    toolName: string,
    args: Record<string, unknown> = {},
    options?: ToolCallOptions,
  ): Promise<unknown> {
    if (!ALLOWED_TOOLS.has(toolName)) throw new Error(`WanGP tool ${toolName} is not allowed.`);
    if (toolName === "wangp_io" && args.action !== "info") {
      throw new Error("WanGP tool wangp_io only allows the read-only info action.");
    }
    try {
      return await this.invoke(toolName, args, options);
    } catch (err) {
      if (!isTransportFailure(err)) throw err;
      this.discard();
      // Reconnecting costs one round trip and rescues the common case, but only
      // where replaying the request cannot start a second generation.
      if (!isIdempotentCall(toolName, args)) throw err;
      return this.invoke(toolName, args, options);
    }
  }

  private async invoke(
    toolName: string,
    args: Record<string, unknown>,
    options?: ToolCallOptions,
  ): Promise<unknown> {
    const client = await this.connect();
    const result = toolResultSchema.parse(
      await client.callTool({ name: toolName, arguments: args }, undefined, options),
    );

    if (result.isError) {
      const details = result.content
        .filter((item) => item.type === "text" && item.text)
        .map((item) => item.text)
        .join(" ");
      throw new Error(explainToolFailure(toolName, details));
    }

    if (result.structuredContent !== undefined) {
      return unwrapStructuredContent(result.structuredContent);
    }
    return parseTextContent(result.content);
  }

  /** Resolve the first advertised tool name from a candidate list, or undefined. */
  async findTool(candidates: string[]): Promise<string | undefined> {
    if (!this.toolNames) await this.refreshToolNames();
    return candidates.find((candidate) => this.toolNames?.has(candidate));
  }

  /**
   * The input schema a tool advertises, or undefined when it is not advertised.
   *
   * WanGP v2 publishes contract details here — `wangp_generate` lists its
   * `settings` parameter and pins `wait` to `true` when async is disabled —
   * so reading it avoids a discovery round trip that the server may not serve.
   */
  async getToolInputSchema(name: string): Promise<Record<string, unknown> | undefined> {
    if (!this.toolNames) await this.refreshToolNames();
    return this.toolSchemas.get(name);
  }

  private async refreshToolNames(): Promise<void> {
    let tools: { name: string; inputSchema?: unknown }[];
    try {
      const client = await this.connect();
      tools = (await client.listTools()).tools;
    } catch (err) {
      if (!isTransportFailure(err)) throw err;
      this.discard();
      const client = await this.connect();
      tools = (await client.listTools()).tools;
    }
    this.toolNames = new Set(tools.map((tool) => tool.name));
    this.toolSchemas = new Map();
    for (const tool of tools) {
      const schema = tool.inputSchema;
      if (schema && typeof schema === "object" && !Array.isArray(schema)) {
        this.toolSchemas.set(tool.name, schema as Record<string, unknown>);
      }
    }
  }

  async close(): Promise<void> {
    await this.client?.close();
    this.client = undefined;
    this.toolNames = undefined;
    this.version = undefined;
  }
}
