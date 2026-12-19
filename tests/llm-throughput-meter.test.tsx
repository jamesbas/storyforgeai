import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LlmThroughputMeter } from "@/components/shared/llm-throughput-meter";

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LlmThroughputMeter", () => {
  it("shows WanGP's live writing speed, and the prompt being read before the first token", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply({
        engine: "wangp",
        activity: { phase: "reading", promptTokens: 11903, completionTokens: 0, maxTokens: 16384, tokensPerSecond: 0, seconds: 1 },
        last: null,
      }))
      .mockResolvedValue(reply({
        engine: "wangp",
        activity: { phase: "writing", promptTokens: 11903, completionTokens: 1830, maxTokens: 16384, tokensPerSecond: 212.4, seconds: 9 },
        last: null,
      }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LlmThroughputMeter active />);

    expect(await screen.findByText("Reading 11,903-token prompt…")).toBeInTheDocument();
    expect(await screen.findByText("212 tok/s · 1,830 tokens", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/llm/throughput", { cache: "no-store" });
  });

  it("shows the call that just finished between the calls of a run", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply({
      engine: "wangp",
      activity: null,
      last: { promptTokens: 9000, completionTokens: 3446, tokensPerSecond: 187.6, readTokensPerSecond: 4100, seconds: 21 },
    })));
    render(<LlmThroughputMeter active />);
    expect(await screen.findByText("Last call 188 tok/s · 3,446 tokens")).toBeInTheDocument();
  });

  it("says the engine is warming up during the first call after it loads, not that it is reading", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply({
      engine: "wangp",
      activity: { phase: "reading", promptTokens: 77, completionTokens: 0, maxTokens: 1200, tokensPerSecond: 0, seconds: 6, warmingUp: true },
      last: null,
    })));
    render(<LlmThroughputMeter active />);
    expect(await screen.findByText("Warming up the engine…")).toBeInTheDocument();
  });

  it("stays out of the way for LM Studio and does not poll while nothing runs", async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply({ engine: "server", activity: null, last: null }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<LlmThroughputMeter active={false} />);
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(<LlmThroughputMeter active />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("llm-throughput")).toBeNull();
  });
});
