import { NextResponse } from "next/server";
import {
  regenerateAllScenePrompts,
  regenerateScenesPrompts,
  type PromptRewriteOptions,
} from "@/lib/services/project-service";
import type { PromptPass } from "@/lib/agents/prompt-agents";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { assertIdle } from "@/lib/services/scene-feedback-service";

export const dynamic = "force-dynamic";

const PASSES: readonly PromptPass[] = ["image", "video"];
const FRAMES = ["start", "end"] as const;

type RewriteRequest = { sceneIds: string[]; options: PromptRewriteOptions };

/**
 * The picked scenes, passes and frames, defaulting to everything.
 *
 * A body naming no passes means both, so an older caller — or a caller that
 * sends no body at all — keeps the behaviour it had. Frames likewise: none
 * named means both keyframes.
 */
async function parseRequest(request: Request): Promise<RewriteRequest> {
  try {
    const body = (await request.json()) as { sceneIds?: unknown; passes?: unknown; frames?: unknown };
    const wanted: unknown[] = Array.isArray(body?.passes) ? body.passes : [];
    const passes = PASSES.filter((pass) => wanted.includes(pass));
    const wantedFrames: unknown[] = Array.isArray(body?.frames) ? body.frames : [];
    const frames = FRAMES.filter((frame) => wantedFrames.includes(frame));
    return {
      sceneIds: Array.isArray(body?.sceneIds)
        ? body.sceneIds.filter((id): id is string => typeof id === "string")
        : [],
      options: {
        ...(passes.length ? { passes } : {}),
        ...(frames.length ? { frames } : {}),
      },
    };
  } catch {
    return { sceneIds: [], options: {} };
  }
}

/**
 * Rewrite scene prompts from their cards, against the models pinned now.
 *
 * Scene cards are left alone: this re-runs the prompt agents, not the
 * storyboard, so the story survives and only its phrasing changes. An empty
 * selection means every scene, matching the clip queue.
 */
export async function POST(
  request: Request,
  props: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("prompts");
    await assertIdle(projectId, "rewriting prompts");
    const { sceneIds, options } = await parseRequest(request);
    const record = sceneIds.length
      ? await regenerateScenesPrompts(projectId, sceneIds, options)
      : await regenerateAllScenePrompts(projectId, options);
    return NextResponse.json(record, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
