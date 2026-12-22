"use client";

import { useEffect, useState } from "react";
import type { AcceleratorProfileSummary } from "@/lib/wangp/accelerator-profile";
import { profileName } from "@/lib/wangp/accelerator-profile";
import { imageProfileAdvice, imageProfileNote, pickableImageProfiles } from "@/lib/wangp/image-profile-notes";

/** What WanGP lists for a model; `listed` is false when the list could not be read. */
type Offer = { modelType: string; profiles: AcceleratorProfileSummary[]; listed: boolean };

function optionLabel(profile: AcceleratorProfileSummary): string {
  const { note, wangpSuggestion } = imageProfileAdvice(profile);
  if (note) return `${profile.name} — ${note.advice}, about ${note.nativeSpeedup}× faster at Native`;
  return wangpSuggestion ? `${profile.name} (WanGP's suggestion)` : profile.name;
}

/**
 * WanGP's accelerator profiles for the model that renders keyframes (SPEC-016).
 *
 * A choice is stored for that model alone, as image steps and CFG are, and
 * the section is hidden when WanGP lists no profiles for it.
 */
export function ImageSpeedups({
  modelType,
  modelName,
  profileId,
  atNative,
  standardQwen21,
  busy,
  onSave,
}: {
  modelType: string | undefined;
  modelName: string | undefined;
  /** The profile stored for this model. */
  profileId: string | undefined;
  /** Keyframes render at a Native size. */
  atNative: boolean;
  /** The model is standard Qwen Image 2.1, which has a distilled Turbo sibling. */
  standardQwen21: boolean;
  busy: boolean;
  onSave: (patch: { imageAcceleratorProfileFor: { modelType: string; profileId: string | null } }) => void;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => {
    if (!modelType) return;
    let cancelled = false;
    void (async () => {
      const next = await fetch(`/api/wangp/models/${encodeURIComponent(modelType)}/profiles`, { cache: "no-store" })
        .then(async (res) =>
          res.ok
            ? { profiles: ((await res.json()) as { profiles: AcceleratorProfileSummary[] }).profiles, listed: true }
            : { profiles: [], listed: false },
        )
        .catch(() => ({ profiles: [], listed: false }));
      if (!cancelled) setOffer({ modelType, ...next });
    })();
    return () => {
      cancelled = true;
    };
  }, [modelType]);

  if (!modelType || offer?.modelType !== modelType) return null;
  const profiles = pickableImageProfiles(offer.profiles, profileId);
  if (!profiles.length && !profileId) return null;

  const label = modelName ?? modelType;
  const offered = profileId === undefined || offer.profiles.some((profile) => profile.id === profileId);
  const chosen = profileId ? offer.profiles.find((profile) => profile.id === profileId) : undefined;
  const meshProfile = profileId && !atNative && imageProfileNote(profileId)?.avoidBelowNative
    ? (chosen?.name ?? profileName(profileId))
    : undefined;
  const save = (next: string | null) => onSave({ imageAcceleratorProfileFor: { modelType, profileId: next } });

  return (
    <div className="space-y-2 border-t border-white/10 pt-4" data-testid="image-speedups">
      <h3 className="text-sm font-semibold">Image speed-ups</h3>
      <label className="text-xs text-slate-400">
        Accelerator profile · {label}
        <select
          value={profileId ?? ""}
          disabled={busy}
          onChange={(e) => save(e.target.value || null)}
          className="mt-1 block max-w-full rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm text-slate-200"
        >
          <option value="">None — the steps and CFG above decide</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {optionLabel(profile)}
            </option>
          ))}
          {profileId && !offered ? (
            <option value={profileId}>
              {profileName(profileId)}
              {offer.listed ? " — not offered" : ""}
            </option>
          ) : null}
        </select>
      </label>
      <p className="text-xs text-slate-500">
        A profile is WanGP&apos;s own recipe for running {label} fast: accelerator LoRAs, a step
        count, a CFG and a sampler, applied together. While one is chosen it sets the image steps
        and CFG under Denoising steps; your own values for {label} are kept for when you go back to
        None. Most profiles run at CFG 1, where a negative prompt has no effect, so a keyframe&apos;s
        exclusions are written into its prompt instead. Your style and character LoRAs still apply;
        accelerator LoRAs among the image LoRAs give way to the profile&apos;s own, which WanGP
        downloads the first time a keyframe uses them. The notes come from StoryForge&apos;s
        side-by-side keyframe tests; compare a scene before committing a batch to a profile.
      </p>
      {standardQwen21 ? (
        <p className="text-xs text-slate-500">
          Qwen Image 2.1 Turbo, a separate distilled model, renders about as fast as the best
          profile here at similar quality. A profile is for staying on this model and its LoRAs.
        </p>
      ) : null}
      {meshProfile ? (
        <p className="text-xs text-amber-300/90">
          {meshProfile} left a visible mesh texture over keyframes below
          Native in StoryForge&apos;s tests. Keep keyframe quality at Native while it is chosen.
        </p>
      ) : null}
      {profileId && !offered && offer.listed ? (
        <p className="text-xs text-amber-300/90">
          WanGP no longer offers this profile for {label}, so keyframes will be refused until you
          choose another or None.
        </p>
      ) : null}
    </div>
  );
}
