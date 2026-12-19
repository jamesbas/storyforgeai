import { NextResponse } from "next/server";
import { toErrorResponse } from "@/lib/http";
import { assertManualRunAllowed } from "@/lib/services/generation-busy";
import { previewCardRewrite } from "@/lib/services/card-feedback-service";

export const dynamic = "force-dynamic";

/**
 * Fresh cards for the picked scenes from the Storyboard Agent. Nothing is saved:
 * the preview is accepted through PUT /feedback/cards with `rewritten: true`.
 */
export async function POST(
  request: Request,
  props: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await props.params;
  try {
    assertManualRunAllowed("cards/rewrite");
    return NextResponse.json(await previewCardRewrite(projectId, await request.json()), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
