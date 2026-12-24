import { NextResponse } from "next/server";
import { getAgentRun, getAgentRunResult, stopAgentRun } from "@/lib/services/agent-runs";
import { singleRenderLabel } from "@/lib/services/generation-busy";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/**
 * What a screen polls to see work it may not have started: the agent running
 * for this project and where it has got to, and any one-scene render.
 */
export async function GET(_request: Request, props: Params) {
  const { projectId } = await props.params;
  try {
    return NextResponse.json(
      { run: getAgentRun(projectId), last: getAgentRunResult(projectId), render: singleRenderLabel(projectId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Ask the run to finish early, keeping what it has done. */
export async function DELETE(_request: Request, props: Params) {
  const { projectId } = await props.params;
  try {
    return NextResponse.json({ stopping: stopAgentRun(projectId), run: getAgentRun(projectId) });
  } catch (err) {
    return toErrorResponse(err);
  }
}