import { NextResponse } from "next/server";
import { listAcceleratorProfiles } from "@/lib/services/wangp-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ modelType: string }> };

/** The accelerator profiles WanGP offers for one model. */
export async function GET(_request: Request, props: Params) {
  const params = await props.params;
  try {
    const profiles = await listAcceleratorProfiles(params.modelType);
    return NextResponse.json({ profiles });
  } catch (err) {
    return toErrorResponse(err);
  }
}
