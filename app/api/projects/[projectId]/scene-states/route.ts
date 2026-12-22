import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { readAllSceneStates } from "@/lib/services/scene-state-service";

export const dynamic = "force-dynamic";

/** Read every scene card whose physical state is missing or out of date. Prompts are not touched. */
export async function POST(_request: Request, props: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("scene-states");
    return NextResponse.json(await readAllSceneStates(projectId), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}