import { describe, it, expect } from "vitest";
import {
  continuousTakeWardrobeWarning,
  foldWardrobeChanges,
  othersInFrame,
  othersWardrobeSuffix,
  wardrobeChangeClause,
  wardrobeTimeline,
} from "@/lib/agents/wardrobe";
import type { Project } from "@/lib/schemas/project";
import type { Character } from "@/lib/schemas/character";
import { sceneWardrobeChangesSchema } from "@/lib/schemas/wardrobe";

/**
 * Wardrobe as a timeline rather than a constant.
 *
 * The constant exists for a good reason — a garment left unstated is reinvented
 * on every render — but it made a costume change impossible to express rather
 * than merely discouraged. The effective outfit for a scene is the last change
 * at or before it.
 */

const MARA: Character = {
  id: "char-mara",
  name: "Mara",
  description: "A woman in her thirties.",
  wardrobe: "a plain grey sweatshirt",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const SCENES = [{ id: "s1" }, { id: "s2" }, { id: "s3" }, { id: "s4" }];

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    title: "Test",
    concept: "A test.",
    style: "cinematic",
    tone: "quiet",
    creativeMode: "short_film",
    generationMode: "video_segments",
    modelStrategy: "auto",
    aspectRatio: "16:9",
    resolutionPreset: "standard",
    requestedDurationSeconds: 32,
    segmentSeconds: 8,
    segmentCount: 4,
    status: "draft",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    characterWardrobe: { "char-mara": "short black silk robe" },
    ...overrides,
  } as Project;
}

describe("resolving what a character wears in each scene", () => {
  it("carries the project wardrobe through when nothing changes", () => {
    const timeline = wardrobeTimeline(project(), SCENES, [MARA]);
    for (const scene of SCENES) {
      expect(timeline.get(scene.id)!.start["char-mara"]).toBe("short black silk robe");
      expect(timeline.get(scene.id)!.end["char-mara"]).toBe("short black silk robe");
    }
  });

  it("prefers the project wardrobe over the character's library default", () => {
    const timeline = wardrobeTimeline(project(), SCENES, [MARA]);
    expect(timeline.get("s1")!.start["char-mara"]).not.toBe("a plain grey sweatshirt");
  });

  /** The whole point: a change at scene 3 has to reach scene 4. */
  it("carries a change forward to every later scene", () => {
    const timeline = wardrobeTimeline(
      project({
        wardrobeChanges: {
          s3: [{ characterId: "char-mara", wardrobe: "jeans and a white t-shirt", mode: "between" }],
        },
      }),
      SCENES,
      [MARA],
    );

    expect(timeline.get("s2")!.end["char-mara"]).toBe("short black silk robe");
    expect(timeline.get("s3")!.start["char-mara"]).toBe("jeans and a white t-shirt");
    expect(timeline.get("s4")!.start["char-mara"]).toBe("jeans and a white t-shirt");
  });

  /**
   * A depicted change is the one place the two frames of a scene are meant to
   * differ, which is exactly what the start/end frame split can express.
   */
  it("splits the changing scene across its two frames when depicted", () => {
    const timeline = wardrobeTimeline(
      project({
        wardrobeChanges: {
          s2: [{ characterId: "char-mara", wardrobe: "jeans and a white t-shirt", mode: "within" }],
        },
      }),
      SCENES,
      [MARA],
    );

    const changing = timeline.get("s2")!;
    expect(changing.start["char-mara"]).toBe("short black silk robe");
    expect(changing.end["char-mara"]).toBe("jeans and a white t-shirt");
    expect(changing.within).toHaveLength(1);
    expect(timeline.get("s3")!.start["char-mara"]).toBe("jeans and a white t-shirt");
  });

  it("applies two changes in order", () => {
    const timeline = wardrobeTimeline(
      project({
        wardrobeChanges: {
          s2: [{ characterId: "char-mara", wardrobe: "a red coat", mode: "between" }],
          s4: [{ characterId: "char-mara", wardrobe: "a swimsuit", mode: "between" }],
        },
      }),
      SCENES,
      [MARA],
    );

    expect(timeline.get("s1")!.start["char-mara"]).toBe("short black silk robe");
    expect(timeline.get("s3")!.start["char-mara"]).toBe("a red coat");
    expect(timeline.get("s4")!.start["char-mara"]).toBe("a swimsuit");
  });

  /** A change for someone who is not in the cast would otherwise silently apply. */
  it("ignores a change for a character not in the cast", () => {
    const timeline = wardrobeTimeline(
      project({
        wardrobeChanges: { s2: [{ characterId: "char-ghost", wardrobe: "armour", mode: "between" }] },
      }),
      SCENES,
      [MARA],
    );
    expect(timeline.get("s2")!.start).not.toHaveProperty("char-ghost");
  });
});

