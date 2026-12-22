/**
 * Centralized configuration and feature flags.
 * Reads process.env once and exposes a typed, immutable object.
 * Every external integration defaults to off/local so the app boots in demo mode
 * with an empty environment (generic-build-spec Section 5.2).
 */

import type { FaceSwapMethod } from "@/lib/wangp/face-swap-preset";

function bool(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function str(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export type PersistenceMode = "memory" | "file" | "prisma";

/**
 * Defaults to `file`: a storyboard costs minutes of GPU time, and losing every
 * project on restart is a poor trade for the simplicity of an in-memory store.
 * `memory` stays available for tests and throwaway runs.
 */
const persistenceRaw = str(process.env.STORYFORGE_PERSISTENCE, "file");
const persistence: PersistenceMode =
  persistenceRaw === "prisma" ? "prisma" : persistenceRaw === "memory" ? "memory" : "file";

export const config = {
  env: str(process.env.NODE_ENV, "development"),
  dataDir: str(process.env.STORYFORGE_DATA_DIR, "./projects"),
  persistence,
  /**
   * Network trust boundary (SPEC-007A-lite).
   *
   * Not authentication — Tailscale ACLs answer "who is this?". This answers
   * "did the operator's own browser mean to send this?", which is the question
   * a local app still has open: a cross-origin form POST needs no CORS
   * preflight, so any page the operator visits could otherwise drive the API.
   */
  access: {
    /** Next binds every interface when unset, including whatever LAN you are on. */
    bindHost: str(process.env.STORYFORGE_BIND_HOST, "127.0.0.1"),
    port: str(process.env.PORT, "3200"),
    allowedHosts: str(process.env.STORYFORGE_ALLOWED_HOSTS, "localhost,127.0.0.1,[::1]"),
    /** Distinguishes "left at the default" from "deliberately set to the default". */
    allowedHostsWasSet: Boolean(process.env.STORYFORGE_ALLOWED_HOSTS?.trim()),
  },
  defaults: {
    segmentSeconds: int(process.env.DEFAULT_SEGMENT_SECONDS, 20),
    aspectRatio: str(process.env.DEFAULT_ASPECT_RATIO, "16:9"),
    fps: int(process.env.DEFAULT_FPS, 24),
    resolution: str(process.env.DEFAULT_RESOLUTION, "1280x720"),
    /**
     * The image model a new project starts pinned to.
     *
     * Automatic selection cannot rank ~200 published models, and the one it
     * lands on is rarely the one you want. FLUX 3 Klein (NVFP4) since 3.46
     * (SPEC-014 D7): at its Native 2048x1152 it scored 9.0 of 10 on the
     * text-only adherence test in about 14 s, read long prompts in full, and
     * handled StoryForge's carried-frame edits (report §7, §7.1). Krea 2 Turbo
     * Identity Edit, the default before, is a click away and remains the face
     * swap engine.
     *
     * Only a starting value: saved Default models win, the Settings screen
     * lists everything installed and a project keeps whatever it is set to. A
     * pin that turns out not to be installed falls back to automatic selection
     * and says so in the log, so this cannot strand a machine that lacks it.
     */
    imageModel: str(process.env.DEFAULT_IMAGE_MODEL, "flux3_klein_nvfp4"),
    /**
     * Where a pre-3.42 step count saved in the app-wide defaults with no
     * default image model is filed as the defaults load: the model new projects
     * landed on when it was saved (Krea 2 Turbo Edit until 3.46, or whatever
     * `DEFAULT_IMAGE_MODEL` named), so the new default does not inherit a count
     * chosen for another model.
     */
    legacyStepsImageModel: str(process.env.DEFAULT_IMAGE_MODEL, "krea2_turbo_edit"),
  },
  flags: {
    aiPlanning: bool(process.env.AI_PLANNING_ENABLED, false),
    wangpMcp: bool(process.env.WANGP_MCP_ENABLED, false),
    ffmpeg: bool(process.env.FFMPEG_ENABLED, false),
    deepyAssist: bool(process.env.DEEPY_ASSIST_ENABLED, false),
    animaticAssembly: bool(process.env.ANIMATIC_ASSEMBLY_ENABLED, false),
    platformDerivatives: bool(process.env.PLATFORM_DERIVATIVES_ENABLED, false),
    /**
     * Structured media prompt composer (SPEC-003).
     *
     * Off until fixed-seed comparisons have been run per model family: it
     * changes every prompt sent to WanGP, and the only honest way to know a
     * prompt change is an improvement is to render with it.
     */
    mediaPromptComposerV2: bool(process.env.MEDIA_PROMPT_COMPOSER_V2, false),
    /**
     * MiniMax H3's native prompt envelope.
     *
      * Fixed-seed comparisons found that the earlier apparent dialogue failure
      * came from a contradictory visual exclusion, not the envelope. Default to
      * MiniMax's documented format; the flag remains an emergency rollback.
     */
     h3NativePromptFormat: bool(process.env.H3_NATIVE_PROMPT_FORMAT, true),
    /**
     * Name each reference picture's role at render (SPEC-015): "<image1> is the
     * scene to edit. <image2> is a photograph of Maya." in the rendering
     * model's own convention.
     *
     * Off until side-by-side renders show it helps: it changes the prompt of
     * every keyframe sent with two or more images.
     */
    imageReferenceLegend: bool(process.env.IMAGE_REFERENCE_LEGEND, false),
    /**
     * Durable task state and recovery (SPEC-008).
     *
     * Off until live reconciliation is proven. While off the legacy in-memory
     * queues run unchanged; the two drainers never run for one project.
     */
    durableTasks: bool(process.env.DURABLE_TASKS, false),
  },
  ffmpeg: {
    path: str(process.env.FFMPEG_PATH, "ffmpeg"),
    probePath: str(process.env.FFPROBE_PATH, "ffprobe"),
    preset: str(process.env.FFMPEG_PRESET, "medium"),
    crf: int(process.env.FFMPEG_CRF, 20),
    timeoutMs: int(process.env.FFMPEG_TIMEOUT_MS, 900_000),
    // Defaults match WanGP LTX-2 output (aac, 48 kHz, stereo) so the assembly
    // re-encode is a passthrough-equivalent rather than a resample.
    audioCodec: str(process.env.FFMPEG_AUDIO_CODEC, "aac"),
    audioBitrate: str(process.env.FFMPEG_AUDIO_BITRATE, "192k"),
    audioSampleRate: int(process.env.FFMPEG_AUDIO_SAMPLE_RATE, 48_000),
    audioChannelLayout: str(process.env.FFMPEG_AUDIO_CHANNEL_LAYOUT, "stereo"),
  },
  wangp: {
    url: str(process.env.WANGP_MCP_URL, "http://127.0.0.1:7866/mcp"),
    outputDir: str(process.env.WANGP_OUTPUT_DIR, ""),
    loraRoot: str(process.env.WANGP_LORA_ROOT, ""),
    /**
     * LoRA Manager sidecar records (`<name>.json` with display name and trigger
     * words). Defaults to the `loras_metadata` folder WanGP keeps beside
     * `loras`, so configuring `WANGP_LORA_ROOT` alone is enough.
     */
    loraMetadataRoot: str(process.env.WANGP_LORA_METADATA_ROOT, ""),
    // Live generation is minutes-long; the mock completes in two polls.
    pollIntervalMs: int(process.env.WANGP_POLL_INTERVAL_MS, 3000),
    maxPollAttempts: int(process.env.WANGP_MAX_POLL_ATTEMPTS, 600),
    /**
     * Explicit model pins. WanGP publishes ~200 models with no quality ranking,
     * so automatic selection cannot tell a general text-to-image model from an
     * inpainting or avatar variant. Pin the models you actually want.
     */
    videoModel: str(process.env.WANGP_VIDEO_MODEL, ""),
    imageModel: str(process.env.WANGP_IMAGE_MODEL, ""),
    audioModel: str(process.env.WANGP_AUDIO_MODEL, ""),
    /**
     * Fewest denoising steps to run when nothing is accelerating the model.
     *
     * Older WanGP servers report saved UI state as a model's defaults, so a
     * model last used with a Lightning LoRA comes back asking for four steps.
     * StoryForge writes `activated_loras` on every job, which removes the
     * accelerator but not its step count — and four unaccelerated steps produce
     * a smeared frame. These only apply when no accelerator LoRA and no
     * distilled model is in play, and for images only when WanGP's recipe is
     * not trusted (MCP v1, or a server older than 1.30.0).
     */
    minImageSteps: int(process.env.WANGP_MIN_IMAGE_STEPS, 30),
    minVideoSteps: int(process.env.WANGP_MIN_VIDEO_STEPS, 30),
    /**
     * The launcher the Scheduler restarts WanGP through to free GPU memory.
     * Empty means `<repo>/wan2gp-mcp-launcher/Wan2GP-MCP-Launcher.ps1`, resolved
     * at call time so this module stays free of filesystem paths.
     */
    launcherPath: str(process.env.WANGP_LAUNCHER_PATH, ""),
    /** Must exceed the launcher's own 180 s startup wait. */
    restartTimeoutMs: int(process.env.WANGP_RESTART_TIMEOUT_MS, 240_000),
  },
  openai: {
    apiKey: str(process.env.OPENAI_API_KEY, ""),
    model: str(process.env.OPENAI_MODEL, "gpt-4o-mini"),
    /**
     * Model used when an agent sends images. Empty means none is available, and
     * the QC agent then grades prompt text only rather than pretending to look
     * at pixels it was never given.
     */
    visionModel: str(process.env.OPENAI_VISION_MODEL, ""),
    /** Point at any OpenAI-compatible server, e.g. LM Studio on :1234/v1. */
    baseUrl: str(process.env.OPENAI_BASE_URL, ""),
    temperature: Number(process.env.OPENAI_TEMPERATURE ?? "0.7"),
    /**
     * Hard caps. Reasoning models spend this budget on thinking before they
     * emit any content, so a low cap truncates the answer rather than
     * shortening it. A generous ceiling costs nothing when unused.
     */
    maxTokens: int(process.env.OPENAI_MAX_TOKENS, 12_000),
    timeoutMs: int(process.env.OPENAI_TIMEOUT_MS, 240_000),
    /**
     * "auto" negotiates JSON mode on first use. Set "text" for servers that
     * reject `json_object` (LM Studio) to skip the wasted probe call.
     */
    responseFormat: str(process.env.OPENAI_RESPONSE_FORMAT, "auto"),
    /**
     * Scene cards written per storyboard call. Fewer cards give each scene a
     * larger share of a capped reasoning budget and a shorter answer, at the
     * cost of more calls.
     */
    storyboardCardsPerCall: Math.min(8, Math.max(1, int(process.env.STORYBOARD_CARDS_PER_CALL, 4))),
    /**
     * Before a batched agent's calls, send the part they share once with a
     * one-token answer. Some local models only resume a cached prompt from a
     * checkpoint near the end of the previous one, so calls that diverge a few
     * thousand tokens early re-read all of it. The primed prefix leaves a
     * checkpoint they can resume from. Local servers only.
     */
    primePromptCache: bool(process.env.OPENAI_PRIME_PROMPT_CACHE, true),
  },
  /**
   * Control over a local LM Studio runtime.
   *
   * Planning (an LLM) and generation (a diffusion model) both want the GPU, and
   * a 16 GB card cannot hold both — LM Studio keeps its model resident long
   * after planning finishes, which starves WanGP and fails the render with an
   * out-of-memory hint. Being able to eject the planning model between phases
   * is the difference between the pipeline working and not.
   *
   * Loading and unloading go through LM Studio's `lms` CLI; status comes from
   * its REST API. Enabled whenever a local OpenAI-compatible base URL is
   * configured, and can be forced off with LLM_RUNTIME_CONTROL_ENABLED=false.
   */
  llmRuntime: {
    enabled:
      bool(process.env.LLM_RUNTIME_CONTROL_ENABLED, true) &&
      Boolean(str(process.env.OPENAI_BASE_URL, "")),
    /** `lms` is installed on PATH by LM Studio; override for unusual installs. */
    cliPath: str(process.env.LMSTUDIO_CLI_PATH, "lms"),
    /** Loading a large model off disk is slow; give it room before giving up. */
    timeoutMs: int(process.env.LMSTUDIO_CLI_TIMEOUT_MS, 600_000),
    /**
     * Evict loaded LM Studio models before live generation, including single
     * keyframe previews. Starting WanGP while an LLM holds the card produces
     * CUDA faults partway through rather than a clean refusal.
     */
    unloadBeforeBatch: bool(process.env.LLM_UNLOAD_BEFORE_BATCH, true),
  },
  /**
   * WanGP's own language-model engine as the planning model.
   *
   * WanGP runs its Deepy / prompt-enhancer models on a harness tuned for one
   * consumer GPU — experts by usage in VRAM, the rest streamed — which writes
   * several times faster than LM Studio for the same weights. It has no API of
   * its own, so `wangp-llm-server/` wraps it in an OpenAI-compatible one, and
   * StoryForgeAI starts that process when planning needs it and ends it to hand
   * the GPU back before a render.
   *
   * Enabled here, it becomes a choice in Settings → AI planning models.
   */
  wangpLlm: {
    enabled: bool(process.env.WANGP_LLM_ENABLED, false),
    url: str(process.env.WANGP_LLM_URL, "http://127.0.0.1:7868"),
    /** WanGP's app folder (holds wgp.py); the same default as the MCP launcher. */
    appDir: str(process.env.WANGP_LLM_APP_DIR, str(process.env.WAN2GP_PATH, "C:\\pinokio\\api\\wan.git\\app")),
    /** Empty finds the virtual-environment Python inside the app folder. */
    python: str(process.env.WANGP_LLM_PYTHON, ""),
    /** Empty means `<repo>/wangp-llm-server/wangp_llm_server.py`, resolved at call time. */
    serverScript: str(process.env.WANGP_LLM_SERVER_SCRIPT, ""),
    /** A local WanGP engine name, or `wangp` to follow WanGP's own setting. */
    engine: str(process.env.WANGP_LLM_ENGINE, "qwen4_35b_a3b"),
    /** Empty uses WanGP's prompt_enhancer_quantization, which belongs to its own engine choice. */
    quantization: str(process.env.WANGP_LLM_QUANTIZATION, "gguf_iq4_xs"),
    /** Thinking is off unless WANGP_LLM_THINKING_BUDGET (or the Settings choice) gives it a budget. */
    thinking: bool(process.env.WANGP_LLM_THINKING, false),
    /**
     * Thinking tokens per call before the engine is told to write its answer,
     * like LM Studio's Reasoning Budget. 0 is no thinking. Sent with every
     * request, so the Settings choice applies without restarting the engine.
     */
    thinkingBudget: Math.max(
      0,
      int(process.env.WANGP_LLM_THINKING_BUDGET, bool(process.env.WANGP_LLM_THINKING, false) ? 4096 : 0),
    ),
    /** Ceiling on any call's max_tokens. The engine sizes its KV cache from it. */
    maxTokens: int(process.env.WANGP_LLM_MAX_TOKENS, 16_384),
    /** The server exits after this long unused, so a forgotten model cannot hold the GPU. 0 never. */
    idleExitSeconds: int(process.env.WANGP_LLM_IDLE_EXIT_SECONDS, 1200),
    /** Loading reads ~20 GB from disk; a cold first load can take minutes. */
    startTimeoutMs: int(process.env.WANGP_LLM_START_TIMEOUT_MS, 600_000),
    /** Empty means `storyforge-wangp-llm.log` in the system temp folder. */
    logPath: str(process.env.WANGP_LLM_LOG, ""),
  },
  /** `server` (OPENAI_BASE_URL / OpenAI) or `wangp`; Settings can override it. */
  planningEngine: str(process.env.PLANNING_ENGINE, "server") === "wangp" ? ("wangp" as const) : ("server" as const),
  media: {
    /**
     * Render the end frame with the start frame as a reference image.
     *
     * The two keyframes are independent text-to-image jobs, so any detail the
     * prompt leaves unstated is reinvented between them — wardrobe drifts the
     * hardest. Showing the end-frame render what it has to match holds clothing,
     * styling and set dressing steady while the prompt still drives the change
     * in framing and action. Needs an image model that accepts references.
     */
    endFrameReferencesStartFrame: bool(process.env.END_FRAME_REFERENCES_START_FRAME, true),
    /**
     * Append a selected LoRA's trigger words to the prompt when they are absent.
     *
     * Many LoRAs are inert unless a trained word appears in the prompt, which
     * makes "I selected it and nothing changed" the usual first experience.
     * Only missing words are added, so a prompt that already names the trigger
     * is untouched. Turn off to manage trigger words by hand.
     */
    appendLoraTriggerWords: bool(process.env.LORA_APPEND_TRIGGER_WORDS, true),
    /**
     * Remove the background behind the subject of a reference image.
     *
     * A reference photo is supplied to fix identity, but with the background
     * intact the model treats the entire image as the reference and the signal
     * is diluted. Measurably better on with a character photo.
     */
    removeReferenceBackground: bool(process.env.WANGP_REMOVE_REFERENCE_BACKGROUND, true),
    /**
     * The legend styles `IMAGE_REFERENCE_LEGEND` may use: `qwen21`, `h3_image`,
     * `flux3`, `plain` (Krea 2, FLUX.2). Empty allows every style.
     */
    imageReferenceLegendStyles: (process.env.IMAGE_REFERENCE_LEGEND_STYLES ?? "")
      .split(",").map((style) => style.trim()).filter(Boolean),
    /**
     * The Qwen `tokenizer.json` that Krea 2, FLUX.2 Klein and Z-Image share,
     * e.g. `D:\ckpts\Qwen3-VL-4B-Instruct\tokenizer.json`, with its
     * `tokenizer_config.json` beside it. Set, the server's "prompt too long"
     * check on those models counts tokens exactly; empty, it estimates from
     * words. Prompt budgets stay in words either way (SPEC-017).
     */
    promptTokenizerPath: str(process.env.PROMPT_TOKENIZER_PATH, ""),
    /**
     * Upscaler written onto a clip whose resolution was held down by a model
     * ceiling.
     *
     * Generating at 480p is only half of the recommendation for a heavy model;
     * without the upscale it is just a small video. WanGP carries this as saved
     * UI state, so left alone it silently changes when someone clicks something
     * in another application. Set empty to leave it inherited.
     */
    videoSpatialUpsampling: str(process.env.WANGP_VIDEO_SPATIAL_UPSAMPLING, "flashvsr2"),
    /**
     * Run a face-swap pass over generated keyframes for characters that ask for
     * it. Off here disables the feature globally regardless of character setup.
     */
    faceSwapEnabled: bool(process.env.FACE_SWAP_ENABLED, true),
    /**
     * The checkpoint behind each swap engine, chosen per character in Settings.
     *
     * `qwen` must be a Qwen Image Edit variant, because its preset carries
     * Qwen-architecture LoRAs. `krea` must be a Krea Identity Edit variant
     * (`krea2_raw_edit` is the non-distilled sibling), which runs bare.
     */
    faceSwapModels: {
      qwen: str(process.env.FACE_SWAP_MODEL, "qwen_image_edit_plus2_20B"),
      krea: str(process.env.FACE_SWAP_KREA_MODEL, "krea2_turbo_edit"),
    } satisfies Record<FaceSwapMethod, string>,
  },
  sceneQueue: {
    /**
     * Extra attempts for a scene that fails with a transient GPU fault.
     *
     * "CUDA error: resource already mapped" and out-of-memory are symptoms of
     * memory pressure while WanGP swaps between the image and video models, not
     * of a bad request — the same scene usually succeeds on a second pass.
     * Losing an hour of queued work to one blip is the worse outcome.
     */
    retryAttempts: int(process.env.SCENE_QUEUE_RETRY_ATTEMPTS, 1),
    retryDelayMs: int(process.env.SCENE_QUEUE_RETRY_DELAY_MS, 20_000),
    /** Pause between scenes so WanGP can release VRAM before the next load. */
    settleDelayMs: int(process.env.SCENE_QUEUE_SETTLE_DELAY_MS, 5_000),
  },
  /**
   * The project run scheduler: one GPU run at a time, across projects.
   *
   * It only polls while a batch is running, so none of this costs anything on
   * an idle machine.
   */
  scheduler: {
    followMs: int(process.env.SCHEDULER_FOLLOW_MS, 5_000),
    settleMs: int(
      process.env.SCHEDULER_SETTLE_MS,
      int(process.env.SCENE_QUEUE_SETTLE_DELAY_MS, 5_000),
    ),
    historyLimit: int(process.env.SCHEDULER_HISTORY_LIMIT, 50),
    /** Restart a launcher-managed WanGP before a storyboard that follows a render. */
    wangpRestart: bool(process.env.SCHEDULER_WANGP_RESTART, true),
  },
} as const;

export { bool };
