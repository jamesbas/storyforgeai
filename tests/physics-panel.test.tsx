import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedSentences, PhysicsPanel } from "@/components/storyboard/physics-panel";
import { PhysicsTools } from "@/components/storyboard/physics-tools";
import { cardPoseKey, promptPoseKey } from "@/lib/agents/pose-review";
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
  const record = (reviews?: PoseReviews) => ({ project, storyboard: { scenes }, poseReviews: reviews } as unknown as ProjectRecord);

  it("checks the rest of a board checked in part, and all of one that is up to date", async () => {
    const { rerender } = render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0) })} onSaved={vi.fn()} />);
    answer({ record: record(), checked: 1, open: 0, missed: [] });
    fireEvent.click(screen.getByRole("button", { name: "Check the other 1" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Checked 1 scene. Nothing impossible is left.");
    expect(sent()).toEqual({ url: "/api/projects/p1/physics", body: { sceneIds: ["s2"], fix: false } });

    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1) })} onSaved={vi.fn()} />);
    answer({ record: record(), checked: 2, open: 0, missed: [] });
    fireEvent.click(screen.getByRole("button", { name: "Physics check" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent(1).body).toEqual({ fix: false });
  });

  it("offers to correct the obvious only where something is open, and says what is left", async () => {
    const { rerender } = render(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1) })} onSaved={vi.fn()} />);
    expect(screen.queryByTestId("physics-fix")).toBeNull();
    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY, false) })} onSaved={vi.fn()} />);
    expect(screen.queryByTestId("physics-fix")).toBeNull();
    expect(screen.getByTestId("physics-tools")).toHaveTextContent("nothing to settle · 1 note");
    rerender(<PhysicsTools projectId="p1" record={record({ s1: reviewed(0), s2: reviewed(1, WHY) })} onSaved={vi.fn()} />);
    answer({ record: record(), fixed: 1, open: 2, missed: [2] });
    fireEvent.click(screen.getByTestId("physics-fix"));
    expect(await screen.findByRole("status")).toHaveTextContent("Corrected 1 pose. 2 poses left for you to settle, under Physics on the scene. The model gave nothing usable for scene 2; check again to retry.");
    expect(sent().body).toEqual({ sceneIds: ["s2"], fix: true });
  });
});