import { AuthError, getAccessToken } from "@/lib/auth";
import { CraftError } from "@/lib/craft";
import { createImageToDesignJob, designTitle } from "@/lib/import";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(error: unknown) {
  if (error instanceof CraftError || error instanceof AuthError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(
    { error: "Could not start the Canva import.", code: "canva_unavailable" },
    { status: 502, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      assetId?: unknown;
      imageUrl?: unknown;
      title?: unknown;
    };
    const assetId = typeof body.assetId === "string" ? body.assetId : undefined;
    const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl : undefined;
    const title =
      typeof body.title === "string" && body.title.trim()
        ? designTitle(body.title)
        : "";
    if (!title) {
      return NextResponse.json(
        { error: "Send a title for the design.", code: "invalid_title" },
        { status: 400 },
      );
    }

    const job = await createImageToDesignJob(await getAccessToken(), {
      assetId,
      imageUrl,
      title,
    });
    return NextResponse.json(
      { job },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
