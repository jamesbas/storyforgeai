import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedSentences, PhysicsPanel } from "@/components/storyboard/physics-panel";
import { PhysicsTools } from "@/components/storyboard/physics-tools";
import { actionPoseKey, cardPoseKey, promptPoseKey } from "@/lib/agents/pose-review";
import type { PoseFix, PoseReviews } from "@/lib/schemas/pose-review";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

const project = { physicalChecks: "on" as const, style: "cinematic", sceneContinuity: "reuse_end_frame" as const };
const scene = (n: number): Scene => ({
  id: `s${n}`, sceneNumber: n, title: `Scene ${n}`, storyBeat: "", visualDescription: "", actionDescription: `Card ${n}.`,
  transitionIn: "Continuous", prompts: { startFramePrompt: `Start ${n}.`, endFramePrompt: `End ${n}.`, videoPromptSegment: "Clip." },
} as unknown as Scene);
const scenes = [scene(1), scene(2)];
const reviewed = (index: number, why?: string, sure = true) => ({
  card: { key: cardPoseKey(project, scenes, index), conflicts: why ? [{ code: "pose_impossible" as const, where: "card" as const, statements: [], why, sure }] : [] },
  prompts: { key: promptPoseKey(scenes[index]!)!, conflicts: [] },
  action: { key: actionPoseKey(project, scenes[index]!)!, conflicts: [] },
});
const WHY = "Carl stands and Nina sits.";
const fetchMock = vi.fn();
const answer = (body: unknown, ok = true) => fetchMock.mockResolvedValueOnce({ ok, status: ok ? 200 : 400, json: async () => body });
const sent = (call = 0) => ({ url: fetchMock.mock.calls[call]![0], body: JSON.parse(fetchMock.mock.calls[call]![1].body) });

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

const panel = (reviews?: PoseReviews, fixes?: PoseFix[]) => {
  const onSaved = vi.fn();
  render(<PhysicsPanel projectId="p1" project={project} scene={scenes[1]!} scenes={scenes} reviews={reviews} fixes={fixes} onSaved={onSaved} />);
  return onSaved;
};

