import { repository } from "@/lib/db/store";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { physicalChecksOn } from "@/lib/agents/scene-state";
import { ensureSceneStates } from "@/lib/agents/scene-state-agent";
import { sceneStatePatchSchema } from "@/lib/schemas/scene-state";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import { trackAgentRun } from "@/lib/services/agent-runs";
import { appendHistory, getProjectRecord } from "@/lib/services/project-service";
import { assertIdle } from "@/lib/services/scene-feedback-service";
import { readUnreadCards, type CardsRead } from "@/lib/services/scene-state-reading";
import { cardFingerprint } from "@/lib/storyboard/card-fingerprint";
import { logEvent } from "@/lib/telemetry";

const NOT_TRACKED = "Physical state is not tracked for this project. Turn on Physical checks in its settings.";
const NO_MODEL = "Reading a card needs a planning model, and none is configured.";

async function trackedScene(projectId: string, sceneId: string): Promise<{ record: ProjectRecord; scene: Scene }> {
  const record = await getProjectRecord(projectId);
  const scene = record.storyboard?.scenes.find((candidate) => candidate.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);
  if (!physicalChecksOn(record.project)) {
    throw new ValidationError(NOT_TRACKED);
  }
  return { record, scene };
}

/**
 * Keep a correction to one scene's physical state.
 *
 * It stands until the card changes, and is never read over. Prompts and checks
 * use it from the next time they are written or run; nothing is rewritten here.
 */
export async function updateSceneState(projectId: string, sceneId: string, raw: unknown): Promise<ProjectRecord> {
  const patch = sceneStatePatchSchema.parse(raw);
  const { record, scene } = await trackedScene(projectId, sceneId);
  const updated: ProjectRecord = {
    ...record,
    sceneStates: {
      ...record.sceneStates,
      [sceneId]: { ...patch, card: cardFingerprint(scene), source: "user" },
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "scene.state_edited", `Scene ${scene.sceneNumber}`),
  };
  await repository.update(projectId, updated);
  logEvent("project.updated", { id: projectId, change: "scene_state", sceneId });
  return updated;
}

/**
 * Read every card not read yet, leaving the prompts and any correction alone.
 *
 * Turning physical checks on for a storyboard already written leaves every card
 * unread, and the other way to read them all is to rewrite the prompts, which
 * would replace the ones someone has been editing.
 */
export async function readAllSceneStates(projectId: string): Promise<CardsRead> {
  const { project, storyboard } = await getProjectRecord(projectId);
  if (!storyboard) throw new ValidationError("Generate a storyboard before reading its cards.");
  if (!physicalChecksOn(project)) throw new ValidationError(NOT_TRACKED);
  await assertIdle(projectId, "reading the cards");
  if (!getPlanningProvider()) throw new ValidationError(NO_MODEL);
  return trackAgentRun(projectId, "storyboard", "Scene State Reader", async () => {
    const result = await readUnreadCards(projectId);
    if (!result.read && result.missed.length) {
      throw new ValidationError("The planning model returned nothing usable for these cards, so nothing was changed. Try again.");
    }
    return result;
  });
}

/** Read one scene's card again, replacing what was recorded for it, corrections included. */
export async function rereadSceneState(projectId: string, sceneId: string): Promise<ProjectRecord> {
  await trackedScene(projectId, sceneId);
  await assertIdle(projectId, "reading the card");
  const provider = getPlanningProvider();
  if (!provider) throw new ValidationError(NO_MODEL);
  return trackAgentRun(projectId, "storyboard", "Scene State Reader", async () => {
    const { record, scene } = await trackedScene(projectId, sceneId);
    const { [sceneId]: _replaced, ...others } = record.sceneStates ?? {};
    const read = await ensureSceneStates(record.project, record.storyboard!.scenes, others, provider, { only: sceneId });
    if (!read?.fresh) {
      throw new ValidationError("The planning model returned nothing usable for this card, so nothing was changed. Try again, or fill it in by hand.");
    }
    const updated: ProjectRecord = {
      ...record,
      sceneStates: read.states,
      project: { ...record.project, updatedAt: new Date().toISOString() },
      history: appendHistory(record, "scene.state_read", `Scene ${scene.sceneNumber}`),
    };
    await repository.update(projectId, updated);
    logEvent("project.updated", { id: projectId, change: "scene_state_read", sceneId });
    return updated;
  });
}