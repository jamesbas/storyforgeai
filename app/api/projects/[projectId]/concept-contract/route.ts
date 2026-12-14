import { NextResponse } from "next/server";
import { saveConceptContract } from "@/lib/services/concept-contract-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/** Save the review panel's edits; `approve` decides whether the agents follow them. */
export async function PUT(request: Request, props: Params) {
  const params = await props.params;
  try {
    const body = await request.json();
    const record = await saveConceptContract(params.projectId, body);
    return NextResponse.json(record);
  } catch (err) {
    return toErrorResponse(err);
  }
}
