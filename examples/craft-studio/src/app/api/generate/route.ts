import { AuthError, getAccessToken, getConnectionStatus } from "@/lib/auth";
import { CraftError, createCraftJob, isAspectRatio } from "@/lib/craft";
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
    { error: "Could not start image generation.", code: "canva_unavailable" },
    { status: 502, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET() {
  const status = await getConnectionStatus();
  return NextResponse.json(
    { ...status, model: "craft_v1_2k" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      prompt?: unknown;
      aspectRatio?: unknown;
    };
    if (typeof body.prompt !== "string" || typeof body.aspectRatio !== "string") {
      return NextResponse.json(
        { error: "Send a prompt and an aspect ratio.", code: "invalid_request" },
        { status: 400 },
      );
    }
    if (!isAspectRatio(body.aspectRatio)) {
      return NextResponse.json(
        {
          error: "Choose one of the aspect ratios this endpoint accepts.",
          code: "invalid_aspect_ratio",
        },
        { status: 400 },
      );
    }

    const created = await createCraftJob(await getAccessToken(), {
      prompt: body.prompt,
      aspectRatio: body.aspectRatio,
    });
    return NextResponse.json(created);
  } catch (error) {
    return errorResponse(error);
  }
}
