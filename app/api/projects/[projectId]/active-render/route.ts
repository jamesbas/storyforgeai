import { NextResponse } from "next/server";
import { getActiveRender } from "@/lib/services/active-render";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ projectId: string }> };

/** The image job this project is rendering now, or null. Polled while one may be. */
export async function GET(_request: Request, props: Params) {
  const { projectId } = await props.params;
  return NextResponse.json(
    { render: getActiveRender(projectId) },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}