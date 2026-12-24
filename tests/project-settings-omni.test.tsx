import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSettings } from "@/components/settings/project-settings";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { WangpModel } from "@/lib/schemas/wangp";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const baseProject: ProjectRecord["project"] = {
  id: "omni-project",
  title: "Mara at the window",
  concept: "Mara turns from the window.",
  requestedDurationSeconds: 40,
  segmentSeconds: 20,
  segmentCount: 2,
  generatedDurationSeconds: 40,
  finalTrimSeconds: 0,
  aspectRatio: "16:9",
  resolutionPreset: "draft",
  style: "Naturalistic",
  tone: "Quiet",
  creativeMode: "film_short",
  narrationRequired: false,
  dialogueRequired: false,
  musicRequired: false,
  sfxRequired: false,
  generationMode: "video_segments",
  modelStrategy: "auto",
  videoModel: "minimax_h3_fl2va",
  videoTier: "fl2va",
  useCharacterLibrary: true,
  characterIds: ["mara"],
  status: "draft",
  createdAt: "2026-10-25T00:00:00.000Z",
  updatedAt: "2026-10-25T00:00:00.000Z",
};

describe("H3 Omni in project settings", () => {
  it.each(["minimax_h3_fasth3_omni", "minimax_h3_fasth3_omni_nvfp4"])(
    "enables reference controls when %s is selected from the model list",
    async (modelType) => {
      let record: ProjectRecord = { project: { ...baseProject } };
      const models: WangpModel[] = ["minimax_h3_fl2va", modelType].map((type) => ({
        modelType: type,
        name: type,
        metadata: {
          family: "minimax_h3",
          mainOutput: "video",
          inputs: ["text", "image"],
          availability: "available",
        },
      }));
      const response = (body: unknown) => new Response(JSON.stringify(body));
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/projects/omni-project") return response(record);
        if (url === "/api/projects/omni-project/models" && init?.method === "PATCH") {
          record = {
            ...record,
            project: { ...record.project, ...JSON.parse(String(init.body)) },
          };
          return response(record);
        }
        if (url === "/api/projects/omni-project/model-choice") {
          return response({
            status: { enabled: true, mode: "live", ok: true, url: "http://localhost/mcp" },
            image: null,
            video: null,
          });
        }
        if (url.startsWith("/api/wangp/models?")) {
          const video = url.includes("output=video");
          return response({
            models: video ? models : [],
            total: video ? models.length : 0,
            availabilityKnown: true,
          });
        }
        if (url.startsWith("/api/wangp/loras?")) {
          return response({ supported: false, modelType: "", reason: "No LoRAs in this test." });
        }
        if (url === "/api/characters") return response({ characters: [] });
        throw new Error(`Unexpected request: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      const user = userEvent.setup();
      render(<ProjectSettings projectId="omni-project" />);

      const picker = await screen.findByRole("combobox", { name: /Video model \(clips\)/ });
      await screen.findByRole("option", { name: new RegExp(modelType) });
      await user.selectOptions(picker, modelType);

      expect(await screen.findByRole("radio", { name: /^Reference mode/ })).toBeChecked();
      expect(screen.getByRole("radio", { name: /^Reference mode/ })).toBeEnabled();
      expect(screen.getByRole("radio", { name: /^First and last frame/ })).not.toBeChecked();
      expect(
        screen.getByRole("radio", { name: /^Send each character's photograph/ }),
      ).toBeChecked();
      expect(screen.getByRole("combobox", { name: /^Photographs sent per character/ })).toBeEnabled();
      expect(picker).toHaveValue(modelType);
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/omni-project/models",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ videoModel: modelType }) }),
      );
    },
  );
});

describe("Image speed-ups in project settings", () => {
  const VIGGLE = "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json";
  const PRUNA_8 = "accelerator_profile:qwen21/Pruna v0.1 8 Steps.json";
  const PDMD2 = "accelerator_profile:minimax_h3_image/pDMD 2 Steps.json";
  const H3_RESET = "accelerator_profile:minimax_h3_image/H3-Image 6 Steps (Reset).json";

  /** Serves the settings screen one project, its model-choice image entry and WanGP's profile lists. */
  function serve(project: ProjectRecord["project"], image: unknown, profiles: Record<string, unknown[]>) {
    const record: ProjectRecord = { project };
    const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/projects/${project.id}`) return response(record);
      if (url === `/api/projects/${project.id}/models` && init?.method === "PATCH") return response(record);
      if (url === `/api/projects/${project.id}/model-choice`) {
        return response({
          status: { enabled: true, mode: "live", ok: true, url: "http://localhost/mcp" },
          image,
          video: null,
        });
      }
      const listed = /^\/api\/wangp\/models\/([^/]+)\/profiles$/.exec(url);
      if (listed) return response({ profiles: profiles[decodeURIComponent(listed[1]!)] ?? [] });
      if (url.startsWith("/api/wangp/models/")) return response({}, 404);
      if (url.startsWith("/api/wangp/models?")) return response({ models: [], total: 0, availabilityKnown: true });
      if (url.startsWith("/api/wangp/loras?")) {
        return response({ supported: false, modelType: "", reason: "No LoRAs in this test." });
      }
      if (url === "/api/characters") return response({ characters: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("shows the profile's steps and CFG, keeps the user's own aside, and turns it off", async () => {
    const fetchMock = serve(
      {
        ...baseProject,
        id: "qwen-project",
        imageModel: "qwen_image_21_7B",
        resolutionPreset: "native",
        imageStepsByModel: { qwen_image_21_7B: 50 },
        imageGuidanceByModel: { qwen_image_21_7B: 5 },
        imageAcceleratorProfiles: { qwen_image_21_7B: VIGGLE },
      },
      {
        modelType: "qwen_image_21_7B",
        name: "Qwen Image 2.1",
        steps: { value: 6, reason: "accelerator_profile", setAside: { steps: 50 } },
        guidance: {
          exposed: true,
          value: 1,
          source: "accelerator_profile",
          auto: 4,
          autoSource: "storyforge",
          min: 0,
          max: 20,
          override: 5,
          setAside: 5,
        },
        profile: { id: VIGGLE, name: "Viggle Turbo v0.2.1 6 Steps", steps: 6, guidance: 1 },
      },
      {
        qwen_image_21_7B: [
          { id: PRUNA_8, name: "Pruna v0.1 8 Steps", recommended: true },
          { id: VIGGLE, name: "Viggle Turbo v0.2.1 6 Steps", recommended: false },
        ],
      },
    );
    const user = userEvent.setup();
    render(<ProjectSettings projectId="qwen-project" />);

    const steps = await screen.findByRole("spinbutton", { name: /Image steps · Qwen Image 2.1/ });
    expect(steps).toBeDisabled();
    expect(steps).toHaveAttribute("placeholder", "6 (set by Viggle Turbo v0.2.1 6 Steps)");
    expect(screen.getByText("your 50 for Qwen Image 2.1 is kept for when the profile is off")).toBeInTheDocument();
    const cfg = screen.getByRole("spinbutton", { name: /Guidance \(CFG\) · Qwen Image 2.1/ });
    expect(cfg).toBeDisabled();
    expect(cfg).toHaveAttribute("placeholder", "1 (set by Viggle Turbo v0.2.1 6 Steps)");
    expect(screen.getByText("your 5 for Qwen Image 2.1 is kept for when the profile is off")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset to recommended" })).toBeNull();

    const picker = await screen.findByRole("combobox", { name: /Accelerator profile · Qwen Image 2.1/ });
    expect(picker).toHaveValue(VIGGLE);
    expect(screen.getByRole("option", { name: /^Pruna v0\.1 8 Steps — draft only/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /WanGP's suggestion/ })).toBeNull();
    expect(screen.getByText(/Qwen Image 2\.1 Turbo, a separate distilled model/)).toBeInTheDocument();

    await user.selectOptions(picker, "");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/qwen-project/models",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: null } }),
      }),
    );
  });

  it("hides WanGP's reset profile and warns about a profile tested poorly below Native", async () => {
    serve(
      {
        ...baseProject,
        id: "h3-project",
        imageModel: "minimax_h3_image",
        resolutionPreset: "high",
        imageAcceleratorProfiles: { minimax_h3_image: PDMD2 },
      },
      {
        modelType: "minimax_h3_image",
        name: "MiniMax H3 Image",
        steps: { value: 2, reason: "accelerator_profile" },
        profile: { id: PDMD2, name: "pDMD 2 Steps", steps: 2, guidance: 1 },
      },
      {
        minimax_h3_image: [
          { id: H3_RESET, name: "H3-Image 6 Steps (Reset)", recommended: false },
          { id: PDMD2, name: "pDMD 2 Steps", recommended: false },
        ],
      },
    );
    render(<ProjectSettings projectId="h3-project" />);

    const picker = await screen.findByRole("combobox", { name: /Accelerator profile · MiniMax H3 Image/ });
    expect(picker).toHaveValue(PDMD2);
    expect(screen.queryByRole("option", { name: /\(Reset\)/ })).toBeNull();
    expect(screen.getByText(/pDMD 2 Steps left a visible mesh texture over keyframes below Native/)).toBeInTheDocument();
  });

  it("shows the size H3 Image really makes on the keyframe buttons, and says why three match", async () => {
    const one = "2720x1536";
    serve(
      { ...baseProject, id: "h3-sizes", imageModel: "minimax_h3_image", aspectRatio: "16:9" },
      {
        modelType: "minimax_h3_image", name: "MiniMax H3 Image",
        native: { size: "5472x3072" }, sizes: { draft: one, standard: one, high: one },
      },
      {},
    );
    render(<ProjectSettings projectId="h3-sizes" />);

    expect(await screen.findByTestId("keyframe-native-hint")).toHaveTextContent(
      "Draft, Standard and High are the same on MiniMax H3 Image: 2720×1536, the closest 16:9 size it offers. Native on MiniMax H3 Image: 5472×3072",
    );
    // The clip buttons keep the video model's own sizes.
    expect(screen.getAllByRole("button", { name: /^(draft|standard|high) ?2720x1536$/i })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /^(draft|standard|high) ?\d+x\d+$/i })).toHaveLength(6);
  });

  it.each([
    ["notes", { physicalChecks: "on", endFrameReferences: false }, true],
    ["says nothing where the carried frame is shown to the model", { physicalChecks: "on", endFrameReferences: true }, false],
    ["says nothing with physical checks off", { endFrameReferences: false }, false],
  ] as const)("%s that each keyframe redraws the set", async (_name, settings, shown) => {
    serve({ ...baseProject, id: "set-project", sceneContinuity: "reuse_end_frame", ...settings }, null, {});
    render(<ProjectSettings projectId="set-project" />);
    expect(await screen.findByTestId("physical-checks")).toHaveValue(settings.hasOwnProperty("physicalChecks") ? "auto" : "off");
    expect(screen.queryByTestId("set-redrawn-note") !== null).toBe(shown);
  });
});
