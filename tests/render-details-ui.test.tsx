import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SceneCard } from "@/components/storyboard/scene-card";
import { ActiveRenderPanel, renderChipLabel, stageLabel } from "@/components/storyboard/render-details";
import { useActiveRender } from "@/components/storyboard/use-active-render";
import type { ActiveRender } from "@/lib/services/active-render";
import type { ImageRenderDetails } from "@/lib/schemas/render-details";
import type { SceneAttempt } from "@/lib/schemas/generation";
import type { Scene } from "@/lib/schemas/storyboard";

const details: ImageRenderDetails = {
  job: "keyframe", modelType: "krea2_turbo", modelName: "Krea 2 Turbo", size: "1280x720",
  steps: 8, stepsSource: "recipe", guidance: 0, guidanceSource: "recipe", guidanceActive: false,
  seed: 42, words: 304, tokens: 412, tokensExact: true, tokenLimit: 507, overLimit: undefined,
  negative: "folded", loras: [{ name: "film.safetensors", multiplier: "0.8" }], profile: undefined,
  photos: 2, sourceFrame: true, prompt: "The prompt as sent.", negativePrompt: undefined,
  file: "/out/end-render.png", seconds: 74,
};

const active: ActiveRender = {
  sceneId: "s5", sceneNumber: 5, frame: "end", state: "running", phase: "inference",
  step: 5, totalSteps: 8, progress: 62.5, elapsedSeconds: 74, details,
};

afterEach(() => vi.unstubAllGlobals());

describe("the image rendering now", () => {
  it("shows the settings, the prompt length and the step", () => {
    render(<ActiveRenderPanel render={active} />);
    const panel = screen.getByTestId("active-render");
    for (const text of ["Scene 5 · End frame", "Rendering · step 5 of 8 · 1:14", "Krea 2 Turbo", "1280×720", "0 (off)", "304", "412 of 507 tokens"]) {
      expect(panel).toHaveTextContent(text);
    }
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "63");
    expect(screen.queryByTestId("render-over-limit")).toBeNull();
  });

  it("marks an estimated count, and warns when the end of the prompt is ignored", () => {
    render(<ActiveRenderPanel render={{ ...active, details: { ...details, tokensExact: false, overLimit: "cut" } }} />);
    expect(screen.getByTestId("active-render")).toHaveTextContent("~412 of 507 tokens · estimated");
    expect(screen.getByTestId("render-over-limit")).toHaveTextContent("the end of it is ignored");
  });

  it("tells waiting, loading and a phase it has no name for apart", () => {
    expect(stageLabel({ state: "waiting" })).toBe("Waiting for the GPU");
    expect(stageLabel({ state: "running", phase: "loading_model" })).toBe("Loading the model");
    expect(stageLabel({ state: "running", phase: "vae_decoding" })).toBe("Vae decoding");
  });

  it("keeps the chip short", () => {
    expect(renderChipLabel(active)).toBe("end frame 5/8");
    expect(renderChipLabel({ ...active, step: undefined, swap: { character: "Ana", pass: 1, of: 2 } })).toBe("swapping face");
  });

  it("follows a job found on load to its end, then stops asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answers = [active, null, null];
    const fetchMock = vi.fn(async () => Response.json({ render: answers.shift() ?? null }));
    vi.stubGlobal("fetch", fetchMock);
    const Probe = () => <p>{useActiveRender("p1", false)?.sceneNumber ?? "idle"}</p>;
    render(<Probe />);
    await screen.findByText("5");
    await vi.advanceTimersByTimeAsync(2100);
    await waitFor(() => expect(screen.getByText("idle")).toBeInTheDocument());
    const asked = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(asked);
    vi.useRealTimers();
  });
});

describe("a finished frame's details on the scene card", () => {
  const scene = {
    id: "s5", sceneNumber: 5, title: "Arrival", targetDurationSeconds: 20, status: "generated",
    prompts: { startFramePrompt: "s", endFramePrompt: "e", videoPromptSegment: "v", videoNegativePrompt: "", imageNegativePrompt: "" },
  } as unknown as Scene;

  it("are removed only once that is confirmed, for the picture they belong to", async () => {
    const attempt = {
      id: "a1", sceneId: "s5", attemptNumber: 1, endImagePath: "/out/end-render.png",
      settingsIds: [], approved: false, createdAt: "", frameRenders: [details],
    } as SceneAttempt;
    const onRemove = vi.fn();
    render(<SceneCard scene={scene} attempt={attempt} onRemoveRenderDetails={onRemove} />);
    await userEvent.click(screen.getByText(/End frame render details/));
    await userEvent.click(screen.getByRole("button", { name: "Remove these details" }));
    expect(screen.getByRole("group", { name: /remove end frame render details/i })).toHaveTextContent("The picture stays.");
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(onRemove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remove these details" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith("/out/end-render.png");
  });

  it("finds a swapped frame's render by its original, and shows none for a frame without one", async () => {
    const attempt = {
      id: "a1", sceneId: "s5", attemptNumber: 1, startImagePath: "/out/carried.png",
      endImagePath: "/out/end-swapped.png", endImageSourcePath: "/out/end-render.png",
      settingsIds: [], approved: false, createdAt: "", frameRenders: [details],
    } as SceneAttempt;
    render(<SceneCard scene={scene} attempt={attempt} />);
    const row = screen.getByTestId("saved-render-details");
    expect(row).toHaveTextContent("End frame render details · Krea 2 Turbo · 1280×720 · 8 steps · CFG 0 (off) · 412 of 507 tokens");
    expect(row).toHaveTextContent("before its face swap");

    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await userEvent.click(within(row).getByText("Copy prompt"));
    expect(writeText).toHaveBeenCalledWith("The prompt as sent.");
  });
});