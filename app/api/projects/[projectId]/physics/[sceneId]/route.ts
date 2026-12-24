import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { actOnPose } from "@/lib/services/pose-service";

export const dynamic = "force-dynamic";

/** Suggest, apply, undo or turn down a correction to one scene's poses. */
export async function POST(request: Request, props: { params: Promise<{ projectId: string; sceneId: string }> }) {
  const { projectId, sceneId } = await props.params;
  try {
    assertManualRunAllowed("physics");
    return NextResponse.json(await actOnPose(projectId, sceneId, await request.json()), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}