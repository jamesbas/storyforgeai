import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { currentState, physicalChecksOn, unreadScenes } from "@/lib/agents/scene-state";
import { ensureSceneStates } from "@/lib/agents/scene-state-agent";
import type { ProgressReporter } from "@/lib/agents/types";
import { repository } from "@/lib/db/store";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import type { SceneStates } from "@/lib/schemas/scene-state";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { appendHistory, getProjectRecord, withExecutions } from "@/lib/services/project-service";
import { cardFingerprint } from "@/lib/storyboard/card-fingerprint";
import { logEvent } from "@/lib/telemetry";

export type CardsRead = {
  record: ProjectRecord;
  /** How many cards this call read. */
  read: number;
  /** Numbers of the scenes whose card is still unread. */
  missed: number[];
};

/**
 * What was read, added to the project as it is now. The model takes long enough
 * for somebody to edit a card, correct a state or delete a scene meanwhile, and
 * each of those wins over what was read before it.
 */
function withReading(latest: ProjectRecord, before: SceneStates | undefined, read: SceneStates): { states: SceneStates; added: number } {
  const states: SceneStates = { ...latest.sceneStates };
  let added = 0;
  for (const scene of latest.storyboard?.scenes ?? []) {
    const fresh = read[scene.id];
    if (!fresh || fresh === before?.[scene.id] || fresh.card !== cardFingerprint(scene)) continue;
    if (currentState(states, scene) || states[scene.id]?.source === "user") continue;
    states[scene.id] = fresh;
    added += 1;
  }
  return { states, added };
}

/**
 * Read every card that has no physical state yet, or has changed since, and
 * keep the result. Prompts are left exactly as they are. No call when the
 * project does not track state, everything is read, or there is no model.
 */
export async function readUnreadCards(
  projectId: string,
  options: { onProgress?: ProgressReporter; shouldStop?: () => boolean } = {},
): Promise<CardsRead> {
  const before = await getProjectRecord(projectId);
  const numbers = (record: ProjectRecord, states: SceneStates | undefined) => physicalChecksOn(record.project)
    ? unreadScenes(record.storyboard?.scenes ?? [], states).map((scene) => scene.sceneNumber)
    : [];
  const unread = numbers(before, before.sceneStates);
  const provider = getPlanningProvider();
  if (!unread.length || !provider) return { record: before, read: 0, missed: unread };

  const executions: ArtifactExecution[] = [];
  const result = await ensureSceneStates(before.project, before.storyboard!.scenes, before.sceneStates, provider, {
    ...options,
    onExecution: (execution) => executions.push(execution),
  });
  const latest = await getProjectRecord(projectId);
  const { states, added } = withReading(latest, before.sceneStates, result?.states ?? {});
  const record: ProjectRecord = {
    ...latest,
    ...(added ? { sceneStates: states } : {}),
    executions: withExecutions(latest.executions, executions),
    ...(added
      ? {
          project: { ...latest.project, updatedAt: new Date().toISOString() },
          history: appendHistory(latest, "scene.state_read", `${added} ${added === 1 ? "card" : "cards"}`),
        }
      : {}),
  };
  await repository.update(projectId, record);
  const missed = numbers(record, record.sceneStates);
  logEvent("scene_state.read", { projectId, read: added, missed: missed.length });
  return { record, read: added, missed };
}