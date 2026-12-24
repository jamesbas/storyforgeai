import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/lib/http";
import { removeRenderDetails } from "@/lib/services/media-service";

export const dynamic = "force-dynamic";

/** Forget what one picture was rendered with. `file` names the picture, which is left alone. */
export async function DELETE(request: Request, props: { params: Promise<{ projectId: string; sceneId: string }> }) {
  const { projectId, sceneId } = await props.params;
  try {
    const file = z.string().min(1).parse(new URL(request.url).searchParams.get("file"));
    return NextResponse.json(await removeRenderDetails(projectId, sceneId, file), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}