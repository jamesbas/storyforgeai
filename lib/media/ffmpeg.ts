import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { config } from "@/lib/config";
import { buildAudioMixArgs, LOUDNORM_FILTER, type ResolvedCue } from "@/lib/media/audio-mix";
import { effectiveTrim, parseFreezeDetect, type FreezeInterval } from "@/lib/media/clip-trim";

/**
 * ffmpeg command builders (pure), plus a runner interface with a mock and a
 * native subprocess implementation.
 *
 * The native runner concatenates through a filter graph rather than the concat
 * demuxer, because WanGP clips across scenes routinely differ in resolution,
 * frame rate, and pixel format — a stream-copy concat would either fail or
 * produce a broken file. The filter graph also applies each clip's planned trim
 * in the same pass (spec Section 17).
 */

export type FfmpegClip = {
  path: string;
  /** Planned length before any head/tail trim; capped by the probed file. */
  durationSeconds?: number;
  /** Whether the source carries an audio stream (LTX-2 clips do). */
  hasAudio?: boolean;
  /** Seconds cut from the head of the clip. */
  trimStartSeconds?: number;
  /** Seconds cut from the tail of the (planned, probed) clip. */
  trimEndSeconds?: number;
};
export type ClipInput = string | FfmpegClip;

/** The exact window of a source the concat graph keeps. */
export type FfmpegSegment = {
  path: string;
  /** Offset into the source where the kept window starts. */
  startSeconds?: number;
  /** Length of the kept window. */
  durationSeconds?: number;
  hasAudio?: boolean;
};

export type ConcatOptions = {
  /** Loudness-normalize the cut's audio (EBU R128). */
  loudnorm?: boolean;
};

export type MixOptions = ConcatOptions;

