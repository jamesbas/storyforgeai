import { isAccelerator } from "@/lib/wangp/steps";

/**
 * WanGP accelerator profiles.
 *
 * A profile is WanGP's own recipe for running a model fast: the accelerator
 * LoRAs, their multipliers, the step count and the sampler settings that go
 * with them. It only works whole. AnyFlow 2.0, for one, loads five LoRAs whose
 * multipliers switch per step (`1,0,0,0`), at exactly four Euler steps and
 * shift 12 — WanGP refuses the job if any part is missing, and a per-LoRA
 * strength cannot express the schedule at all. So a selected profile is
 * applied as WanGP publishes it, not rebuilt from StoryForge's LoRA stack.
 */

export type AcceleratorProfileSummary = {
  /** WanGP's setting id, e.g. `accelerator_profile:minimax_h3_fl2va/pi-H3 FL2VA 4 Steps.json`. */
  id: string;
  name: string;
  /** WanGP's own pick for the model, when it has one. */
  recommended: boolean;
};

export type AppliedProfile = {
  id: string;
  name: string;
  /** The profile's LoRAs, each with its multiplier token as WanGP wrote it. */
  loras: { name: string; multiplier: string }[];
  steps?: number;
  /** The remaining settings the profile fixes: sampler, shift, guidance, sigmas, custom settings. */
  settings: Record<string, unknown>;
};

/**
 * Settings a profile may not touch.
 *
 * StoryForge composes these per job; LoRAs and steps are carried separately so
 * they can be merged with the project's own stack rather than overwritten.
 */
const OWNED_KEYS = new Set([
  "activated_loras", "loras_multipliers", "num_inference_steps", "profile_priority",
  "prompt", "negative_prompt", "resolution", "video_length", "seed", "force_fps",
  "image_refs", "image_start", "image_end", "image_guide", "image_mask", "video_source", "video_guide",
  "audio_guide", "audio_guide2", "audio_guide3", "image_prompt_type", "video_prompt_type",
  "audio_prompt_type", "model_type", "type", "settings_version", "image_mode", "batch_size",
  "repeat_generation", "multi_prompts_gen_type", "sliding_window_size", "spatial_upsampling",
  "prompt_enhancer", "remove_background_images_ref",
]);

/** `accelerator_profile:folder/AnyFlow 2.0 Ref2VA 4 Steps.json` → `AnyFlow 2.0 Ref2VA 4 Steps`. */
export function profileName(id: string): string {
  const path = id.replace(/^[a-z_]+:/i, "");
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.json$/i, "");
}

/** Read the profile list from a `wangp_model(action="profiles")` reply. */
export function parseProfileSummaries(raw: unknown): AcceleratorProfileSummary[] {
  const profiles = (raw as { profiles?: unknown } | undefined)?.profiles;
  if (!Array.isArray(profiles)) return [];
  return profiles.flatMap((entry) => {
    const record = entry as Record<string, unknown> | null;
    if (!record || typeof record.id !== "string") return [];
    return [{ id: record.id, name: profileName(record.id), recommended: record.recommended === true }];
  });
}

export function parseAcceleratorProfile(id: string, content: Record<string, unknown>): AppliedProfile {
  const names = Array.isArray(content.activated_loras)
    ? content.activated_loras.filter((name): name is string => typeof name === "string" && name.trim() !== "")
    : [];
  // "|" marks where accelerator multipliers end in WanGP's UI; it is not a value.
  const tokens = typeof content.loras_multipliers === "string"
    ? content.loras_multipliers.replace(/\|/g, " ").trim().split(/\s+/).filter(Boolean)
    : [];
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(content)) {
    if (!OWNED_KEYS.has(key)) settings[key] = value;
  }
  const steps = content.num_inference_steps;
  return {
    id,
    name: profileName(id),
    loras: names.map((name, index) => ({ name, multiplier: tokens[index] ?? "1" })),
    ...(typeof steps === "number" && Number.isInteger(steps) && steps > 0 ? { steps } : {}),
    settings,
  };
}

const fileName = (name: string) => (name.split(/[\\/]/).pop() ?? name).toLocaleLowerCase();

/** The Guidance (CFG) a profile runs at, when it sets one. */
export function profileGuidance(profile: Pick<AppliedProfile, "settings">): number | undefined {
  const value = profile.settings.guidance_scale;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Write a profile's settings and step count over a job's settings, in place.
 *
 * Its custom settings merge into the model's; everything else it sets replaces
 * what was there. LoRAs are not written here: they go ahead of the project's
 * own stack, which only the manifest builder knows.
 */
export function applyProfileSettings(settings: Record<string, unknown>, profile: AppliedProfile): void {
  for (const [key, value] of Object.entries(profile.settings)) {
    if (key === "custom_settings") {
      const current = settings.custom_settings;
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      settings.custom_settings = {
        ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
        ...value,
      };
    } else {
      settings[key] = value;
    }
  }
  if (profile.steps !== undefined) settings.num_inference_steps = profile.steps;
}

/**
 * Split the project's LoRAs into those that ride along with a profile and those
 * it replaces.
 *
 * A second accelerator stacked on the profile's would over-cook every step, so
 * accelerator LoRAs give way — the same rule WanGP applies when a profile is
 * chosen in its UI. Style and character LoRAs are kept.
 */
export function splitForProfile<T extends { name: string }>(
  loras: readonly T[],
  profile: AppliedProfile,
): { kept: T[]; replaced: T[] } {
  const supplied = new Set(profile.loras.map((lora) => fileName(lora.name)));
  const kept: T[] = [];
  const replaced: T[] = [];
  for (const lora of loras) {
    (isAccelerator(lora.name) || supplied.has(fileName(lora.name)) ? replaced : kept).push(lora);
  }
  return { kept, replaced };
}
