"use client";

import { useEffect, useState } from "react";
import type { AcceleratorProfileSummary } from "@/lib/wangp/accelerator-profile";
import { profileName } from "@/lib/wangp/accelerator-profile";
import type { WangpModelSchema } from "@/lib/schemas/wangp";
import {
  offersReferenceCompression,
  type ReferenceCompression,
} from "@/lib/wangp/reference-compression";

type Offer = { modelType: string; profiles: AcceleratorProfileSummary[]; compression: boolean };

/**
 * WanGP's speed-ups for the project's video model: its accelerator profiles,
 * and H3 reference compression. Both are read from WanGP for the model that
 * will actually render, so nothing is offered that the server would refuse.
 */
export function VideoSpeedups({
  modelType,
  modelName,
  profileId,
  compression,
  busy,
  onSave,
}: {
  modelType: string | undefined;
  modelName: string | undefined;
  profileId: string | undefined;
  compression: ReferenceCompression | undefined;
  busy: boolean;
  onSave: (patch: {
    videoAcceleratorProfile?: string | null;
    referenceCompression?: ReferenceCompression;
  }) => void;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => {
    if (!modelType) return;
    let cancelled = false;
    void (async () => {
      const encoded = encodeURIComponent(modelType);
      const [profiles, schema] = await Promise.all([
        fetch(`/api/wangp/models/${encoded}/profiles`, { cache: "no-store" })
          .then(async (res) => (res.ok ? ((await res.json()) as { profiles: AcceleratorProfileSummary[] }).profiles : []))
          .catch(() => []),
        fetch(`/api/wangp/models/${encoded}/schema`, { cache: "no-store" })
          .then(async (res) => (res.ok ? ((await res.json()) as WangpModelSchema) : undefined))
          .catch(() => undefined),
      ]);
      if (!cancelled) {
        setOffer({ modelType, profiles, compression: schema ? offersReferenceCompression(schema) : false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [modelType]);

  if (!modelType || offer?.modelType !== modelType) return null;

  const stale = profileId !== undefined && !offer.profiles.some((profile) => profile.id === profileId);
  const level = compression ?? "off";
  const label = modelName ?? modelType;

  return (
    <div className="space-y-3 border-t border-white/10 pt-4" data-testid="video-speedups">
      <h3 className="text-sm font-semibold">Video speed-ups</h3>

      {!offer.profiles.length && !offer.compression && !profileId && level === "off" ? (
        <p className="text-xs text-slate-500">
          WanGP offers no accelerator profiles or reference compression for {label}. Both come from
          WanGP itself — reference compression needs WanGP v21.10 or later on a MiniMax H3
          reference-mode model — and appear here once it offers them.
        </p>
      ) : null}

      {offer.profiles.length || profileId ? (
        <div className="space-y-1">
          <label className="text-xs text-slate-400">
            Accelerator profile
            <select
              value={profileId ?? ""}
              disabled={busy}
              onChange={(e) => onSave({ videoAcceleratorProfile: e.target.value || null })}
              className="mt-1 block rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm text-slate-200"
            >
              <option value="">None — the project&apos;s LoRAs and steps decide</option>
              {offer.profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                  {profile.recommended ? " (WanGP's recommendation)" : ""}
                </option>
              ))}
              {stale ? <option value={profileId}>{profileName(profileId)} — not offered</option> : null}
            </select>
          </label>
          <p className="text-xs text-slate-500">
            A profile is WanGP&apos;s own recipe for {label}: its accelerator LoRAs, step count and
            sampler, applied together exactly as WanGP publishes them — some, like AnyFlow 2.0, switch
            LoRAs from one step to the next, which a LoRA strength cannot express. Your style and
            character LoRAs still apply; accelerator LoRAs among the video LoRAs below (Lightning,
            Lightx2v, Turbo and the like) are left out while a profile is chosen, and the video step
            count above is not used. Compare a scene before committing a batch to a new profile.
          </p>
          {stale ? (
            <p className="text-xs text-amber-300/90">
              WanGP no longer offers this profile for {label}, so clips will be refused until you
              choose another or None.
            </p>
          ) : null}
        </div>
      ) : null}

      {offer.compression || level !== "off" ? (
        <div className="space-y-1">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={level === "on"}
              disabled={busy || (!offer.compression && level === "off")}
              onChange={(e) => onSave({ referenceCompression: e.target.checked ? "on" : "off" })}
              className="mt-0.5 h-4 w-4 rounded border-white/20 bg-canvas accent-accent"
            />
            <span>
              <span className="block text-sm font-semibold">Compress reference pictures</span>
              <span className="mt-1 block text-xs text-slate-500">
                Leaves the flat and unchanging parts of the character photographs and frames sent to
                MiniMax H3 out of its input, for up to about twice as fast clips — the more pictures a
                scene sends, the bigger the saving. Photographs reach H3 with their backgrounds
                removed, which is exactly what it drops. WanGP downloads a small LoRA the first time
                and cannot combine this with step skipping, so StoryForge turns step skipping off for
                these clips. Fine detail in busy photographs can soften: compare a scene first.
              </span>
            </span>
          </label>
          {!offer.compression && level !== "off" ? (
            <p className="text-xs text-amber-300/90">
              {label} does not offer reference compression in this WanGP, so clips render without it.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