export function normalizeClips(clips: ClipInput[]): FfmpegClip[] {
  return clips.map((clip) => (typeof clip === "string" ? { path: clip } : clip));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * The window of a clip to keep, from its plan and its probed length.
 *
 * The kept material ends at the planned length or the end of the file,
 * whichever comes first — never later, or the last frame would freeze — and the
 * tail trim is taken from there. At least `MIN_KEPT_CLIP_SECONDS` survives.
 */
export function clipSegment(clip: FfmpegClip, actualSeconds?: number | null): FfmpegSegment {
  const planned = clip.durationSeconds;
  const actual = actualSeconds == null ? undefined : Math.floor(actualSeconds * 100) / 100;
  const end =
    planned !== undefined && actual !== undefined ? Math.min(planned, actual) : (planned ?? actual);
  const head = clip.trimStartSeconds ?? 0;
  const tail = clip.trimEndSeconds ?? 0;
  const base = { path: clip.path, ...(clip.hasAudio === undefined ? {} : { hasAudio: clip.hasAudio }) };

  if (end === undefined) return head > 0 ? { ...base, startSeconds: round3(head) } : base;

  const applied = effectiveTrim(end, { startSeconds: head, endSeconds: tail });
  const durationSeconds = round3(end - applied.startSeconds - applied.endSeconds);
  return {
    ...base,
    ...(applied.startSeconds > 0 ? { startSeconds: applied.startSeconds } : {}),
    durationSeconds,
  };
}

/** Build the content of an ffmpeg concat demuxer list file. */
export function buildConcatListFile(clips: ClipInput[]): string {
  return (
    normalizeClips(clips)
      .map((c) => `file '${c.path.replace(/'/g, "'\\''")}'`)
      .join("\n") + "\n"
  );
}

/** ffmpeg args for a copy-concat: `ffmpeg -f concat -safe 0 -i list -c copy out`. */
export function buildConcatArgs(listPath: string, output: string): string[] {
  return ["-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", output];
}

/** ffmpeg args to trim a clip to a fixed duration. */
export function buildTrimArgs(input: string, output: string, durationSeconds: number): string[] {
  return ["-i", input, "-t", String(durationSeconds), "-c", "copy", output];
}

export function parseResolution(resolution: string): [number, number] {
  const match = /^(\d+)x(\d+)$/.exec(resolution.trim());
  if (!match) return [1280, 720];
  return [Number(match[1]), Number(match[2])];
}

export type FilterConcatOptions = {
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  audioSampleRate: number;
  audioChannelLayout: string;
  audioCodec: string;
  audioBitrate: string;
  loudnorm?: boolean;
};

/**
 * Build a filter-graph concat that normalizes every clip to a common
 * resolution/fps and keeps only its planned window — `startSeconds` in, for
 * `durationSeconds`.
 *
 * Audio: WanGP's LTX-2 models emit a real audio track alongside the video, so
 * the graph carries audio through whenever any clip has it. Clips without audio
 * get an `anullsrc` silence input of matching length, because the concat filter
 * requires every segment to expose the same set of streams. When no clip has
 * audio the output stays video-only.
 */
export function buildFilterConcatArgs(
  clips: FfmpegSegment[],
  output: string,
  options: FilterConcatOptions,
): string[] {
  if (!clips.length) throw new Error("No clips to assemble");
  const { width, height, fps, crf, preset } = options;
  const { audioSampleRate, audioChannelLayout, audioCodec, audioBitrate } = options;

  const includeAudio = clips.some((clip) => clip.hasAudio);

  const inputs: string[] = [];
  for (const clip of clips) inputs.push("-i", clip.path);

  // Silence inputs are appended after all real inputs so clip indices stay stable.
  const silenceInputIndex = new Map<number, number>();
  if (includeAudio) {
    let nextIndex = clips.length;
    clips.forEach((clip, index) => {
      if (clip.hasAudio) return;
      if (clip.durationSeconds === undefined) {
        throw new Error(
          `Clip ${clip.path} has no audio and no known duration, so silence cannot be generated.`,
        );
      }
      inputs.push(
        "-f",
        "lavfi",
        "-t",
        String(clip.durationSeconds),
        "-i",
        `anullsrc=channel_layout=${audioChannelLayout}:sample_rate=${audioSampleRate}`,
      );
      silenceInputIndex.set(index, nextIndex);
      nextIndex += 1;
    });
  }

  const audioFormat = `aformat=sample_fmts=fltp:sample_rates=${audioSampleRate}:channel_layouts=${audioChannelLayout}`;

  /** `trim`/`atrim` arguments for a window, or "" when the whole source is kept. */
  const window = (start: number, duration: number | undefined): string => {
    if (duration !== undefined) return `${round3(start)}:${round3(start + duration)}`;
    return start > 0 ? `start=${round3(start)}` : "";
  };

  const chains = clips.flatMap((clip, index) => {
    const start = clip.startSeconds ?? 0;
    const videoWindow = window(start, clip.durationSeconds);
    const videoTrim = videoWindow ? `trim=${videoWindow},` : "";
    const video =
      `[${index}:v]${videoTrim}setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:-1:-1:color=black,setsar=1,fps=${fps}[v${index}]`;
    if (!includeAudio) return [video];

    const audioInput = clip.hasAudio ? `${index}:a` : `${silenceInputIndex.get(index)}:a`;
    // Generated silence already starts where the window does.
    const audioWindow = window(clip.hasAudio ? start : 0, clip.durationSeconds);
    // apad before atrim guarantees the audio is exactly as long as the video,
    // even when the source audio runs short of its planned duration.
    const audioTrim = clip.durationSeconds !== undefined
      ? `apad,atrim=${audioWindow},`
      : audioWindow
        ? `atrim=${audioWindow},`
        : "";
    const audio = `[${audioInput}]${audioTrim}asetpts=PTS-STARTPTS,${audioFormat}[a${index}]`;
    return [video, audio];
  });

  const concatInputs = clips
    .map((_, index) => (includeAudio ? `[v${index}][a${index}]` : `[v${index}]`))
    .join("");
  const normalize = includeAudio && options.loudnorm;
  const concatOutputs = includeAudio ? (normalize ? "[outv][cata]" : "[outv][outa]") : "[outv]";
  const filter =
    `${chains.join(";")};${concatInputs}` +
    `concat=n=${clips.length}:v=1:a=${includeAudio ? 1 : 0}${concatOutputs}` +
    (normalize ? `;[cata]${LOUDNORM_FILTER}[outa]` : "");

  return [
    "-y",
    ...inputs,
    "-filter_complex",
    filter,
    "-map",
    "[outv]",
    ...(includeAudio ? ["-map", "[outa]"] : []),
    "-c:v",
    "libx264",
    "-preset",
    preset,
    "-crf",
    String(crf),
    "-pix_fmt",
    "yuv420p",
    ...(includeAudio
      ? ["-c:a", audioCodec, "-b:a", audioBitrate, "-ar", String(audioSampleRate)]
      : []),
    "-movflags",
    "+faststart",
    output,
  ];
}

export interface FfmpegRunner {
  readonly mode: "mock" | "native";
  concat(clips: ClipInput[], output: string, options?: ConcatOptions): Promise<string>;
  /** Lay generated music/SFX cues over an assembled cut. */
  mixAudio(
    videoPath: string,
    cues: ResolvedCue[],
    output: string,
    options?: MixOptions,
  ): Promise<string>;
}

/** Mock runner: records the intended command and returns the output path. */
export class MockFfmpegRunner implements FfmpegRunner {
  readonly mode = "mock" as const;
  lastArgs: string[] = [];

  async concat(clips: ClipInput[], output: string): Promise<string> {
    this.lastArgs = buildConcatArgs("clips.txt", output);
    void buildConcatListFile(clips);
    return output;
  }

  async mixAudio(_videoPath: string, _cues: ResolvedCue[], output: string): Promise<string> {
    return output;
  }
}

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

/** Run a binary to completion, capturing stderr for diagnostics. */
export function runProcess(
  bin: string,
  args: string[],
  timeoutMs: number,
  options: { stderrLimit?: number } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // ffmpeg is chatty; by default keep only the tail for error reporting.
  const stderrLimit = options.stderrLimit ?? 8000;
  return new Promise((resolve, reject) => {
    // `shell: false` (the default) passes args to the OS directly, so clip
    // paths can never be interpreted as shell metacharacters.
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new FfmpegError(`${bin} timed out after ${timeoutMs}ms`, null, stderr));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-stderrLimit);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new FfmpegError(`${bin} could not be started: ${err.message}`, null, stderr));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Native runner backed by the ffmpeg binary on PATH (or FFMPEG_PATH). */
export class NativeFfmpegRunner implements FfmpegRunner {
  readonly mode = "native" as const;

  constructor(
    private readonly bin = config.ffmpeg.path,
    private readonly timeoutMs = config.ffmpeg.timeoutMs,
  ) {}

  async concat(clips: ClipInput[], output: string, options: ConcatOptions = {}): Promise<string> {
    const normalized = normalizeClips(clips);
    if (!normalized.length) throw new Error("No clips to assemble");

    for (const clip of normalized) {
      await fs.access(clip.path).catch(() => {
        throw new Error(`Clip is missing on disk: ${clip.path}`);
      });
    }

    // Probe each clip so the graph knows which sources carry audio, and so a
    // planned duration never exceeds what the source actually contains
    // (over-trimming would freeze the last frame). Head/tail trims are taken
    // from that real window.
    const probed = await Promise.all(
      normalized.map(async (clip) => {
        const probe = await probeMedia(clip.path);
        return clipSegment(
          { ...clip, hasAudio: clip.hasAudio ?? probe?.hasAudio },
          probe?.durationSeconds,
        );
      }),
    );

    await fs.mkdir(path.dirname(output), { recursive: true });

    const [width, height] = parseResolution(config.defaults.resolution);
    const args = buildFilterConcatArgs(probed, output, {
      width,
      height,
      fps: config.defaults.fps,
      crf: config.ffmpeg.crf,
      preset: config.ffmpeg.preset,
      audioSampleRate: config.ffmpeg.audioSampleRate,
      audioChannelLayout: config.ffmpeg.audioChannelLayout,
      audioCodec: config.ffmpeg.audioCodec,
      audioBitrate: config.ffmpeg.audioBitrate,
      loudnorm: options.loudnorm,
    });

    const result = await runProcess(this.bin, args, this.timeoutMs);
    if (result.code !== 0) {
      throw new FfmpegError(
        `ffmpeg concat failed with exit code ${result.code}`,
        result.code,
        result.stderr,
      );
    }
    return output;
  }

  /**
   * Lay generated cues over an assembled cut.
   *
   * The video stream is copied, so re-mixing music is cheap. When the cut has
   * no audio at all (every clip silent), a silent bed is synthesized so cues
   * still have somewhere to land.
   */
  async mixAudio(
    videoPath: string,
    cues: ResolvedCue[],
    output: string,
    options: MixOptions = {},
  ): Promise<string> {
    if (!cues.length) throw new Error("No audio cues to mix");

    for (const cue of cues) {
      await fs.access(cue.path).catch(() => {
        throw new Error(`Cue audio is missing on disk: ${cue.path}`);
      });
    }

    const probe = await probeMedia(videoPath);
    const timelineSeconds =
      probe?.durationSeconds ?? Math.max(...cues.map((c) => c.endSeconds), 1);

    await fs.mkdir(path.dirname(output), { recursive: true });

    const args = buildAudioMixArgs(
      videoPath,
      cues,
      output,
      { hasNativeAudio: probe?.hasAudio ?? false, timelineSeconds },
      {
        sampleRate: config.ffmpeg.audioSampleRate,
        channelLayout: config.ffmpeg.audioChannelLayout,
        codec: config.ffmpeg.audioCodec,
        bitrate: config.ffmpeg.audioBitrate,
        loudnorm: options.loudnorm,
      },
    );

    const result = await runProcess(this.bin, args, this.timeoutMs);
    if (result.code !== 0) {
      throw new FfmpegError(
        `ffmpeg audio mix failed with exit code ${result.code}`,
        result.code,
        result.stderr,
      );
    }
    return output;
  }

  /**
   * Trim a rendered file to a fixed runtime. Used for platform derivatives and
   * any post-assembly correction; the main concat already applies scene trims.
   * Copies both streams, so audio survives.
   */
  async trim(input: string, output: string, durationSeconds: number): Promise<string> {
    await fs.mkdir(path.dirname(output), { recursive: true });
    const result = await runProcess(
      this.bin,
      [
        "-y",
        "-i",
        input,
        "-t",
        String(durationSeconds),
        "-map",
        "0",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        output,
      ],
      this.timeoutMs,
    );
    if (result.code !== 0) {
      throw new FfmpegError(
        `ffmpeg trim failed with exit code ${result.code}`,
        result.code,
        result.stderr,
      );
    }
    return output;
  }
}

export type MediaProbe = {
  durationSeconds: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
};

/** Inspect a media file's duration and stream layout via ffprobe. */
export async function probeMedia(filePath: string): Promise<MediaProbe | null> {
  try {
    const result = await runProcess(
      config.ffmpeg.probePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      60_000,
    );
    if (result.code !== 0) return null;

    const parsed = JSON.parse(result.stdout) as {
      format?: { duration?: string };
      streams?: { codec_type?: string }[];
    };
    const duration = Number(parsed.format?.duration);
    const streams = parsed.streams ?? [];
    return {
      durationSeconds: Number.isFinite(duration) ? duration : null,
      hasAudio: streams.some((s) => s.codec_type === "audio"),
      hasVideo: streams.some((s) => s.codec_type === "video"),
    };
  } catch {
    return null;
  }
}

/** Read a media file's duration in seconds via ffprobe. Null when unavailable. */
export async function probeDurationSeconds(filePath: string): Promise<number | null> {
  return (await probeMedia(filePath))?.durationSeconds ?? null;
}

/** How still a stretch of video must be to count as frozen. */
export const FREEZE_SENSITIVITIES = ["strict", "normal", "loose"] as const;
export type FreezeSensitivity = (typeof FREEZE_SENSITIVITIES)[number];

/**
 * Noise floor per sensitivity, calibrated on real WanGP clips: none of them
 * ever reads as frozen at -50 dB, -40 dB isolates the held beats at their head
 * and tail, and -35 dB starts to flag slow movement mid-clip as well.
 */
const FREEZE_NOISE_DB: Record<FreezeSensitivity, number> = {
  strict: -45,
  normal: -40,
  loose: -35,
};

/** Shortest still stretch worth reporting — about three frames at 16 fps. */
const FREEZE_MIN_SECONDS = 0.2;

export function buildFreezeDetectArgs(filePath: string, sensitivity: FreezeSensitivity): string[] {
  return [
    "-hide_banner",
    "-nostdin",
    // Progress lines would crowd the freeze reports out of the captured tail.
    "-nostats",
    "-i",
    filePath,
    "-map",
    "0:v:0",
    // Downscaling first is faster and smooths away per-pixel noise that would
    // otherwise read as motion.
    "-vf",
    `scale=320:-2,freezedetect=n=${FREEZE_NOISE_DB[sensitivity]}dB:d=${FREEZE_MIN_SECONDS}`,
    "-an",
    "-threads",
    "2",
    "-f",
    "null",
    "-",
  ];
}

/** Find frozen stretches in a clip with ffmpeg's `freezedetect`. */
export async function detectFreezes(
  filePath: string,
  sensitivity: FreezeSensitivity = "normal",
): Promise<{ durationSeconds: number | null; freezes: FreezeInterval[] }> {
  const durationSeconds = await probeDurationSeconds(filePath);
  const result = await runProcess(
    config.ffmpeg.path,
    buildFreezeDetectArgs(filePath, sensitivity),
    config.ffmpeg.timeoutMs,
    // The freeze reports are the payload, not diagnostics: a loose scan of a
    // 20s clip runs past the default tail and would lose the held head.
    { stderrLimit: 4_000_000 },
  );
  if (result.code !== 0) {
    throw new FfmpegError(
      `ffmpeg freeze detection failed with exit code ${result.code}`,
      result.code,
      result.stderr,
    );
  }
  return { durationSeconds, freezes: parseFreezeDetect(result.stderr, durationSeconds) };
}

/** Temp path for scratch files (concat lists, intermediate cuts). */
export function tempPath(suffix: string): string {
  return path.join(os.tmpdir(), `storyforge-${randomUUID()}${suffix}`);
}

const globalRef = globalThis as unknown as { __storyforgeFfmpeg?: FfmpegRunner };

export function getFfmpegRunner(): FfmpegRunner {
  if (globalRef.__storyforgeFfmpeg) return globalRef.__storyforgeFfmpeg;
  const runner: FfmpegRunner = config.flags.ffmpeg
    ? new NativeFfmpegRunner()
    : new MockFfmpegRunner();
  globalRef.__storyforgeFfmpeg = runner;
  return runner;
}

/** Override the process-wide runner (tests, or a swap after a config change). */
export function setFfmpegRunner(runner?: FfmpegRunner): void {
  globalRef.__storyforgeFfmpeg = runner;
}
