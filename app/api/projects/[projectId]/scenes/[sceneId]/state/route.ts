import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { rereadSceneState, updateSceneState } from "@/lib/services/scene-state-service";

export const dynamic = "force-dynamic";
const noStore = { headers: { "Cache-Control": "no-store" } };

type Props = { params: Promise<{ projectId: string; sceneId: string }> };

/** Read this scene's card again for where each person and object is. */
export async function POST(_request: Request, props: Props) {
  const { projectId, sceneId } = await props.params;
  try {
    assertManualRunAllowed("scenes/state");
    return NextResponse.json(await rereadSceneState(projectId, sceneId), noStore);
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Correct what was read. */
export async function PUT(request: Request, props: Props) {
  const { projectId, sceneId } = await props.params;
  try {
    return NextResponse.json(await updateSceneState(projectId, sceneId, await request.json()), noStore);
  } catch (error) {
    return toErrorResponse(error);
  }
}