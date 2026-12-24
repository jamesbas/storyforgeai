import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { runPhysicsCheck, startPhysicsCheck } from "@/lib/services/pose-service";

export const dynamic = "force-dynamic";

/** Check whether bodies could do what the chosen scenes' cards and prompts say, or correct what is plain. */
export async function POST(request: Request, props: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("physics");
    const { wait, ...asked } = (await request.json().catch(() => ({}))) as { wait?: boolean };
    // One scene is a short wait. A board is half an hour, which is followed at `agent-run` rather than held open here.
    if (wait) return NextResponse.json(await runPhysicsCheck(projectId, asked), { headers: { "Cache-Control": "no-store" } });
    await startPhysicsCheck(projectId, asked);
    return NextResponse.json({ started: true }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}