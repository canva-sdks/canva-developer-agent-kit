import {
  AuthError,
  appHome,
  completeOAuth,
  getOAuthConfig,
  readSessionId,
} from "@/lib/auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let redirectUri: string;
  try {
    redirectUri = getOAuthConfig().redirectUri;
  } catch {
    return new NextResponse("Canva sign-in is not configured.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const url = new URL(request.url);
  if (url.searchParams.get("error")) {
    return NextResponse.redirect(appHome(redirectUri, "cancelled"));
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const sessionId = await readSessionId();
  if (!code || !state || !sessionId) {
    return NextResponse.redirect(appHome(redirectUri, "error"));
  }

  try {
    await completeOAuth(sessionId, state, code);
    return NextResponse.redirect(appHome(redirectUri, "connected"));
  } catch (error) {
    const status = error instanceof AuthError ? error.code : "error";
    const home = appHome(redirectUri, status === "canva_oauth_state_invalid" ? "error" : "error");
    return NextResponse.redirect(home);
  }
}
