import { NextResponse } from "next/server";
import { suggestRequirementOptions } from "@/lib/services/concept-contract-service";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/** Suggest ready-made requirements for what the concept leaves open. */
export async function POST(request: Request, props: Params) {
  const params = await props.params;
  try {
    assertManualRunAllowed("concept-contract-suggest");
    const body: unknown = await request.json().catch(() => ({}));
    const record = await suggestRequirementOptions(params.projectId, body);
    return NextResponse.json(record);
  } catch (err) {
    return toErrorResponse(err);
  }
}
