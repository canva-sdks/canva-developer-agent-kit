import {
  AuthError,
  disconnectSession,
  getOAuthConfig,
  readSessionId,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "@/lib/auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const { redirectUri } = getOAuthConfig();
    const sessionId = await readSessionId();
    await disconnectSession(sessionId);
    const response = NextResponse.json({ connected: false });
    response.cookies.set(SESSION_COOKIE, "", {
      ...sessionCookieOptions(redirectUri),
      maxAge: 0,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { error: "Could not disconnect Canva.", code: "canva_logout_failed" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
