import type { AspectRatio, KeyframeResolutionPreset, ResolutionPreset } from "@/lib/types";
import type { ModelFamily } from "@/lib/wangp/family";
import { isFiboFamily, isMinimaxFamily } from "@/lib/wangp/family";
import type { NativeAspect } from "@/lib/wangp/image-capabilities";

/**
 * The frame size a job should render at.
 *
 * Both inputs were previously inert: every manifest wrote `DEFAULT_RESOLUTION`
 * regardless of the project, so a 9:16 short rendered landscape and the
 * draft/standard/high preset changed nothing at all. The Help page described
 * behaviour the build did not have.
 *
 * Sizes are a fixed table rather than arithmetic. Diffusion resolutions are
 * conventional, need to be multiples of 16, and a computed 1920x1080 is wrong
 * where the convention — and WanGP's own default — is 1920x1088.
 */
const SIZES: Record<Exclude<AspectRatio, "custom">, Record<ResolutionPreset, string>> = {
  "16:9": { draft: "848x480", standard: "1280x720", high: "1920x1088" },
  "9:16": { draft: "480x848", standard: "720x1280", high: "1088x1920" },
  "1:1": { draft: "512x512", standard: "768x768", high: "1024x1024" },
};

/**
 * How much the preset scales the configured step floor. `native` only reaches
 * it without a trusted recipe (MCP v1, a server before 1.30.0), where Native
 * renders at the High size and so takes High's scale.
 */
const STEP_SCALE: Record<KeyframeResolutionPreset, number> = {
  draft: 0.6, standard: 1, high: 1.5, native: 1.5,
};

/**
 * The table size for an aspect and preset. Native is the model's own size
 * when one is known for this aspect (SPEC-014 M5), and High otherwise (Q3).
 */
function tableSize(
  aspectRatio: Exclude<AspectRatio, "custom">,
  preset: KeyframeResolutionPreset,
  native: Partial<Record<NativeAspect, string>> | undefined,
): string {
  if (preset === "native") return native?.[aspectRatio] ?? SIZES[aspectRatio].high;
  return SIZES[aspectRatio][preset];
}

function parse(size: string): { width: number; height: number } | undefined {
  const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(size.trim());
  if (!match) return undefined;
  return { width: Number(match[1]), height: Number(match[2]) };
}

const orientation = (size: { width: number; height: number }) =>
  size.width === size.height ? "square" : size.width > size.height ? "landscape" : "portrait";

/**
 * The pixel grid a family renders on, where it is coarser than the table's 16.
 *
 * WanGP floors every requested dimension onto the model's `vae_block_size`, so
 * H3 asked for 1280x720 renders 1280x704. Snapping here makes the size shown on
 * the settings screen and logged for the job the size the clip actually has.
 */
function blockSizeFor(family: ModelFamily | undefined): number | undefined {
  return family && isMinimaxFamily(family) ? 32 : undefined;
}

function alignToBlock(size: string, block: number): string {
  const parsed = parse(size);
  if (!parsed) return size;
  const floor = (value: number) => Math.max(block, Math.floor(value / block) * block);
  return `${floor(parsed.width)}x${floor(parsed.height)}`;
}

/** How far apart two shapes are, the same for a size and its portrait twin. */
const shapeGap = (size: { width: number; height: number }, ratio: number) =>
  Math.abs(Math.log(size.width / size.height / ratio));

/** Sizes sold as one shape differ a little: 2720x1536 and 5472x3072 are both 16:9. */
const SAME_SHAPE = 0.03;

const RATIOS: Partial<Record<AspectRatio, number>> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 };

/**
 * Pick the frame size for a job.
 *
 * `allowed` is the model's declared list when it publishes one. Sending a size
 * a model does not offer is a job that fails minutes later, so the target is
 * snapped to an offered size of the same orientation — never to a landscape
 * size for a portrait project, which would be a worse answer than failing. The
 * shape is matched before the pixel count: MiniMax H3 Image offers nothing as
 * small as High, and going by pixels alone gave 16:9 projects its 3:2 size.
 */
