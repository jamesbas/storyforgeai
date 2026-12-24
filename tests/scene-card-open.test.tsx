import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SceneCard } from "@/components/storyboard/scene-card";
import { openLinkedScene, setAllSceneCards } from "@/components/storyboard/scene-card-open";
import type { Attention } from "@/components/storyboard/scene-attention";
import type { Scene } from "@/lib/schemas/storyboard";

/** Scene cards start closed, and whatever leads to a scene opens it. */

const scene = (n: number) => ({
  id: `s${n}`, sceneNumber: n, title: `Title ${n}`, targetDurationSeconds: 20, status: "planned", sceneObjective: `Objective ${n}`,
  prompts: { startFramePrompt: `Start ${n}`, endFramePrompt: "e", videoPromptSegment: "v", videoNegativePrompt: "", imageNegativePrompt: "" },
} as unknown as Scene);
const LABEL: Attention = { kind: "prompt_warnings", text: "1 prompt warning", opens: "prompts" };

afterEach(() => { window.location.hash = ""; document.removeEventListener("click", openLinkedScene); });

describe("a scene card", () => {
  it("starts closed with its heading and what it needs in view, and opens from the heading", async () => {
    render(<SceneCard scene={scene(1)} attention={[LABEL]} orderNotice="Moved." />);
    expect(screen.getByText("Objective 1")).not.toBeVisible();
    for (const shown of [screen.getByRole("heading", { name: /Scene 1 — Title 1/ }), screen.getByText(/1 prompt warning/), screen.getByText("Moved.")]) {
      expect(shown).toBeVisible();
    }
    await userEvent.click(screen.getByRole("heading", { name: /Scene 1/ }));
    expect(screen.getByText("Objective 1")).toBeVisible();
    // Moved inside with the rest, not said twice.
    expect(screen.getAllByText(/1 prompt warning/)).toHaveLength(1);
  });

  it("opens for a label on it, a link to it and an address that names it", async () => {
    Element.prototype.scrollIntoView = () => {};
    document.addEventListener("click", openLinkedScene);
    window.location.hash = "#scene-s3";
    render(<><a href="#scene-s2">Scene 2</a><SceneCard scene={scene(1)} attention={[LABEL]} /><SceneCard scene={scene(2)} /><SceneCard scene={scene(3)} /></>);
    expect(screen.getByText("Objective 3")).toBeVisible();
    await userEvent.click(screen.getByRole("link", { name: "Scene 2" }));
    expect(screen.getByText("Objective 2")).toBeVisible();
    expect(screen.getByText("Objective 1")).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /1 prompt warning/ }));
    expect(screen.getByText("Objective 1")).toBeVisible();
  });

  it("opens and closes with the others", async () => {
    render(<><SceneCard scene={scene(1)} attention={[LABEL]} /><SceneCard scene={scene(2)} /></>);
    act(() => setAllSceneCards(true));
    for (const n of [1, 2]) expect(screen.getByText(`Objective ${n}`)).toBeVisible();
    act(() => setAllSceneCards(false));
    for (const n of [1, 2]) expect(screen.getByText(`Objective ${n}`)).not.toBeVisible();
    await waitFor(() => expect(screen.getByText(/1 prompt warning/)).toBeVisible());
  });
});