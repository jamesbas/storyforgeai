import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { cancelFixRun, dismissFixRun, getFixRun, startFixRun } from "@/lib/services/scene-check-fix-run";

export const dynamic = "force-dynamic";

const noStore = { headers: { "Cache-Control": "no-store" } };

/**
 * Fix the picked findings across scenes without a review of each, then render
 * again the keyframes they changed. Returns at once; progress comes with the
 * scene checks.
 */
export async function POST(request: Request, props: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("scene-checks/fix-all");
    const run = await startFixRun(projectId, await request.json());
    return NextResponse.json({ fixRun: run }, { status: 202, ...noStore });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Cancel a run in progress, or clear the summary of one that has finished. */
export async function DELETE(_request: Request, props: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await props.params;
  try {
    const run = getFixRun(projectId);
    if (run?.state === "fixing" || run?.state === "rendering") cancelFixRun(projectId);
    else dismissFixRun(projectId);
    return NextResponse.json({ fixRun: getFixRun(projectId) ?? null }, noStore);
  } catch (err) {
    return toErrorResponse(err);
  }
}
