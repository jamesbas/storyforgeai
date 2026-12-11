import { describe, expect, it, vi } from "vitest";
import { conceptPeople, withConceptPeople } from "@/lib/agents/concept-people";
import { complexionOf, hasComplexion } from "@/lib/agents/identity";
import { visualBibleAgent } from "@/lib/agents/visual-bible-agent";
import type { VisualBible } from "@/lib/schemas/agents";
import type { Project } from "@/lib/schemas/project";

/**
 * Live, a concept with "Two black robbers" reached the World Bible as "Two
 * robbers" and the Visual Bible as two named men described by build, hair and
 * clothing. Keyframes are written from the bible, so both rendered white.
 */

const CONCEPT =
  "TLBr3f stands at her bathroom sink getting dressed. Two black robbers are already inside. " +
  "One wears work gloves; the other has a bandana pushed up on his forehead.";

const project = { id: "p", concept: CONCEPT, segmentCount: 6 } as Project;

const bible = (characters: VisualBible["characters"]): VisualBible => ({
  projectId: "p",
  artDirection: "Cinematic realism.",
  colorPalette: [],
  lightingRules: [],
  cameraStyle: "35mm.",
  characters,
  locations: [],
  props: [],
  negativeRules: [],
});

const MARLON = { name: "Marlon", description: "Tall thin man with a shaved head, in an olive hoodie." };
const OTTIS = { name: "Ottis", description: "Heavyset man with short black hair and a red bandana." };

describe("reading what the concept says about people", () => {
  it("takes the trait, the role and the count", () => {
    expect(conceptPeople(CONCEPT, ["TLBr3f"])).toMatchObject([
      { phrase: "Two black robbers", trait: "Black", role: "robber", count: 2 },
    ]);
  });

  it("ignores clothing and hair colours, and a cast member's own description", () => {
    expect(conceptPeople(
      "TLBr3f, a white woman, in a white tank top meets three black masked robbers and her black-haired friend.",
      ["TLBr3f"],
    )).toEqual([]);
  });
});

describe("the Visual Bible keeping it", () => {
  it("asks again when the first answer drops it, and keeps the corrected answer", async () => {
    const generateJson = vi.fn()
      .mockResolvedValueOnce(bible([MARLON, OTTIS]))
      .mockResolvedValueOnce(bible([
        { ...MARLON, description: `Tall thin Black man with a shaved head, in an olive hoodie.` },
        { ...OTTIS, description: "Heavyset Black man with short black hair and a red bandana." },
      ]));

    const result = await visualBibleAgent({ project }, { name: "test", generateJson });

    const [system, user] = generateJson.mock.calls[0] as [string, string];
    expect(system).toContain('"Two black robbers"');
    expect(JSON.parse(user).conceptPeople).toEqual(["Two black robbers"]);
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(generateJson.mock.calls[1]![0]).toContain("The previous answer dropped");
    expect(result.characters.every((c) => complexionOf(c.description).ethnicity === "Black")).toBe(true);
  });

  it("makes one call when the first answer already carries it", async () => {
    const generateJson = vi.fn().mockResolvedValue(bible([
      { name: "Marlon", description: "A Black man with a shaved head." },
      { name: "Ottis", description: "A heavyset Black man." },
    ]));
    await visualBibleAgent({ project }, { name: "test", generateJson });
    expect(generateJson).toHaveBeenCalledTimes(1);
  });

  /** A generic "man" identifies nobody, so only the concept's own role word is trusted. */
  it("restores it only where the bible names the role", () => {
    const people = conceptPeople(CONCEPT);
    const fixed = withConceptPeople(bible([
      { name: "Robber 1", description: "Tall thin man with a shaved head." },
      { name: "Robber 2", description: "Heavyset, short black hair; he counts on his fingers." },
      { name: "Neighbour", description: "An older man in a cardigan." },
    ]), people, []);

    expect(fixed.characters.map((c) => c.description)).toEqual([
      "Tall thin Black man with a shaved head.",
      "A Black man. Heavyset, short black hair; he counts on his fingers.",
      "An older man in a cardigan.",
    ]);
    expect(hasComplexion(complexionOf(fixed.characters[2]!.description))).toBe(false);
  });
});
