// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createProject, generateStoryboard, getProjectRecord, regenerateAllScenePrompts, updateProjectModels,
} from "@/lib/services/project-service";

/** Changing who a project is for, its tone and its style once it exists. */

const written = async () => {
  const { id } = await createProject({
    concept: "A keeper leaves her island.", requestedDurationSeconds: 40, audience: "general audience", tone: "inspirational", style: "cinematic",
  });
  await generateStoryboard(id);
  return id;
};
const words = async (id: string) => (await getProjectRecord(id)).storyboard!.scenes
  .map(({ prompts }) => `${prompts.startFramePrompt} ${prompts.endFramePrompt} ${prompts.videoPromptSegment}`).join(" ");

describe("audience, tone and style after creation", () => {
  it("leaves what is written alone, and is what the prompts are next written for", async () => {
    const id = await written();
    const before = (await getProjectRecord(id)).storyboard;
    const { project } = await updateProjectModels(id, { audience: "families", tone: "wistful" });
    expect(project).toMatchObject({ audience: "families", tone: "wistful", style: "cinematic" });
    expect((await getProjectRecord(id)).storyboard).toEqual(before);

    await regenerateAllScenePrompts(id);
    const now = await words(id);
    expect(now).toMatch(/wistful/i);
    expect(now).toMatch(/families/i);
    expect(now).not.toMatch(/inspirational|general audience/i);
  });

  it("keeps each when another setting is saved, and refuses a blank one", async () => {
    const id = await written();
    expect((await updateProjectModels(id, { qcEnabled: true })).project).toMatchObject({ audience: "general audience", tone: "inspirational" });
    await expect(updateProjectModels(id, { style: "   " })).rejects.toThrow();
    expect((await getProjectRecord(id)).project.style).toBe("cinematic");
  });
});