describe("the Physics section of a scene", () => {
  it.each([
    ["nobody has looked", undefined, "not checked"],
    ["nothing was found", { s2: reviewed(1) }, "nothing to settle"],
    ["something was found", { s2: reviewed(1, WHY) }, "1 to settle"],
  ])("says so when %s", (_name, reviews, text) => {
    panel(reviews as PoseReviews | undefined);
    expect(screen.getByTestId("physics-panel")).toHaveTextContent(text);
  });

  it("only notes one the readings disagreed on, without opening for it or counting it", () => {
    panel({ s2: reviewed(1, WHY, false) });
    expect(screen.getByTestId("physics-panel")).not.toHaveAttribute("open");
    expect(screen.getByTestId("physics-panel")).toHaveTextContent("nothing to settle · 1 note");
    expect(screen.getByTestId("physics-note")).toHaveTextContent(`may not be a problem: ${WHY}`);
  });

  it("suggests ways to settle one, shows what each changes, and applies the one chosen", async () => {
    const onSaved = panel({ s2: reviewed(1, WHY) });
    const changes = [{ sceneId: "s2", field: "actionDescription", before: "Carl stands. She waves.", after: "Carl kneels. She waves." }];
    answer({ options: [{ label: "He kneels", why: "He is free to.", changes }] });
    fireEvent.click(screen.getByRole("button", { name: "Suggest ways to fix it" }));
    const options = await screen.findByTestId("physics-options");
    expect(sent()).toEqual({ url: "/api/projects/p1/physics/s2", body: { action: "suggest", where: "card", problem: WHY } });
    expect(options).toHaveTextContent("Carl stands. Carl kneels.");
    expect(options).not.toHaveTextContent("She waves");

    answer({ record: { project: { id: "p1" } }, promptsLeft: true });
    fireEvent.click(within(options).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent(1).body).toEqual({ action: "apply", where: "card", problem: WHY, label: "He kneels", changes });
    expect(screen.getByRole("status")).toHaveTextContent("rewrite them before rendering");
  });

  it("takes a change in the writer's own words, for the prompt they choose", async () => {
    panel({ s2: reviewed(1) });
    answer({ options: [] });
    fireEvent.change(screen.getByLabelText("What to change"), { target: { value: "end" } });
    fireEvent.change(screen.getByPlaceholderText("Have him kneel instead"), { target: { value: "Have her sit" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest" }));
    expect(await screen.findByRole("status")).toHaveTextContent("No way was found");
    expect(sent().body).toEqual({ action: "suggest", where: "end", problem: "", wish: "Have her sit" });
  });

  it("lists what was corrected here and undoes it", async () => {
    const fix = { id: "f1", at: "", sceneId: "s2", where: "end" as const, by: "auto" as const, problem: WHY, label: "He kneels", changes: [] };
    const onSaved = panel({ s2: reviewed(1) }, [fix, { ...fix, id: "f2", undone: true }, { ...fix, id: "f3", sceneId: "s1" }]);
    expect(screen.getAllByTestId("physics-fix")).toHaveLength(1);
    expect(screen.getByTestId("physics-fix")).toHaveTextContent("by StoryForge");
    answer({ record: { project: { id: "p1" } } });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent().body).toEqual({ action: "undo", fixId: "f1" });
  });

  it("compares sentence by sentence", () => {
    expect(changedSentences("One. Two. Three.", "One. 2. Three.")).toEqual({ removed: ["Two."], added: ["2."] });
  });
});

describe("the physics check for the board", () => {
  const record = (reviews?: PoseReviews, more: Partial<ProjectRecord> = {}) =>
    ({ project, storyboard: { scenes }, poseReviews: reviews, ...more } as unknown as ProjectRecord);
  /** Scene 2's problem, looked at and left with a way to settle it that needs somebody to agree. */
  const suggested = (before = "Card 2.") => {
    const review = reviewed(1, WHY);
    const changes = [{ sceneId: "s2", field: "actionDescription", before, after: "Carl unties her." }];
    return { s1: reviewed(0), s2: { ...review, card: { ...review.card, conflicts: [{ ...review.card.conflicts[0]!, tried: true, options: [{ label: "He unties her", story: "changes what holds somebody", changes }] }] } } } as PoseReviews;
  };

  it("checks the rest of a board checked in part, and all of one that is up to date", async () => {
    const onStarted = vi.fn();
    const { rerender } = render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0) })} onStarted={onStarted} />);
    answer({ started: true });
    fireEvent.click(screen.getByRole("button", { name: "Check the other 1" }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
    expect(sent()).toEqual({ url: "/api/projects/p1/physics", body: { sceneIds: ["s2"] } });

    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1) })} onStarted={onStarted} />);
    answer({ started: true });
    fireEvent.click(screen.getByRole("button", { name: "Physics check" }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(2));
    expect(sent(1).body).toEqual({});
  });

  it("offers to fix only what has not been tried, and says it does not redo keyframes", async () => {
    const { rerender } = render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY, false) })} />);
    expect(screen.queryByTestId("physics-fix")).toBeNull();
    expect(screen.getByTestId("physics-tools")).toHaveTextContent("nothing to settle · 1 note");
    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY) })} />);
    expect(screen.getByTestId("physics-tools")).toHaveTextContent("It does not redo keyframes.");
    answer({ started: true });
    fireEvent.click(screen.getByRole("button", { name: "Fix 1 problem for me" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(sent().body).toEqual({ sceneIds: ["s2"], fix: true });
    rerender(<PhysicsTools projectId="p1" record={record(suggested())} />);
    expect(screen.queryByTestId("physics-fix")).toBeNull();
  });

  it("lists the fixes that need agreement and uses the ones left ticked in one go", async () => {
    const { rerender } = render(<PhysicsTools projectId="p1" record={record(suggested())} />);
    expect(screen.getByTestId("physics-offered")).toHaveTextContent("He unties her (changes what holds somebody)");
    fireEvent.click(screen.getByLabelText("Use the suggestions for scene 2"));
    expect(screen.getByTestId("physics-accept")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Use the suggestions for scene 2"));
    answer({ started: true });
    fireEvent.click(screen.getByRole("button", { name: "Use the suggested fix" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(sent().body).toEqual({ sceneIds: ["s2"], accept: true });
    // Made from words the card no longer has, so there is nothing to use.
    rerender(<PhysicsTools projectId="p1" record={record(suggested("Something else."))} />);
    expect(screen.queryByTestId("physics-offered")).toBeNull();
  });

  it("offers the keyframes of changed scenes again, all at once", () => {
    const attempt = { id: "a1", sceneId: "s2", startImagePath: "/s.png", endImagePath: "/e.png", createdAt: "2026-01-01", frameRenders: [{ file: "/e.png", written: "of-another-prompt" }] };
    const onRenderKeyframes = vi.fn();
    render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1) }, { attempts: { s2: [attempt] } } as never)} onRenderKeyframes={onRenderKeyframes} />);
    fireEvent.click(screen.getByRole("button", { name: "Re-render keyframes for 1 changed scene" }));
    expect(onRenderKeyframes).toHaveBeenCalledWith(["s2"]);
  });

  it("locks while its job runs, says how the last one ended, and passes on a refusal", async () => {
    const run = { projectId: "p1", agentKey: "storyboard", agentName: "Fixing physics", startedAt: "" };
    const last = { agentName: "Fixing physics", finishedAt: "", message: "Fixed 1 pose." };
    const { rerender } = render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY) })} run={run} last={last} />);
    expect(screen.getByTestId("physics-check")).toBeDisabled();
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY) })} last={last} />);
    expect(screen.getByRole("status")).toHaveTextContent("Fixed 1 pose.");
    answer({ error: "Another job is running." }, false);
    fireEvent.click(screen.getByTestId("physics-check"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Another job is running.");
  });
});