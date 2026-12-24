import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Wardrobe belongs to the project, not the character.
 *
 * The same person appears in unrelated stories wearing different clothes, so a
 * costume pinned to the library record would be wrong the moment a second
 * project used them. The library value is only a fallback for a signature look.
 */

const dirs: string[] = [];

async function libraryInTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "storyforge-wardrobe-"));
  dirs.push(dir);
  process.env.STORYFORGE_DATA_DIR = dir;
  return import("@/lib/services/character-service");
}

beforeEach(async () => {
  const { vi } = await import("vitest");
  vi.resetModules();
});

afterEach(async () => {
  delete process.env.STORYFORGE_DATA_DIR;
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("an outfit an earlier version misread", () => {
  it("is put right when prompts are next rewritten, for every scene it carried to", async () => {
    const library = await libraryInTempDir();
    const { createProject, generateStoryboard, getProjectRecord, regenerateScenesPrompts, updateSceneCard } = await import("@/lib/services/project-service");
    const { repository } = await import("@/lib/db/store");
    const nina = await library.createCharacter({ name: "Nina", description: "A woman of forty with red hair.", wardrobe: "a short green dress" });
    const { id } = await createProject({
      concept: "Nina climbs a wall.", requestedDurationSeconds: 30, segmentSeconds: 10,
      useCharacterLibrary: true, characterIds: [nina.id],
    } as Parameters<typeof createProject>[0]);
    const [, second, third] = (await generateStoryboard(id)).storyboard!.scenes;
    await updateSceneCard(id, second!.id, { actionDescription: "Nina's green dress is pushed up as she swings a leg over the wall, her bare thighs and bare buttocks against the brick." });
    const before = await getProjectRecord(id);
    await repository.update(id, { ...before, project: { ...before.project, wardrobeChanges: { [second!.id]: [{ characterId: nina.id, wardrobe: "nude", mode: "between", origin: "story" }] } } });

    const after = await regenerateScenesPrompts(id, [third!.id], { passes: ["image"] });
    expect(after.project.wardrobeChanges).toEqual({});
    expect((await getProjectRecord(id)).project.wardrobeChanges).toEqual({});
    const prompt = after.storyboard!.scenes[2]!.prompts.endFramePrompt;
    expect(prompt).toContain("green dress");
    expect(prompt).not.toMatch(/\b(?:nude|naked)\b/i);
  });
});

describe("project wardrobe overrides", () => {
  it("uses the project's wardrobe in preference to the library default", async () => {
    const service = await libraryInTempDir();
    const character = await service.createCharacter({
      name: "Elena",
      description: "A woman in her mid-thirties with dark curly hair.",
      wardrobe: "a red raincoat",
    });

    const cast = await service.resolveProjectCast({
      useCharacterLibrary: true,
      characterIds: [character.id],
      characterWardrobe: { [character.id]: "a charcoal wool overcoat" },
    });

    expect(cast[0]!.wardrobe).toBe("a charcoal wool overcoat");
  });

  it("falls back to the library default when the project says nothing", async () => {
    const service = await libraryInTempDir();
    const character = await service.createCharacter({
      name: "Elena",
      description: "A woman in her mid-thirties with dark curly hair.",
      wardrobe: "a red raincoat",
    });

    const cast = await service.resolveProjectCast({
      useCharacterLibrary: true,
      characterIds: [character.id],
    });

    expect(cast[0]!.wardrobe).toBe("a red raincoat");
  });

  it("leaves wardrobe unset when neither specifies one", async () => {
    const service = await libraryInTempDir();
    const character = await service.createCharacter({
      name: "Elena",
      description: "A woman in her mid-thirties with dark curly hair.",
    });

    const cast = await service.resolveProjectCast({
      useCharacterLibrary: true,
      characterIds: [character.id],
      characterWardrobe: { [character.id]: "   " },
    });

    // Whitespace is not a costume.
    expect(cast[0]!.wardrobe).toBeUndefined();
  });

  it("does not leak one project's wardrobe into another", async () => {
    const service = await libraryInTempDir();
    const character = await service.createCharacter({
      name: "Elena",
      description: "A woman in her mid-thirties with dark curly hair.",
    });

    const thriller = await service.resolveProjectCast({
      useCharacterLibrary: true,
      characterIds: [character.id],
      characterWardrobe: { [character.id]: "a charcoal wool overcoat" },
    });
    const beachShort = await service.resolveProjectCast({
      useCharacterLibrary: true,
      characterIds: [character.id],
      characterWardrobe: { [character.id]: "a linen sundress" },
    });

    expect(thriller[0]!.wardrobe).toBe("a charcoal wool overcoat");
    expect(beachShort[0]!.wardrobe).toBe("a linen sundress");
  });
});
