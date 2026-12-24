import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VariantReview } from "@/components/agentic-canvas/variant-review";
import { AgenticCanvas } from "@/components/agentic-canvas/agentic-canvas";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { CreativeVariant } from "@/lib/schemas/canvas";
import type { CanvasRunEntry, CanvasRunState } from "@/lib/services/canvas-queue";

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

const variant = (id: string, selected = false): CreativeVariant => ({
  id,
  projectId: "p1",
  name: `Direction ${id}`,
  variantType: "concept",
  summary: "A distinct creative direction.",
  strengths: ["clear POV"],
  risks: ["execution"],
  selected,
  createdByAgent: "Variant Explorer",
  createdAt: new Date().toISOString(),
});

const baseRecord: ProjectRecord = {
  project: {
    id: "p1",
    title: "Demo",
    concept: "x",
    requestedDurationSeconds: 60,
    segmentSeconds: 20,
    segmentCount: 3,
    generatedDurationSeconds: 60,
    finalTrimSeconds: 0,
    aspectRatio: "16:9",
    resolutionPreset: "standard",
    style: "cinematic",
    tone: "calm",
    creativeMode: "film_short",
    narrationRequired: false,
    dialogueRequired: false,
    musicRequired: false,
    sfxRequired: false,
    generationMode: "storyboard_only",
    modelStrategy: "auto",
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
};

describe("VariantReview component", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders three variant cards when the record has variants", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [variant("1"), variant("2"), variant("3")],
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("variant-card")).toHaveLength(3));
  });

  it("shows an empty state before variants are generated", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(baseRecord)));
    render(<VariantReview projectId="p1" />);
    await waitFor(() => expect(screen.getByText(/no variants yet/i)).toBeInTheDocument());
  });

  it("labels the three axes distinctly and says what each one holds still", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [
        { ...variant("1"), variantType: "story" },
        { ...variant("2"), variantType: "hook" },
        { ...variant("3"), variantType: "visual_style" },
      ],
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("variant-card")).toHaveLength(3));

    for (const label of ["different story", "different opening", "different look"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    const changes = screen.getAllByTestId("variant-changes").map((el) => el.textContent);
    expect(new Set(changes).size).toBe(3);
  });

  it("still reads a legacy set where every direction was labelled concept", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [variant("1"), variant("2"), variant("3")],
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("variant-card")).toHaveLength(3));
    expect(screen.getAllByText("different premise")).toHaveLength(3);
  });

  it("says a legacy set has no provenance rather than implying a model wrote it", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [variant("1"), variant("2"), variant("3")],
    };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() => expect(screen.getByTestId("variant-provenance")).toBeInTheDocument());
    expect(screen.getByTestId("execution-badge")).toHaveTextContent(
      "No provenance (legacy project)",
    );
  });

  it("shows a repaired set as hybrid and explains what was filled in", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [
        { ...variant("1"), variantType: "story" },
        { ...variant("2"), variantType: "hook" },
        { ...variant("3"), variantType: "visual_style" },
      ],
      executions: [
        {
          executionId: "x1",
          artifact: "variants",
          source: "hybrid",
          status: "degraded",
          fallbackReason: "invalid_set",
          attempted: { total: 3, fromLlm: 1 },
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: 5,
        },
      ],
    } as unknown as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() =>
      expect(screen.getByTestId("execution-badge")).toHaveTextContent("1 of 3 from the model, the rest from the built-in builder"),
    );
    expect(screen.getByTestId("variant-provenance")).toHaveTextContent(/repeated an axis/i);
  });

  it("does not call demo mode a failure", async () => {
    const record: ProjectRecord = {
      ...baseRecord,
      variants: [variant("1"), variant("2"), variant("3")],
      executions: [
        {
          executionId: "x2",
          artifact: "variants",
          source: "deterministic",
          status: "ok",
          fallbackReason: "provider_disabled",
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: 5,
        },
      ],
    } as unknown as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));

    render(<VariantReview projectId="p1" />);
    await waitFor(() =>
      expect(screen.getByTestId("execution-badge")).toHaveTextContent("Deterministic"),
    );
    expect(screen.getByTestId("variant-provenance").textContent).not.toMatch(
      /failed|could not|wrong shape/i,
    );
  });
});

