import type { Project } from "@/lib/schemas/project";
import { storyboardSnapshotSchema, type StoryboardSnapshot } from "@/lib/schemas/storyboard";
import { intakeAgent } from "@/lib/agents/intake-agent";
import { storyArchitectAgent } from "@/lib/agents/story-architect-agent";
import { visualBibleAgent } from "@/lib/agents/visual-bible-agent";
import { storyboardAgent } from "@/lib/agents/storyboard-agent";
import { writeSceneDialogue } from "@/lib/agents/dialogue-agent";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { hasCreativePlans } from "@/lib/agents/creative-context";
import { applyVariantToBrief } from "@/lib/agents/variant-set";
import { foldWardrobeChanges, inferUndressChanges } from "@/lib/agents/wardrobe";
import { ensureRequirementBinding } from "@/lib/agents/requirement-binding";
import { ensureSceneStates } from "@/lib/agents/scene-state-agent";
import { correctionLimitMs, settleCards } from "@/lib/agents/pose-settle";
import { resolveImageRenderTarget } from "@/lib/services/wangp-service";
import type { AgentContext, OrchestratorDeps } from "@/lib/agents/types";
import { logEvent } from "@/lib/telemetry";
import { config } from "@/lib/config";

/**
 * Storyboard orchestrator. Decides and sequences specialist agents, then
 * validates the assembled snapshot against the schema before returning it.
 *
 * The same pipeline runs whether the deterministic mock builders or an LLM
 * provider back each agent — both emit the same StoryboardSnapshot shape
 * (deterministic/AI parity). A provider can be injected via `deps` for tests.
 */
export async function runStoryboardOrchestrator(
  project: Project,
  deps: OrchestratorDeps = {},
): Promise<StoryboardSnapshot> {
  const provider = deps.provider !== undefined ? deps.provider : getPlanningProvider();
  logEvent("agent.run", {
    projectId: project.id,
    mode: provider ? `ai:${provider.name}` : "mock",
    aiFlag: config.flags.aiPlanning,
    cast: (deps.cast ?? []).length,
    plans: hasCreativePlans(deps.plans),
  });

  const ctx: AgentContext = {
    project,
    selectedVariant: deps.selectedVariant,
    cast: deps.cast ?? [],
    plans: deps.plans,
    contract: deps.contract,
    conceptVisuals: deps.conceptVisuals,
    onExecution: deps.onExecution,
    correlationId: deps.correlationId,
  };
  deps.onProgress?.({ phase: "Reading the brief" });
  ctx.brief = applyVariantToBrief(await intakeAgent(ctx, provider), ctx.selectedVariant);
  if (!deps.storyPlan) deps.onProgress?.({ phase: "Planning the story" });
  ctx.storyPlan = deps.storyPlan ?? (await storyArchitectAgent(ctx, provider));
  // Only a freshly generated arc is worth reporting; a reused one is already stored.
  if (!deps.storyPlan) deps.onStoryPlan?.(ctx.storyPlan);
  deps.onProgress?.({ phase: "Setting the look" });
  ctx.visualBible = await visualBibleAgent(ctx, provider);
  deps.onProgress?.({ phase: "Drafting the scenes" });
  ctx.sceneDrafts = await storyboardAgent(ctx, provider);
  // Dialogue is developed scene by scene after the cards exist, so each scene
  // can be handed the finished lines of the one before it. A chosen depth is
  // applied here, during the build, so it never costs a second writing pass.
  if (project.dialogueRequired) {
    const depth = project.dialogueDepth && project.dialogueDepth !== "auto" ? project.dialogueDepth : undefined;
    deps.onProgress?.({ phase: "Writing dialogue" });
    ctx.sceneDrafts = (await writeSceneDialogue(ctx.sceneDrafts, {
      project,
      provider,
      cast: ctx.cast,
      visualBible: ctx.visualBible,
      plans: ctx.plans,
      onExecution: ctx.onExecution,
      onProgress: deps.onProgress,
      correlationId: ctx.correlationId,
    }, depth ? { depth } : {})).scenes;
  }
  // Every step below copies what a card says bodies do, so a pose nobody could
  // hold is put right before any of them reads it. A failure here costs the
  // check, never the storyboard.
  if ((project.physicalFixes ?? "auto") === "auto") {
    try {
      const poses = await settleCards(project, ctx.sceneDrafts, provider, {
        onExecution: ctx.onExecution, correlationId: ctx.correlationId, onProgress: deps.onProgress,
        limitMs: correctionLimitMs(ctx.sceneDrafts.length),
      });
      if (poses) {
        ctx.sceneDrafts = poses.scenes;
        deps.onPoses?.({ reviews: poses.reviews, fixes: poses.fixes });
      }
    } catch (error) {
      logEvent("physics.check_failed", { projectId: project.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // A costume change the story called for has to reach the project before the
  // prompts are written, or the proposal would only take effect on the next
  // regeneration. Manual entries win: they are the ones a person chose. After
  // them, an undressing the cards state but the Storyboard Artist never recorded
  // is added, or the cast sheet would keep dressing someone the scene says is bare.
  const folded = foldWardrobeChanges(project, ctx.sceneDrafts, ctx.cast ?? []);
  const withWardrobe = inferUndressChanges(folded, ctx.sceneDrafts, ctx.cast ?? []);
  if (withWardrobe !== project) deps.onWardrobeChanges?.(withWardrobe.wardrobeChanges ?? {});
  // Which approved requirements each new card must keep, read once from the
  // finished cards so each frame is asked for its own and no other scene's.
  const bound = await ensureRequirementBinding(deps.contract, ctx.sceneDrafts, provider, {
    onExecution: ctx.onExecution,
    correlationId: ctx.correlationId,
  });
  if (bound?.fresh) deps.onRequirementBinding?.(bound.binding);
  // Every card is new, so nothing recorded for the last storyboard applies.
  const physical = await ensureSceneStates(project, ctx.sceneDrafts, undefined, provider, {
    onExecution: ctx.onExecution,
    correlationId: ctx.correlationId,
    onProgress: deps.onProgress,
  });
  if (physical?.fresh) deps.onSceneStates?.(physical.states);
  const scenes = await attachScenePrompts(withWardrobe, ctx.sceneDrafts, provider, {
    cast: ctx.cast,
    visualBible: ctx.visualBible,
    plans: ctx.plans,
    contract: deps.contract,
    binding: bound?.binding,
    states: physical?.states,
    onExecution: ctx.onExecution,
    onProgress: deps.onProgress,
    correlationId: ctx.correlationId,
    imageTarget: await resolveImageRenderTarget({ project: withWardrobe }),
  });

  const snapshot = storyboardSnapshotSchema.parse({
    brief: ctx.brief,
    visualBible: ctx.visualBible,
    scenes,
    fallbacks: ctx.fallbacks?.length ? ctx.fallbacks : undefined,
  });
  logEvent("storyboard.generated", {
    projectId: project.id,
    scenes: snapshot.scenes.length,
    fallbacks: ctx.fallbacks?.map((f) => f.agent) ?? [],
  });
  return snapshot;
}
