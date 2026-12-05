import { NextResponse } from "next/server";
import { detectClipFreezes } from "@/lib/services/assembly-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/**
 * Scan scene clips for held frames at their head and tail and suggest trims.
 * Body: `{ sensitivity?: "strict" | "normal" | "loose", sceneIds?: string[] }`.
 * Read-only: suggestions are returned, never saved.
 */
export async function POST(request: Request, props: Params) {
  const params = await props.params;
  try {
    const body = await request.json().catch(() => ({}));
    const reports = await detectClipFreezes(params.projectId, body);
    return NextResponse.json({ reports }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