describe("AgenticCanvas component", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders one card per creative agent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(baseRecord)));
    render(<AgenticCanvas projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("agent-card")).toHaveLength(9));
  });
});

/**
 * The narrative arc, on the canvas.
 *
 * It was previously invisible — written implicitly before the Director runs and
 * never replaceable once a model had produced one. Showing it is half the fix;
 * the other half is admitting what replacing it costs, because every plan
 * already written describes the arc being thrown away.
 */
describe("the Story Architect card", () => {
  beforeEach(() => vi.restoreAllMocks());

  const withArc = (
    continuedSegments?: number[],
    executions?: ProjectRecord["executions"],
  ): ProjectRecord => ({
    ...baseRecord,
    storyPlan: {
      projectId: "p1",
      title: "Dawn on the towpath",
      logline: "A lock-keeper finds the gates jammed.",
      emotionalProgression: ["calm", "unease", "resolve"],
      segmentBeats: ["He walks the towpath.", "He hauls at the beam.", "The gate gives."],
      ...(continuedSegments ? { continuedSegments } : {}),
    },
    ...(executions ? { executions } : {}),
  });

  const execution = (artifact: string, finishedAt: string) => ({
    executionId: `${artifact}-1`,
    artifact,
    scope: "project",
    source: "llm" as const,
    status: "ok" as const,
    startedAt: finishedAt,
    finishedAt,
    durationMs: 1,
  });

  it("lists the beats the arc is made of", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withArc())));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.getByTestId("arc-beats").textContent).toContain("He hauls at the beam.");
  });

  it("marks a beat that carries the previous one on, so sustained action is visible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withArc([2]))));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.getByTestId("arc-beats").textContent).toContain("carries the previous beat on");
  });

  /**
   * A padded tail is a rendering cost, not a typo: each repeated beat is
   * another twenty seconds of a shot the audience has already watched.
   */
  it("names the beats that repeat the beat before them", async () => {
    const repeated = {
      ...withArc(),
      storyPlan: {
        projectId: "p1",
        title: "Dawn on the towpath",
        logline: "A lock-keeper finds the gates jammed.",
        emotionalProgression: ["calm", "unease", "resolve"],
        segmentBeats: [
          "He walks the towpath.",
          "He hauls at the beam.",
          "He hauls at the beam.",
        ],
      },
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(repeated)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-repeated-beats")).toBeTruthy());
    expect(screen.getByTestId("arc-repeated-beats").textContent).toContain("Segment 3");
  });

  it("says nothing about repeats when every beat is its own", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withArc())));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("arc-repeated-beats")).toBeNull();
  });

  it("says when the climax was changed after the arc was written", async () => {
    const record = {
      ...withArc(),
      project: { ...baseRecord.project, climax: "Jenna breaks a bottle" },
      storyPlan: { ...withArc().storyPlan!, writtenAgainst: { climax: "Marcus drops Dale" } },
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-climax-stale")).toBeTruthy());
  });

  it("says nothing about the climax settings on an arc written to them", async () => {
    const record = {
      ...withArc(),
      project: { ...baseRecord.project, climax: "Marcus drops Dale" },
      storyPlan: { ...withArc().storyPlan!, writtenAgainst: { climax: "Marcus drops Dale" } },
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("arc-climax-stale")).toBeNull();
    // Written before the direction was recorded: nothing says which it was for.
    expect(screen.queryByTestId("arc-inputs-stale")).toBeNull();
  });

  it("says when the arc was planned for another direction, and what will happen to it", async () => {
    const record = {
      ...withArc(),
      selectedVariantId: "v2",
      storyPlan: { ...withArc().storyPlan!, writtenAgainst: { selectedVariantId: "v1" } },
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-inputs-stale")).toBeTruthy());
    const note = screen.getByTestId("arc-inputs-stale").textContent;
    expect(note).toContain("for a different creative direction");
    expect(note).toContain("rewrites it first");
  });

  it("says an edited arc planned for another direction is kept until regenerated", async () => {
    const record = {
      ...withArc(undefined, [execution("story_plan", "2026-12-13T10:00:00.000Z")]),
      selectedVariantId: "v2",
      storyPlan: { ...withArc().storyPlan!, writtenAgainst: { selectedVariantId: "v1" } },
      history: [{ at: "2026-12-13T11:00:00.000Z", action: "story_plan.edited" }],
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-inputs-stale")).toBeTruthy());
    expect(screen.getByTestId("arc-inputs-stale").textContent).toContain(
      "kept as it is until you regenerate it",
    );
  });

  const withClimax = (climaxSegment: number, length = 15): ProjectRecord =>
    ({
      ...baseRecord,
      storyPlan: {
        projectId: "p1",
        title: "Last call",
        logline: "An ex-boxer steps in.",
        emotionalProgression: Array.from({ length }, (_, i) => `feeling ${i + 1}`),
        segmentBeats: Array.from({ length }, (_, i) => `Beat number ${i + 1} of the fight.`),
        climaxSegment,
      },
    }) as ProjectRecord;

  /** The live bar fight: knockout at 8 of 15 and seven segments of beer and phone calls. */
  it("says when the climax lands early enough to leave a filler tail", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withClimax(8))));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-early-climax")).toBeTruthy());
    const warning = screen.getByTestId("arc-early-climax").textContent;
    expect(warning).toContain("segment 8 of 15");
    expect(warning).toContain("7 segments of aftermath");
    expect(warning).toContain("at most 2");
    expect(screen.getByTestId("arc-beats").textContent).toContain("· climax");
  });

  it("says nothing when the climax leaves the tail within budget", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withClimax(13))));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("arc-early-climax")).toBeNull();
  });

  /** A longer landing the user asked for in Project Settings is not filler. */
  it("judges the tail against the aftermath the user chose", async () => {
    const record = {
      ...withClimax(12),
      project: { ...baseRecord.project, aftermathScenes: 3 },
    } as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("arc-early-climax")).toBeNull();
  });

  /**
   * A scene intent that is its beat in other words is worse than a missing one:
   * the prompts built from it spend their attention on words the storyboard
   * already had.
   */
  it("names the scene intents that restate their beat instead of directing it", async () => {
    const beats = [
      "He walks the towpath in the early light while the lock stands empty behind him.",
      "He hauls hard at the beam until the timber groans against the swollen frame.",
      "The gate gives all at once and the water shoulders through the open lock.",
    ];
    const restating = {
      ...baseRecord,
      storyPlan: {
        projectId: "p1",
        title: "Dawn on the towpath",
        logline: "A lock-keeper finds the gates jammed.",
        emotionalProgression: ["calm", "unease", "resolve"],
        segmentBeats: beats,
      },
      directorialPlan: {
        creativeThesis: "Hold on faces.",
        // Each intent is its own beat handed back.
        sceneIntent: Object.fromEntries(beats.map((beat, i) => [String(i + 1), beat])),
      },
    } as unknown as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(restating)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("director-restated-beats")).toBeTruthy());
    expect(screen.getByTestId("director-restated-beats").textContent).toContain("3 scene intents");
  });

  it("says nothing when the intents add to their beats", async () => {
    const directing = {
      ...baseRecord,
      storyPlan: {
        projectId: "p1",
        title: "Dawn on the towpath",
        logline: "A lock-keeper finds the gates jammed.",
        emotionalProgression: ["calm", "unease", "resolve"],
        segmentBeats: ["He walks the towpath.", "He hauls at the beam.", "The gate gives."],
      },
      directorialPlan: {
        creativeThesis: "Hold on faces.",
        sceneIntent: {
          "1": "He is a man who believes the morning owes him nothing, and is wrong about that.",
          "2": "Effort stops being routine and becomes a contest he might lose.",
          "3": "Release arrives without triumph; the river was never his to argue with.",
        },
      },
    } as unknown as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(directing)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("director-restated-beats")).toBeNull();
  });

  it("names the plans left describing a story the project no longer plans", async () => {    const record = withArc(undefined, [      execution("directorial_plan", "2026-01-01T00:00:00.000Z"),
      execution("storyboard", "2026-01-01T00:00:00.000Z"),
      // Written last, so both of the above predate it.
      execution("story_plan", "2026-02-01T00:00:00.000Z"),
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-dependents-stale")).toBeTruthy());
    const warning = screen.getByTestId("arc-dependents-stale").textContent ?? "";
    expect(warning).toContain("Director");
    expect(warning).toContain("Storyboard Artist");
    // Never ran, so it cannot be describing the wrong arc.
    expect(warning).not.toContain("Cinematographer");
  });

  it("says nothing when the plans were written after the arc", async () => {
    const record = withArc(undefined, [
      execution("story_plan", "2026-01-01T00:00:00.000Z"),
      execution("directorial_plan", "2026-02-01T00:00:00.000Z"),
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    expect(screen.queryByTestId("arc-dependents-stale")).toBeNull();
  });

  /** Editing the beats changes the story as much as rewriting them. */
  it("names the plans written before the beats were edited by hand", async () => {
    const record = {
      ...withArc(undefined, [
        execution("story_plan", "2026-01-01T00:00:00.000Z"),
        execution("directorial_plan", "2026-02-01T00:00:00.000Z"),
      ]),
      history: [{ at: "2026-03-01T00:00:00.000Z", action: "story_plan.edited" }],
    } as unknown as ProjectRecord;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(record)));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-dependents-stale")).toBeTruthy());
    expect(screen.getByTestId("arc-dependents-stale").textContent).toContain("Director");
  });

  it("offers the arc for editing, one numbered beat per segment", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(withArc([2]))));
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByText(/View or edit Story Arc/)).toBeTruthy());
    const panel = screen.getByText(/View or edit Story Arc/).closest("details")!;
    expect(panel.textContent).toContain("1: He walks the towpath.");
    expect(panel.textContent).toContain("3: The gate gives.");
  });

  it("sends edited beats back in segment order", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(withArc()));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByText(/View or edit Story Arc/)).toBeTruthy());
    const panel = screen.getByText(/View or edit Story Arc/).closest("details")!;
    await user.click(screen.getByText(/View or edit Story Arc/));
    await user.click(within(panel).getByRole("button", { name: "Edit" }));

    const beats = within(panel).getAllByRole("textbox")[2]!;
    await user.clear(beats);
    // Typed out of order on purpose: the number decides the segment, not the line.
    await user.type(beats, "3: The gate gives.{enter}1: He runs the towpath.{enter}2: He hauls at the beam.");
    await user.click(within(panel).getByRole("button", { name: "Save" }));

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit | undefined][];
    const save = calls.find(([url, init]) => url.endsWith("/plans/story") && init?.method === "PATCH");
    const body = JSON.parse(String(save![1]!.body)) as { segmentBeats: string[]; continuedSegments: number[] };
    expect(body.segmentBeats).toEqual([
      "He runs the towpath.",
      "He hauls at the beam.",
      "The gate gives.",
    ]);
  });

  it("asks the server to rewrite the arc", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(withArc()));
    vi.stubGlobal("fetch", fetchMock);
    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() => expect(screen.getByTestId("arc-beats")).toBeTruthy());
    const card = screen.getByTestId("arc-beats").closest("article")!;
    await userEvent.click(card.querySelector("button")!);

    // The stub declares no parameters, so its recorded calls are untyped.
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit | undefined][];
    expect(
      calls.some(
        ([url, init]) =>
          url === "/api/projects/p1/generate-story-plan" && init?.method === "POST",
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Canvas queue reconciliation (SPEC-002)
// ---------------------------------------------------------------------------

type QueueSnapshot = { entries: CanvasRunEntry[]; active: boolean; done: number; total: number };

const CORE = [
  ["world", "World Builder"],
  ["director", "Director"],
  ["cinematographer", "Cinematographer"],
  ["art", "Art Director"],
] as const;

function entry(
  index: number,
  state: CanvasRunState,
  finishedAt = `2026-08-02T10:00:0${index}.000Z`,
): CanvasRunEntry {
  return {
    projectId: "p1",
    agentKey: CORE[index]![0],
    agentName: CORE[index]![1],
    state,
    ...(state === "pending" || state === "running" ? {} : { finishedAt }),
  };
}

function snapshot(states: CanvasRunState[], finishedAtSuffix = ""): QueueSnapshot {
  const entries = states.map((state, i) =>
    entry(i, state, `2026-08-02T10:00:0${i}.00${finishedAtSuffix || "0"}Z`),
  );
  return {
    entries,
    active: entries.some((e) => e.state === "pending" || e.state === "running"),
    done: entries.filter((e) => e.state === "completed").length,
    total: entries.length,
  };
}

const IDLE: QueueSnapshot = { entries: [], active: false, done: 0, total: 0 };

/** A record whose four core plans exist, so the cards read "ready". */
const plannedRecord: ProjectRecord = {
  ...baseRecord,
  worldBible: { premise: "A drowned city keeps its lights on." },
  directorialPlan: { creativeThesis: "Hold on faces." },
  cinematographyPlan: { cameraLanguage: "Long lenses, slow moves.", sceneShotPlans: {} },
  artDirectionPlan: { productionDesign: "Wet concrete and sodium light." },
} as unknown as ProjectRecord;

/**
 * A fake server for the three endpoints the canvas polls. `projectFetches`
 * counts reconciliations, which is what deduplication is measured on.
 */
function server(initial: { record: ProjectRecord; queue: QueueSnapshot }) {
  const state = {
    record: initial.record,
    queue: initial.queue,
    projectFetches: 0,
    onPost: undefined as undefined | (() => void),
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/canvas-run")) {
      if (init?.method === "POST") state.onPost?.();
      return jsonResponse(state.queue);
    }
    if (url.endsWith("/agent-run")) return jsonResponse({ run: null });
    state.projectFetches += 1;
    return jsonResponse(state.record);
  });
  vi.stubGlobal("fetch", fetchMock);
  return state;
}