describe("telling the model what the change is", () => {
  it("names both outfits so the clip can show the transition", () => {
    const clause = wardrobeChangeClause(
      [{ characterId: "char-mara", wardrobe: "jeans and a white t-shirt", mode: "within" }],
      [MARA],
      { "char-mara": "short black silk robe" },
    );
    expect(clause).toContain("Mara changes out of short black silk robe");
    expect(clause).toContain("into jeans and a white t-shirt");
  });

  it("says nothing when there is no depicted change", () => {
    expect(wardrobeChangeClause([], [MARA], {})).toBe("");
  });
});

/**
 * People who were never pinned to the character library.
 *
 * They had the worst of both: locked into identical clothing across a scene's
 * two frames with no way to declare a change, while nothing at all held their
 * outfit steady from one scene to the next.
 */
describe("unnamed people", () => {
  const SHIRTS_OFF = {
    s2: [{ subject: "the two men", wardrobe: "bare-chested, in dark jeans", mode: "within" as const }],
  };

  it("carries an established outfit forward instead of reinventing it", () => {
    const timeline = wardrobeTimeline(project({ wardrobeChanges: SHIRTS_OFF }), SCENES, [MARA]);

    expect(timeline.get("s1")!.othersStart).toEqual({});
    expect(timeline.get("s2")!.othersEnd["the two men"]).toBe("bare-chested, in dark jeans");
    // The point of the question: scene 3 must not put the shirts back on.
    expect(timeline.get("s3")!.othersStart["the two men"]).toBe("bare-chested, in dark jeans");
    expect(timeline.get("s4")!.othersStart["the two men"]).toBe("bare-chested, in dark jeans");
  });

  it("keeps the old state in the start frame of the scene that depicts it", () => {
    const established = {
      s1: [{ subject: "the two men", wardrobe: "grey work shirts", mode: "between" as const }],
      ...SHIRTS_OFF,
    };
    const timeline = wardrobeTimeline(project({ wardrobeChanges: established }), SCENES, [MARA]);

    expect(timeline.get("s2")!.othersStart["the two men"]).toBe("grey work shirts");
    expect(timeline.get("s2")!.othersEnd["the two men"]).toBe("bare-chested, in dark jeans");
  });

  it("names them in the change clause the way the prompt should", () => {
    const clause = wardrobeChangeClause(
      SHIRTS_OFF.s2,
      [MARA],
      {},
      { "the two men": "grey work shirts" },
    );
    expect(clause).toContain("the two men changes out of grey work shirts");
  });

  /** Bound as a sentence, so the outfit stays with the subject it names. */
  it("reaches the prompt as its own continuity clause", () => {
    expect(othersWardrobeSuffix({ "the two men": "grey work shirts" })).toBe(
      " Wardrobe continuity — the two men is dressed in grey work shirts.",
    );
    expect(othersWardrobeSuffix({})).toBe("");
  });

  /**
   * A positive prompt has no operator for "no" either: "black silk trousers,
   * no shirt" embeds `shirt`, and the render produced a man in a maroon polo
   * that then migrated onto a different character in the next frame.
   */
  it("states an absent garment as the bare skin instead", () => {
    expect(othersWardrobeSuffix({ "the man": "black silk trousers, no shirt" })).toContain(
      "black silk trousers, bare chest",
    );
    expect(othersWardrobeSuffix({ "the man": "black silk trousers, no shirt" })).not.toContain(
      "no shirt",
    );
  });

  it("keeps nudity in the wording that was measured to work", () => {
    expect(othersWardrobeSuffix({ "the man": "nude" })).toContain(
      "completely naked with no clothing",
    );
  });

  /**
   * The clause ends on an outfit, so stating it into a shot the person is not
   * in invites the model to draw them there. Prompts vary the wording, so the
   * match is on the describing words rather than the subject phrase.
   */
  describe("narrowing unnamed subjects to the frame that shows them", () => {
    const others = { "the muscular Black man": "black silk trousers" };

    it("keeps a subject the frame describes in different words", () => {
      const body = "Mara lies back as a muscular Black man with cropped hair settles over her.";
      expect(othersInFrame(body, others)).toEqual(others);
    });

    it("drops a subject the frame never mentions", () => {
      const body = "A tight shot of Dane's face. Exactly one person is in frame: Dane.";
      expect(othersInFrame(body, others)).toEqual({});
    });

    it("does not match on a partial description", () => {
      const body = "A muscular dancer crosses the floor.";
      expect(othersInFrame(body, others)).toEqual({});
    });
  });

  /** Cast and unnamed subjects share a scene without colliding. */
  it("tracks them separately from the pinned cast", () => {
    const both = {
      s2: [
        { characterId: "char-mara", wardrobe: "a red coat", mode: "between" as const },
        { subject: "the two men", wardrobe: "bare-chested", mode: "between" as const },
      ],
    };
    const timeline = wardrobeTimeline(project({ wardrobeChanges: both }), SCENES, [MARA]);

    expect(timeline.get("s2")!.start["char-mara"]).toBe("a red coat");
    expect(timeline.get("s2")!.othersStart["the two men"]).toBe("bare-chested");
    expect(timeline.get("s2")!.start).not.toHaveProperty("the two men");
  });
});