export function resolveResolution(args: {
  aspectRatio: AspectRatio;
  preset: KeyframeResolutionPreset;
  /** Used verbatim for the `custom` aspect ratio, which we cannot infer. */
  fallback: string;
  allowed?: readonly string[];
  family?: ModelFamily;
  /** The rendering model's native sizes (`profile.native.sizes`), read only at `native`. */
  native?: Partial<Record<NativeAspect, string>>;
}): string {
  let target =
    args.aspectRatio === "custom"
      ? args.fallback
      : tableSize(args.aspectRatio, args.preset, args.native);
  if (args.family && isFiboFamily(args.family)) {
    const sizes = { "16:9": "1424x800", "9:16": "800x1424", "1:1": "1024x1024" };
    if (args.aspectRatio !== "custom") target = sizes[args.aspectRatio];
    else {
      const size = parse(args.fallback);
      if (size && size.width > 0 && size.height > 0) {
        const scale = Math.sqrt(1024 * 1024 / (size.width * size.height));
        target = `${Math.max(16, Math.round(size.width * scale / 16) * 16)}x${Math.max(16, Math.round(size.height * scale / 16) * 16)}`;
      }
    }
  }
  const block = blockSizeFor(args.family);
  if (block) target = alignToBlock(target, block);

  if (!args.allowed?.length) return target;
  if (args.allowed.includes(target)) return target;

  const wanted = parse(target);
  if (!wanted) return args.allowed[0]!;

  const candidates = args.allowed
    .map((size) => ({ size, parsed: parse(size) }))
    .filter((entry): entry is { size: string; parsed: { width: number; height: number } } =>
      entry.parsed !== undefined,
    );
  if (!candidates.length) return target;

  const sameShape = candidates.filter(
    (entry) => orientation(entry.parsed) === orientation(wanted),
  );
  const oriented = sameShape.length ? sameShape : candidates;
  const ratio = RATIOS[args.aspectRatio] ?? wanted.width / wanted.height;
  const closest = Math.min(...oriented.map((entry) => shapeGap(entry.parsed, ratio)));
  const pool = oriented.filter((entry) => shapeGap(entry.parsed, ratio) <= closest + SAME_SHAPE);

  const pixels = wanted.width * wanted.height;
  return pool.reduce((best, entry) =>
    Math.abs(entry.parsed.width * entry.parsed.height - pixels) <
    Math.abs(best.parsed.width * best.parsed.height - pixels)
      ? entry
      : best,
  ).size;
}

/**
 * The step floor for a preset.
 *
 * Scales the configured floor rather than replacing it, so `WANGP_MIN_*_STEPS`
 * stays meaningful as the standard-quality baseline. Only the floor moves — a
 * step count named by an accelerator LoRA is a hard requirement of that LoRA
 * and is not something a quality preset gets to overrule.
 *
 * Every video job uses it. An image job reaches it only without a trusted
 * recipe (MCP v1, or a server older than 1.30.0): with one, the recipe is the
 * count at every preset and quality changes the frame size alone (SPEC-014 D2).
 */
export function stepFloorFor(preset: KeyframeResolutionPreset, floor: number): number {
  return Math.max(1, Math.round(floor * STEP_SCALE[preset]));
}

/** Ascending cost order, so a ceiling can be compared against a request. */
const PRESET_ORDER: readonly ResolutionPreset[] = ["draft", "standard", "high"];

/**
 * Hold a preset at or below a model's practical ceiling.
 *
 * Only ever lowers. A project that deliberately chose `draft` is not raised to
 * a model's ceiling — the same rule the per-scene end-frame override follows,
 * where an override can disable but never force on.
 */
export function clampPreset(
  preset: ResolutionPreset,
  ceiling: ResolutionPreset | undefined,
): ResolutionPreset {
  if (!ceiling) return preset;
  return PRESET_ORDER.indexOf(preset) > PRESET_ORDER.indexOf(ceiling) ? ceiling : preset;
}

/**
 * The highest video preset a family renders in practical time.
 *
 * Empty: a family absent from here is unconstrained. MiniMax H3 used to be held
 * at draft, but WanGP declares a 2048x2048 one-pass budget for every H3 variant,
 * so 720p and 1080p are both sizes it accepts — slower, but the user's call.
 */
const VIDEO_CEILINGS: Partial<Record<ModelFamily, ResolutionPreset>> = {};

export function videoResolutionCeiling(family: ModelFamily): ResolutionPreset | undefined {
  return VIDEO_CEILINGS[family];
}