describe("AgenticCanvas queue reconciliation", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.useRealTimers());

  it("reloads once when the enqueue response is already terminal", async () => {
    const state = server({ record: baseRecord, queue: IDLE });
    // The deterministic queue finishes inside the POST, before any poll runs.
    state.onPost = () => {
      state.queue = snapshot(["completed", "completed", "completed", "completed"]);
      state.record = plannedRecord;
    };

    render(<AgenticCanvas projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("agent-card")).toHaveLength(9));
    expect(state.projectFetches).toBe(1);
    expect(screen.queryAllByText("ready")).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: /run core agents/i }));

    // No refresh, no further poll: the cards converge from the POST response.
    await waitFor(() => expect(screen.getAllByText("ready")).toHaveLength(4));
    expect(state.projectFetches).toBe(2);
    expect(screen.getByTestId("canvas-queue-complete")).toHaveTextContent(
      "Run complete — 4 of 4 agents finished.",
    );
    expect(screen.getByRole("button", { name: /run core agents/i })).toBeEnabled();
  });

  it("keeps slow-run progress and reconciles each snapshot exactly once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const state = server({
      record: baseRecord,
      queue: snapshot(["running", "pending", "pending", "pending"]),
    });

    render(<AgenticCanvas projectId="p1" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("canvas-queue-running")).toBeInTheDocument();
    expect(state.projectFetches).toBe(1);

    // One agent finishes: one reload.
    state.queue = snapshot(["completed", "running", "pending", "pending"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(state.projectFetches).toBe(2);

    // The same snapshot polled again must not reconcile a second time.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(state.projectFetches).toBe(2);

    // The run ends: exactly one final reload.
    state.queue = snapshot(["completed", "completed", "completed", "completed"]);
    state.record = plannedRecord;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(state.projectFetches).toBe(3);
    await waitFor(() => expect(screen.getAllByText("ready")).toHaveLength(4));
    expect(screen.queryByTestId("canvas-queue-running")).toBeNull();

    // Idle cadence backs off and nothing reloads on repeat terminal polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(state.projectFetches).toBe(3);
  });

  /**
   * The Storyboard Artist ran for twenty-four minutes behind a label that never
   * moved, next to a card reading "pending". Both were accurate and together
   * they read as a hang.
   */
  it("says which sub-step a long agent is on, and calls it running rather than pending", async () => {
    const storyboardEntry: CanvasRunEntry = {
      projectId: "p1",
      agentKey: "storyboard",
      agentName: "Storyboard Artist",
      state: "running",
      progress: { phase: "Writing prompts", done: 1, total: 3, sceneNumber: 2 },
    };
    server({
      record: plannedRecord,
      queue: {
        entries: [...(["completed", "completed", "completed", "completed"] as CanvasRunState[]).map(
          (state, i) => entry(i, state),
        ), storyboardEntry],
        active: true,
        done: 4,
        total: 5,
      },
    });

    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() =>
      expect(screen.getByTestId("canvas-run-status")).toHaveTextContent(
        "Running Storyboard Artist — Writing prompts, scene 2 (1 of 3 done). 4 of 5 done.",
      ),
    );
    expect(screen.getByTestId("agent-progress")).toHaveTextContent("Writing prompts, scene 2 (1 of 3 done)");
    // "Running 5 of 5" read as though all five had finished.
    expect(screen.getByRole("button", { name: /running step 5 of 5/i })).toBeInTheDocument();
  });

  it("keeps the plain sentence for an agent that reports no sub-step", async () => {
    server({
      record: baseRecord,
      queue: snapshot(["running", "pending", "pending", "pending"]),
    });

    render(<AgenticCanvas projectId="p1" />);

    await waitFor(() =>
      expect(screen.getByTestId("canvas-run-status")).toHaveTextContent(
        "Running World Builder, 0 of 4 done.",
      ),
    );
    expect(screen.queryByTestId("agent-progress")).toBeNull();
  });

  it("names the failed agent and keeps completed predecessors", async () => {
    const state = server({ record: baseRecord, queue: IDLE });
    state.onPost = () => {
      const failing = snapshot(["completed", "failed", "cancelled", "cancelled"]);
      failing.entries[1]!.error = "director exploded";
      state.queue = failing;
      state.record = { ...baseRecord, worldBible: plannedRecord.worldBible } as ProjectRecord;
    };

    render(<AgenticCanvas projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("agent-card")).toHaveLength(9));
    await userEvent.click(screen.getByRole("button", { name: /run core agents/i }));

    await waitFor(() =>
      expect(screen.getByTestId("canvas-queue-failed")).toHaveTextContent(/director exploded/i),
    );
    expect(screen.getByTestId("canvas-queue-failed")).toHaveTextContent(/Director failed/);
    // The predecessor's artifact survived the failed run.
    expect(screen.getAllByText("ready")).toHaveLength(1);
    expect(screen.queryByTestId("canvas-queue-complete")).toBeNull();
    expect(state.projectFetches).toBe(2);
  });

  it("reports a cancelled run as a completion state", async () => {
    const state = server({ record: baseRecord, queue: IDLE });
    state.onPost = () => {
      state.queue = snapshot(["completed", "cancelled", "cancelled", "cancelled"]);
      state.record = { ...baseRecord, worldBible: plannedRecord.worldBible } as ProjectRecord;
    };

    render(<AgenticCanvas projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("agent-card")).toHaveLength(9));
    await userEvent.click(screen.getByRole("button", { name: /run core agents/i }));

    await waitFor(() =>
      expect(screen.getByTestId("canvas-queue-complete")).toHaveTextContent(
        "Stopped after World Builder; 3 remaining cancelled.",
      ),
    );
  });

  it("clears the previous terminal display when a second run starts", async () => {
    const state = server({ record: baseRecord, queue: IDLE });
    state.onPost = () => {
      state.queue = snapshot(["completed", "completed", "completed", "completed"]);
      state.record = plannedRecord;
    };

    render(<AgenticCanvas projectId="p1" />);
    await waitFor(() => expect(screen.getAllByTestId("agent-card")).toHaveLength(9));
    await userEvent.click(screen.getByRole("button", { name: /run core agents/i }));
    await waitFor(() => expect(screen.getByTestId("canvas-queue-complete")).toBeInTheDocument());

    // Second run: the queue is cleared and re-enqueued server-side.
    state.onPost = () => {
      state.queue = snapshot(["running", "pending", "pending", "pending"]);
    };
    await userEvent.click(screen.getByRole("button", { name: /run core agents/i }));

    await waitFor(() => expect(screen.getByTestId("canvas-queue-running")).toBeInTheDocument());
    expect(screen.queryByTestId("canvas-queue-complete")).toBeNull();
    // Artifacts from the first run are still on screen.
    expect(screen.getAllByText("ready")).toHaveLength(4);
  });
});