describe("folding what the storyboard proposed", () => {
  const drafts = [
    { id: "s1", wardrobeChanges: [] },
    {
      id: "s2",
      wardrobeChanges: [
        { character: "Mara", newWardrobe: "jeans and a white t-shirt", depictedOnScreen: true },
      ],
    },
  ];

  it("matches the agent's character name to a cast id", () => {
    const folded = foldWardrobeChanges(project(), drafts, [MARA]);
    expect(folded.wardrobeChanges?.s2).toEqual([
      {
        characterId: "char-mara",
        wardrobe: "jeans and a white t-shirt",
        mode: "within",
        origin: "story",
      },
    ]);
  });

  /**
   * A name the cast does not have is not a mistake — unnamed people are how
   * most of a crowd is written, and they need change points too.
   */
  it("treats an unrecognised name as an unnamed subject", () => {
    const unknown = [
      {
        id: "s2",
        wardrobeChanges: [
          { character: "the two men", newWardrobe: "bare-chested", depictedOnScreen: true },
        ],
      },
    ];
    expect(foldWardrobeChanges(project(), unknown, [MARA]).wardrobeChanges?.s2).toEqual([
      { subject: "the two men", wardrobe: "bare-chested", mode: "within", origin: "story" },
    ]);
  });

  /** A person set this; re-running the agent must not quietly overrule them. */
  it("leaves a scene alone when someone has already set it by hand", () => {
    const manual = project({
      wardrobeChanges: { s2: [{ characterId: "char-mara", wardrobe: "a red coat", mode: "between" }] },
    });
    expect(foldWardrobeChanges(manual, drafts, [MARA]).wardrobeChanges?.s2?.[0]!.wardrobe).toBe(
      "a red coat",
    );
  });

  it("returns the project untouched when nothing was proposed", () => {
    const original = project();
    expect(foldWardrobeChanges(original, [{ id: "s1" }], [MARA])).toBe(original);
  });

  /**
   * Live: the Storyboard Artist wrote a 596-character outfit, the stored schema
   * allowed 400, and the project vanished from the list at the next restart
   * because a record that fails its schema is skipped on load.
   */
  it("folds in an outfit of any length that still loads", () => {
    const long = `${"a solid blue bikini, the fabric damp and darkened, ".repeat(12)}nothing else`;
    const folded = foldWardrobeChanges(
      project(),
      [{ id: "s2", wardrobeChanges: [{ character: "Mara", newWardrobe: long, depictedOnScreen: false }] }],
      [MARA],
    );
    expect(long.length).toBeGreaterThan(400);
    expect(sceneWardrobeChangesSchema.safeParse(folded.wardrobeChanges?.s2).success).toBe(true);
  });
});

describe("warning about a continuous take", () => {
  const change = [
    { characterId: "char-mara", wardrobe: "jeans", mode: "between" as const },
  ];

  /** There is no cut to hide in, so an off-screen change looks like a glitch. */
  it("objects to an off-screen change in an unbroken take", () => {
    const warning = continuousTakeWardrobeWarning(
      project({ sceneContinuity: "reuse_end_frame" }),
      2,
      change,
    );
    expect(warning).toMatch(/no cut to hide in/);
  });

  it("still cautions about a depicted change, without objecting", () => {
    const warning = continuousTakeWardrobeWarning(
      project({ sceneContinuity: "reuse_end_frame" }),
      2,
      [{ characterId: "char-mara", wardrobe: "jeans", mode: "within" }],
    );
    expect(warning).toMatch(/visible on screen/);
  });

  it("says nothing when the project cuts", () => {
    expect(continuousTakeWardrobeWarning(project({ sceneContinuity: "cut" }), 2, change)).toBeNull();
  });
});
