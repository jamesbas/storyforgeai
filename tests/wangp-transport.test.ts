import { describe, it, expect } from "vitest";
import { WangpMcpTransport } from "@/lib/wangp/mcp/transport";

/**
 * MCP transport resilience.
 *
 * The transport caches one connected client for the life of the process. When
 * the socket died — an hour into a batch, which is when it actually happens —
 * every later call reused the dead client and failed with the same
 * `fetch failed`, so the connection never came back and the run was over.
 */

type Call = { name: string; arguments: Record<string, unknown> };
type CallOptions = { timeout?: number };

/** Stand-in for the MCP SDK client, with scripted failures. */
function fakeClient(behaviour: { failCalls: number }) {
  const calls: Call[] = [];
  const resultSchemas: unknown[] = [];
  const options: Array<CallOptions | undefined> = [];
  let remaining = behaviour.failCalls;
  return {
    calls,
    resultSchemas,
    options,
    closed: 0,
    async connect() {},
    async callTool(request: Call, resultSchema?: unknown, requestOptions?: CallOptions) {
      calls.push(request);
      resultSchemas.push(resultSchema);
      options.push(requestOptions);
      if (remaining > 0) {
        remaining -= 1;
        throw new Error("fetch failed");
      }
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    },
    async listTools() {
      return { tools: [] };
    },
    getServerVersion() {
      return { version: "1" };
    },
    async close() {
      this.closed += 1;
    },
  };
}

/**
 * Drive the transport against a fake client.
 *
 * `connect` is private, so the fake is installed by replacing it — the same
 * seam the real code uses to memoise a connection.
 */
function transportWith(clients: ReturnType<typeof fakeClient>[]) {
  const transport = new WangpMcpTransport("http://127.0.0.1:7866/mcp");
  let dialled = 0;
  const internals = transport as unknown as {
    client?: unknown;
    connect: () => Promise<unknown>;
  };
  internals.connect = async () => {
    if (!internals.client) {
      internals.client = clients[Math.min(dialled, clients.length - 1)];
      dialled += 1;
    }
    return internals.client;
  };
  return { transport, dialled: () => dialled };
}

describe("recovering a dropped connection", () => {
  it("reconnects when listing tools finds a dead session", async () => {
    const dead = {
      ...fakeClient({ failCalls: 0 }),
      async listTools() {
        throw new Error("fetch failed");
      },
    } as ReturnType<typeof fakeClient>;
    const fresh = {
      ...fakeClient({ failCalls: 0 }),
      async listTools() {
        return { tools: [{ name: "wangp_models" }] };
      },
    } as ReturnType<typeof fakeClient>;
    const { transport, dialled } = transportWith([dead, fresh]);

    await expect(
      transport.findTool(["wangp_models", "wangp_list_models"]),
    ).resolves.toBe("wangp_models");
    expect(dialled()).toBe(2);
  });

  it("exposes the input schema each tool advertises", async () => {
    const generateSchema = {
      type: "object",
      properties: { settings: {}, wait: { type: "boolean", const: true } },
      required: ["settings"],
    };
    const client = {
      ...fakeClient({ failCalls: 0 }),
      async listTools() {
        return { tools: [{ name: "wangp_models" }, { name: "wangp_generate", inputSchema: generateSchema }] };
      },
    } as unknown as ReturnType<typeof fakeClient>;
    const { transport } = transportWith([client]);

    await expect(transport.getToolInputSchema("wangp_generate")).resolves.toEqual(generateSchema);
    await expect(transport.getToolInputSchema("wangp_models")).resolves.toBeUndefined();
  });

  it("reconnects and retries an idempotent call", async () => {
    const dead = fakeClient({ failCalls: 1 });
    const fresh = fakeClient({ failCalls: 0 });
    const { transport, dialled } = transportWith([dead, fresh]);

    const result = await transport.call("wangp_get_job", { job_id: "j1" });

    expect(result).toEqual({ ok: true });
    expect(dialled()).toBe(2);
    expect(fresh.calls).toHaveLength(1);
  });

  it("passes a caller-supplied timeout to the MCP SDK", async () => {
    const client = fakeClient({ failCalls: 0 });
    const { transport } = transportWith([client]);

    await transport.call("wangp_models", {}, { timeout: 45_000 });

    expect(client.resultSchemas).toEqual([undefined]);
    expect(client.options).toEqual([{ timeout: 45_000 }]);
  });

  it("reconnects and safely repeats read-only output resolution", async () => {
    const dead = fakeClient({ failCalls: 1 });
    const fresh = fakeClient({ failCalls: 0 });
    const { transport, dialled } = transportWith([dead, fresh]);

    await expect(transport.call("wangp_io", {
      action: "info",
      arguments: { path: "visual:frame" },
    })).resolves.toEqual({ ok: true });
    expect(dialled()).toBe(2);
  });

  it.each(["write_text", "edit", "delete", "download", undefined])(
    "does not expose the wangp_io %s action",
    async (action) => {
      const client = fakeClient({ failCalls: 0 });
      const { transport } = transportWith([client]);

      await expect(transport.call("wangp_io", { action })).rejects.toThrow(/read-only info/);
      expect(client.calls).toHaveLength(0);
    },
  );

  /**
   * A generate whose response was lost has still queued work on the GPU, so
   * replaying it would render the scene twice.
   */
  it("does not replay a generate, but still drops the dead client", async () => {
    const dead = fakeClient({ failCalls: 1 });
    const fresh = fakeClient({ failCalls: 0 });
    const { transport } = transportWith([dead, fresh]);

    await expect(transport.call("wangp_generate", { source: {} })).rejects.toThrow(/fetch failed/i);
    expect(fresh.calls).toHaveLength(0);

    // The next call gets a working connection rather than the dead one.
    await expect(transport.call("wangp_generate", { source: {} })).resolves.toEqual({ ok: true });
  });

  /** A tool that reports a real error must not be retried or hide the reason. */
  it("passes a tool-level failure straight through", async () => {
    const client = {
      ...fakeClient({ failCalls: 0 }),
      async callTool() {
        return { isError: true, content: [{ type: "text", text: "unknown model_type" }] };
      },
    } as unknown as ReturnType<typeof fakeClient>;
    const { transport, dialled } = transportWith([client]);

    await expect(transport.call("wangp_get_job", { job_id: "j1" })).rejects.toThrow(
      /unknown model_type/,
    );
    expect(dialled()).toBe(1);
  });

  /** WanGP may be upgraded while StoryForge runs; the new version arrives with the new connection. */
  it("reads the server version once per connection", async () => {
    const versioned = (version: string, reads: { count: number }) => ({
      ...fakeClient({ failCalls: 0 }),
      getServerVersion() {
        reads.count += 1;
        return { version };
      },
    });
    const oldReads = { count: 0 };
    const newReads = { count: 0 };
    const dead = { ...versioned("1.29.9", oldReads), async callTool() { throw new Error("fetch failed"); } };
    const { transport } = transportWith([
      dead as unknown as ReturnType<typeof fakeClient>,
      versioned("1.30.0", newReads) as unknown as ReturnType<typeof fakeClient>,
    ]);

    await expect(transport.serverVersion()).resolves.toBe("1.29.9");
    await expect(transport.serverVersion()).resolves.toBe("1.29.9");
    expect(oldReads.count).toBe(1);

    await transport.call("wangp_get_job", { job_id: "j1" });

    await expect(transport.serverVersion()).resolves.toBe("1.30.0");
    expect(newReads.count).toBe(1);
  });
});
