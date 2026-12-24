import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BoardAttention, SceneAttention, sceneAttention } from "@/components/storyboard/scene-attention";
import { ScenePromptsPanel } from "@/components/storyboard/scene-prompts-panel";
import { cardPoseKey } from "@/lib/agents/pose-review";
import { promptNotes, promptsKey } from "@/lib/agents/prompt-notes";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

/** What the top of a card and of the board says is worth a look. */

const project = { physicalChecks: "on" as const, style: "cinematic", sceneContinuity: "reuse_end_frame" as const };
const scene = (n: number, promptWarnings: string[] = []) => ({
  id: `s${n}`, sceneNumber: n, title: `Scene ${n}`, storyBeat: "", visualDescription: "", actionDescription: `Card ${n}.`, transitionIn: "Continuous",
  prompts: { startFramePrompt: "Start.", endFramePrompt: "End.", videoPromptSegment: "Clip.", imageNegativePrompt: "", videoNegativePrompt: "", promptQualityChecklist: [], promptWarnings },
} as unknown as Scene);
const board = (scenes: Scene[], more: Record<string, unknown> = {}) => ({ project, storyboard: { scenes }, ...more } as unknown as ProjectRecord);
const wrote = (artifact: string, source: string, extra = {}) => ({ executionId: artifact, artifact, source, status: "degraded", startedAt: "", finishedAt: "", durationMs: 1, ...extra });
const said = (record: ProjectRecord, index = 0) => sceneAttention(record, record.storyboard!.scenes[index]!).map(({ text }) => text);

describe("what is worth a look on a scene", () => {
  it("says nothing of a scene the model wrote and nothing was found in, tidied or not", () => {
    expect(said(board([scene(1)], { executions: [wrote("s1.image_prompt", "hybrid"), wrote("s1.video_prompt", "llm")] }))).toEqual([]);
  });

  it("names what the built-in builder wrote, but not where there is no model to have written it", () => {
    const built = (more = {}) => [wrote("s1.image_prompt", "deterministic", more), wrote("s1.video_prompt", "llm")];
    expect(said(board([scene(1)], { executions: built() }))).toEqual(["Keyframe prompts written by the built-in builder"]);
    // Replaced by hand since.
    expect(said(board([scene(1)], { executions: built({ written: "other" }) }))).toEqual([]);
    expect(said(board([scene(1)], { executions: built({ fallbackReason: "provider_disabled" }) }))).toEqual([]);
    expect(said(board([scene(1)], { executions: [...built(), wrote("s1.video_prompt", "deterministic")] }))).toEqual(["Prompts written by the built-in builder"]);
  });

  it("counts prompt warnings, physics still to settle and keyframe errors, and leaves notes out", () => {
    const scenes = [scene(1, ["Too long.", "Two shots."])];
    const conflict = (why: string, sure: boolean) => ({ code: "pose_impossible", where: "card", statements: [], why, sure });
    const finding = (id: string, severity: string, more = {}) => ({ id, code: "x", severity, field: "endFramePrompt", evidence: "", explanation: "", ...more });
    const record = board(scenes, {
      poseReviews: { s1: { card: { key: cardPoseKey(project, scenes, 0), conflicts: [conflict("Far apart.", true), conflict("Perhaps.", false)] } } },
      sceneChecks: { s1: { keyframes: { inputHash: "h", findings: [finding("a", "error"), finding("b", "warning")] } } },
    });
    expect(said(record)).toEqual(["2 prompt warnings", "Physics: 1 to settle", "1 keyframe problem"]);
    // The pictures have been rendered again since that check.
    expect(sceneAttention(record, scenes[0]!, { s1: { keyframes: "out_of_date" } }).map(({ kind }) => kind)).not.toContain("keyframes_checked");
  });

  it("says what could not be put right in a prompt, in plain words, until the prompt changes", () => {
    const one = scene(1, ["end: action_dropped"]);
    const execution = wrote("s1.image_prompt", "hybrid", {
      detail: "repaired=motion_in_still; unresolved=action_dropped,position_unstated,over_budget", written: promptsKey("image", one.prompts),
    });
    const record = board([one], { executions: [execution] });
    // The one already in the warnings is not counted twice, nor is a prompt a little over its length.
    expect(said(record)).toEqual(["2 prompt warnings"]);
    render(<ScenePromptsPanel projectId="p1" scene={one} execution={execution as never} notes={promptNotes(record.executions, one)} />);
    expect(screen.getByText("End frame: The card's physical action is not described in this prompt.")).toBeInTheDocument();
    expect(screen.getByText("The prompt does not say how the bodies are placed.")).toBeInTheDocument();
    expect(screen.getByTestId("execution-badge")).toHaveTextContent("something to review");
    expect(promptNotes(record.executions, { ...one, prompts: { ...one.prompts, endFramePrompt: "Another." } })).toEqual([]);
  });

  it("does not ask for a review of a prompt whose every fault was put right", () => {
    render(<ScenePromptsPanel projectId="p1" scene={scene(1)} execution={wrote("s1.image_prompt", "hybrid", { fallbackReason: "invalid_set", detail: "repaired=motion_in_still" }) as never} />);
    expect(screen.getByTestId("execution-badge").textContent).toBe("From the model, tidied by StoryForge");
  });

  it("opens the part of the card that deals with it", async () => {
    Element.prototype.scrollIntoView = () => {};
    render(
      <article id="scene-s1">
        <SceneAttention sceneId="s1" items={[{ kind: "prompt_warnings", text: "1 prompt warning", opens: "prompts" }]} />
        <details data-scene-part="prompts"><summary>Prompts</summary></details>
      </article>,
    );
    await userEvent.click(screen.getByRole("button", { name: /1 prompt warning/ }));
    expect(screen.getByText("Prompts").closest("details")).toHaveAttribute("open");
  });

  it("lists the scenes for the board by what they need, and nothing when none do", () => {
    const { container, rerender } = render(<BoardAttention record={board([scene(1), scene(2, ["Too long."]), scene(3, ["Too long."])])} />);
    expect(screen.getByTestId("board-attention")).toHaveTextContent("Prompt warnings: 2, 3");
    expect(screen.getByRole("link", { name: "3" })).toHaveAttribute("href", "#scene-s3");
    rerender(<BoardAttention record={board([scene(1)])} />);
    expect(container).toBeEmptyDOMElement();
  });
});