import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DELETE, GET } from "@/app/api/projects/[projectId]/agent-run/route";
import { useAgentRun } from "@/components/shared/use-agent-run";
import { WorkProgress } from "@/components/shared/work-progress";
import { getAgentRun, resetAgentRuns, runInBackground, trackAgentRun, type AgentRun } from "@/lib/services/agent-runs";

/** What a long job says while it runs, how it is stopped, and how a page that did not start it finds out. */

const params = { params: Promise.resolve({ projectId: "p1" }) };
const asked = async () => (await GET(new Request("http://x"), params)).json();

beforeEach(() => resetAgentRuns());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a run on the server", () => {
  it("says where it is, keeps its count of what is saved, and times each step from its own start", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T10:00:00Z") });
    await trackAgentRun("p1", "storyboard", "Fixing physics", async ({ onProgress }) => {
      onProgress({ phase: "Reading", done: 0, total: 2, saved: 1 });
      const began = getAgentRun("p1")!.progress!.since;
      vi.advanceTimersByTime(60_000);
      onProgress({ phase: "Reading", done: 1, total: 2 });
      expect(getAgentRun("p1")!.progress).toMatchObject({ done: 1, saved: 1, since: began });
      onProgress({ phase: "Fixing", done: 0, total: 5 });
      expect(getAgentRun("p1")!.progress!.since).toBe("2026-01-01T10:01:00.000Z");
    });
    expect(getAgentRun("p1")).toBeNull();
  });

  it("finishes early when asked, and only where it can", async () => {
    await trackAgentRun("p1", "storyboard", "Fixing physics", async ({ shouldStop }) => {
      expect(shouldStop()).toBe(false);
      expect(await (await DELETE(new Request("http://x"), params)).json()).toMatchObject({ stopping: true });
      expect(shouldStop()).toBe(true);
    }, { canStop: true });
    await trackAgentRun("p1", "story", "Story Architect", async ({ shouldStop }) => {
      expect(await (await DELETE(new Request("http://x"), params)).json()).toMatchObject({ stopping: false });
      expect(shouldStop()).toBe(false);
    });
  });

  it("keeps how a job nobody waited on ended, until the next one starts", async () => {
    runInBackground("p1", "Physics check", Promise.resolve(3), (n) => `Checked ${n} scenes.`);
    await vi.waitFor(async () => expect((await asked()).last).toMatchObject({ message: "Checked 3 scenes." }));
    let fail!: (error: Error) => void;
    runInBackground("p1", "Physics check", new Promise((_, reject) => { fail = reject; }), () => "");
    expect((await asked()).last).toBeNull();
    fail(new Error("Out of memory."));
    await vi.waitFor(async () => expect((await asked()).last).toMatchObject({ message: "Out of memory.", failed: true }));
  });
});

const run = (more: Partial<AgentRun> = {}): AgentRun => ({
  projectId: "p1", agentKey: "storyboard", agentName: "Fixing physics", startedAt: "2026-01-01T10:00:00Z", canStop: true,
  progress: { phase: "Fixing scene cards", done: 2, total: 6, sceneNumber: 7, detail: "The scene card: checking way 1 of 2", since: "2026-01-01T10:01:00Z" },
  ...more,
});

describe("the progress panel", () => {
  it("names the job, the step and the scene, and works out how long is left from what is finished", () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T10:04:00Z") });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
    render(<WorkProgress projectId="p1" run={run()} />);
    const panel = screen.getByTestId("work-progress");
    // Two in three minutes, so four more is about six.
    for (const text of ["Fixing physics · Fixing scene cards · scene 7", "2 of 6 done · 4:00 · about 6 minutes left", "The scene card: checking way 1 of 2"]) {
      expect(panel).toHaveTextContent(text);
    }
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(fetch).toHaveBeenCalledWith("/api/projects/p1/agent-run", { method: "DELETE" });
    expect(panel).toHaveTextContent("What is done is kept.");
  });

  it("does not guess the time left from one finished, or offer to stop what cannot be", () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T10:04:00Z") });
    render(<WorkProgress projectId="p1" run={run({ canStop: false, progress: { ...run().progress!, done: 1 } })} />);
    expect(screen.getByTestId("work-progress")).not.toHaveTextContent("left");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("a page following the server", () => {
  const idle = { run: null, last: null, render: null };
  const answers = (...given: unknown[]) => {
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(given[Math.min(i++, given.length - 1)])));
  };
  const follow = async (polls: number) => {
    vi.useFakeTimers();
    const onFinished = vi.fn();
    const Page = () => { useAgentRun("p1", onFinished); return null; };
    render(<Page />);
    for (let n = 0; n < polls; n += 1) await act(() => vi.advanceTimersByTimeAsync(3000));
    return onFinished;
  };

  it("loads the picture when a preview it did not start comes in", async () => {
    // Reloaded while the preview rendered: nothing on the page was waiting for it any more.
    answers({ ...idle, render: "a preview of scene 1's opening frame" }, idle);
    expect(await follow(3)).toHaveBeenCalledOnce();
  });

  it("loads what a run has saved so far, once for each save", async () => {
    const saved = (n: number) => ({ ...idle, run: run({ progress: { ...run().progress!, saved: n } }) });
    answers(saved(0), saved(0), saved(1), saved(1), saved(1));
    expect(await follow(2)).toHaveBeenCalledOnce();
  });

  it("asks once at a time, even when told to look now while an answer is on its way", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); return Response.json(idle); });
    vi.stubGlobal("fetch", fetchMock);
    let look = () => {};
    const Page = () => { look = useAgentRun("p1").follow; return null; };
    render(<Page />);
    await act(async () => { look(); await vi.advanceTimersByTimeAsync(200); });
    const before = fetchMock.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(3200));
    expect(fetchMock).toHaveBeenCalledTimes(before + 1);
  });
});