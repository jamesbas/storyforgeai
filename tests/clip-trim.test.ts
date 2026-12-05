import { describe, it, expect } from "vitest";
import {
  effectiveTrim,
  parseFreezeDetect,
  resolveSceneTrim,
  suggestTrimFromFreezes,
  trimmedSeconds,
} from "@/lib/media/clip-trim";
import { clipTrimSchema, snapTrimSeconds } from "@/lib/schemas/assembly";

describe("clip trim resolution", () => {
  const project = {
    clipTrim: { startSeconds: 0.25, endSeconds: 0.5 },
    sceneTrims: {
      s2: { startSeconds: 0, endSeconds: 0.1, attemptId: "s2-take-1" },
      s3: { startSeconds: 0, endSeconds: 0, attemptId: "s3-take-1" },
      s4: { startSeconds: 0.5, endSeconds: 0.5 },
    },
  };

  it("uses the project trim unless the scene has its own, which replaces it", () => {
    expect(resolveSceneTrim(project, "s1", "s1-take-1")).toEqual({ startSeconds: 0.25, endSeconds: 0.5, source: "project" });
    expect(resolveSceneTrim(project, "s2", "s2-take-1")).toEqual({ startSeconds: 0, endSeconds: 0.1, source: "scene" });
    // A zero scene trim is a deliberate "not this scene", not a fall-through.
    expect(resolveSceneTrim(project, "s3", "s3-take-1")).toMatchObject({ startSeconds: 0, endSeconds: 0, source: "scene" });
    expect(resolveSceneTrim({}, "s1", "s1-take-1")).toMatchObject({ source: "none" });
  });

  it("resets a scene's own trim on a new take, falling back to the project trim", () => {
    expect(resolveSceneTrim(project, "s2", "s2-take-2")).toEqual({ startSeconds: 0.25, endSeconds: 0.5, source: "project" });
    // An entry that names no take never applies.
    expect(resolveSceneTrim(project, "s4", "s4-take-1")).toMatchObject({ source: "project" });
  });

  it("snaps stored trims to the 0.05s grid within 0–1s", () => {
    expect(snapTrimSeconds(0.33)).toBe(0.35);
    expect(snapTrimSeconds(0.32)).toBe(0.3);
    expect(snapTrimSeconds(-1)).toBe(0);
    expect(clipTrimSchema.parse({ startSeconds: 0.27 })).toEqual({ startSeconds: 0.25, endSeconds: 0 });
    expect(clipTrimSchema.safeParse({ startSeconds: 1.5 }).success).toBe(false);
  });

  it("never trims a clip below half a second, giving way at the tail first", () => {
    expect(effectiveTrim(5, { startSeconds: 1, endSeconds: 1 })).toEqual({ startSeconds: 1, endSeconds: 1 });
    expect(trimmedSeconds(5, { startSeconds: 0.25, endSeconds: 0.5 })).toBe(4.25);
    expect(effectiveTrim(1.2, { startSeconds: 1, endSeconds: 1 })).toEqual({ startSeconds: 0, endSeconds: 0.7 });
    expect(trimmedSeconds(1.2, { startSeconds: 1, endSeconds: 1 })).toBe(0.5);
  });
});

describe("freeze detection", () => {
  const stderr = [
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 0",
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 0.375",
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 0.375",
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 2.1",
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 2.6",
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 4.4375",
  ].join("\n");

  it("parses intervals and runs an unclosed final freeze to the clip's end", () => {
    expect(parseFreezeDetect(stderr, 5.0625)).toEqual([
      { startSeconds: 0, endSeconds: 0.375 },
      { startSeconds: 2.1, endSeconds: 2.6 },
      { startSeconds: 4.438, endSeconds: 5.063 },
    ]);
  });

  it("suggests trims that remove held heads and tails, rounded up to the grid", () => {
    const freezes = parseFreezeDetect(stderr, 5.0625);
    // Planned 5s: the tail freeze from 4.44s leaves 0.56s of held frames to cut.
    expect(suggestTrimFromFreezes(freezes, 5)).toEqual({ startSeconds: 0.4, endSeconds: 0.6 });
  });

  it("ignores mid-clip freezes and freezes in footage the plan already discards", () => {
    expect(suggestTrimFromFreezes([{ startSeconds: 2.1, endSeconds: 2.6 }], 5)).toEqual({
      startSeconds: 0,
      endSeconds: 0,
    });
    // A last scene kept to 3s never shows the held tail at 4.4–5s.
    expect(suggestTrimFromFreezes([{ startSeconds: 4.4, endSeconds: 5 }], 3)).toEqual({
      startSeconds: 0,
      endSeconds: 0,
    });
  });

  it("caps a long held tail at the one-second maximum", () => {
    expect(suggestTrimFromFreezes([{ startSeconds: 2.5, endSeconds: 5 }], 5)).toEqual({
      startSeconds: 0,
      endSeconds: 1,
    });
  });

  it("merges back-to-back chunks of one pause, as real WanGP clips report them", () => {
    const chunked = [
      "lavfi.freezedetect.freeze_start: 0",
      "lavfi.freezedetect.freeze_end: 0.291667",
      "lavfi.freezedetect.freeze_start: 0.291667",
      "lavfi.freezedetect.freeze_end: 0.541667",
      "lavfi.freezedetect.freeze_start: 0.75",
      "lavfi.freezedetect.freeze_end: 0.958333",
    ].join("\n");
    expect(parseFreezeDetect(chunked, 20)).toEqual([
      { startSeconds: 0, endSeconds: 0.542 },
      { startSeconds: 0.75, endSeconds: 0.958 },
    ]);
  });

  it("cuts a held tail that ends a few jittery frames before the clip does", () => {
    // Observed on 20s WanGP renders: the pause ends ~0.3s short of the file.
    expect(suggestTrimFromFreezes([{ startSeconds: 19.208, endSeconds: 19.833 }], 20)).toEqual({
      startSeconds: 0,
      endSeconds: 0.8,
    });
  });
});
