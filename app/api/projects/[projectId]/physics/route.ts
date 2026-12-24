import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { runPhysicsCheck } from "@/lib/services/pose-service";

export const dynamic = "force-dynamic";

/** Check whether bodies could do what the chosen scenes' cards and prompts say, or correct what is plain. */
export async function POST(request: Request, props: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("physics");
    return NextResponse.json(await runPhysicsCheck(projectId, await request.json().catch(() => ({}))), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}