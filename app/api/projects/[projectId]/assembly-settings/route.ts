import { NextResponse } from "next/server";
import { updateAssemblySettings } from "@/lib/services/assembly-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/**
 * Save clip trims and the loudness setting. Body: any of `{ clipTrim,
 * sceneTrims, loudnessNormalize }`; `sceneTrims` replaces the whole map.
 */
export async function PATCH(request: Request, props: Params) {
  const params = await props.params;
  try {
    const body = await request.json().catch(() => ({}));
    const record = await updateAssemblySettings(params.projectId, body);
    return NextResponse.json(record);
  } catch (err) {
    return toErrorResponse(err);
  }
}
