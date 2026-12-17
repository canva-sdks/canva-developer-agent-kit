import {
  AuthError,
  authorizationUrl,
  createOAuthChallenge,
  SESSION_COOKIE,
  sessionCookieOptions,
  storeOAuthAttempt,
  getOAuthConfig,
} from "@/lib/auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { redirectUri } = getOAuthConfig();
    const { sessionId, state, verifier, challenge } = createOAuthChallenge();
    await storeOAuthAttempt(sessionId, state, verifier);
    const response = NextResponse.redirect(authorizationUrl(challenge, state));
    response.cookies.set(SESSION_COOKIE, sessionId, sessionCookieOptions(redirectUri));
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
      { error: "Could not start Canva sign-in.", code: "canva_oauth_start_failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
