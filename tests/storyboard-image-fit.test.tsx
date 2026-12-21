import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoryboardView } from "@/components/storyboard/storyboard-view";
import { sceneSchema } from "@/lib/schemas/storyboard";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { DEFAULT_PROMPT_BUDGET_SETTINGS } from "@/lib/schemas/prompt-budget-settings";

/**
 * SPEC-014 M4, the 22-of-34 case: a storyboard written under a Qwen Image 2.1
 * pin, whose keyframes now render on Krea 2, which reads about 370 words. The
 * storyboard has to say so, and its button must rewrite only those scenes'
 * image prompts.
 */

const words = (count: number) =>
  `Medium shot, eye level. ${Array.from({ length: count - 4 }, (_, i) => `w${i}`).join(" ")}`;

const scene = (sceneNumber: number, length: number) =>
  sceneSchema.parse({
    id: `s${sceneNumber}`,
    projectId: "p1",
    sceneNumber,
    startTimeSeconds: (sceneNumber - 1) * 20,
    endTimeSeconds: sceneNumber * 20,
    targetDurationSeconds: 20,
    title: `Scene ${sceneNumber}`,
    sceneObjective: "o",
    storyBeat: "b",
    visualDescription: "v",
    actionDescription: "A quiet moment.",
    cameraMovement: "static",
    transitionIn: "cut",
    transitionOut: "cut",
    charactersPresent: [],
    status: "generated",
    prompts: {
      startFramePrompt: words(length),
      endFramePrompt: words(Math.min(length, 120)),
      videoPromptSegment: "c",
      imageNegativePrompt: "",
      videoNegativePrompt: "",
      imagePromptFamily: "qwen21",
    },
  });

const record: ProjectRecord = {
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
    style: "",
    tone: "",
    audience: "general audiences",
    creativeMode: "film_short",
    narrationRequired: false,
    dialogueRequired: false,
    musicRequired: false,
    sfxRequired: false,
    generationMode: "keyframes_only",
    modelStrategy: "auto",
    imageModel: "qwen_image_21_7B",
    useCharacterLibrary: false,
    characterIds: [],
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  storyboard: {
    brief: {} as never,
    visualBible: {} as never,
    scenes: [scene(1, 416), scene(2, 200), scene(3, 441)] as never,
  },
} as ProjectRecord;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url === "/api/projects/p1/model-choice"
      ? { image: { modelType: "krea2_turbo_general_edit_v2", name: "Krea 2 Turbo General Edit v2" } }
      : url === "/api/settings/prompt-budgets"
        ? { settings: DEFAULT_PROMPT_BUDGET_SETTINGS }
        : url.startsWith("/api/characters")
          ? { characters: [] }
          : url === "/api/projects/p1" || url === "/api/projects/p1/prompts"
            ? record
            : url.includes("/queue")
              ? { entries: [] }
              : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("keyframe prompts longer than the rendering model reads", () => {
  it("names the scenes and the model, and rewrites only their image prompts", async () => {
    const user = userEvent.setup();
    render(<StoryboardView projectId="p1" />);

    const banner = await screen.findByTestId("stale-image-prompt-fit");
    expect(banner).toHaveTextContent(
      "2 of 3 scenes have keyframe prompts longer than Krea 2 Turbo General Edit v2 reads (about 350 words).",
    );
    expect(banner).toHaveTextContent("They were written for Qwen Image 2.1");

    await user.click(screen.getByTestId("rewrite-keyframe-prompts"));
    await waitFor(() => {
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit | undefined][];
      const rewrite = calls.find(([url, init]) => url === "/api/projects/p1/prompts" && init?.method === "POST");
      expect(JSON.parse(String(rewrite![1]!.body))).toEqual({ sceneIds: ["s1", "s3"], passes: ["image"] });
    });
  });

  it("stays away when the model that renders reads long prompts", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url === "/api/projects/p1/model-choice"
        ? { image: { modelType: "qwen_image_21_7B", name: "Qwen Image 2.1" } }
        : url === "/api/projects/p1" ? record : url.includes("/queue") ? { entries: [] } : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    render(<StoryboardView projectId="p1" />);

    await screen.findByText("Demo");
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/model-choice"))).toBe(true));
    // Let the answer land before asserting the banner stayed away.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("stale-image-prompt-fit")).not.toBeInTheDocument();
  });
});
