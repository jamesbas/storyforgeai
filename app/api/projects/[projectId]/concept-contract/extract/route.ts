import { NextResponse } from "next/server";
import { extractConceptContract } from "@/lib/services/concept-contract-service";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/** Read the concept for the facts it must keep, as a draft for the user to review. */
export async function POST(_request: Request, props: Params) {
  const params = await props.params;
  try {
    assertManualRunAllowed("concept-contract-extract");
    const record = await extractConceptContract(params.projectId);
    return NextResponse.json(record);
  } catch (err) {
    return toErrorResponse(err);
  }
}
