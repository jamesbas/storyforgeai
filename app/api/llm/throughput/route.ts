import { NextResponse } from "next/server";
import { getLlmThroughput } from "@/lib/services/llm-runtime-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

/** How fast the planning model is writing right now, for the meter beside a running agent. */
export async function GET() {
  try {
    return NextResponse.json(await getLlmThroughput(), {
      headers: { "cache-control": "no-store, max-age=0" },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
