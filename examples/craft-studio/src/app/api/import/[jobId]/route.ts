import { AuthError, getAccessToken } from "@/lib/auth";
import { CraftError } from "@/lib/craft";
import { getImageToDesignJob } from "@/lib/import";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const { jobId } = await context.params;
    const job = await getImageToDesignJob(await getAccessToken(), jobId);
    return NextResponse.json(
      { job },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof CraftError || error instanceof AuthError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { error: "Could not read the import job.", code: "canva_unavailable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
