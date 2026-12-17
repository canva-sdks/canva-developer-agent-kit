/**
 * Canva user OAuth: Authorization Code with PKCE (S256).
 *
 * The browser only holds an opaque session cookie. The client secret, code
 * verifier, and tokens stay on the server. Image generation then uses the
 * signed-in user's access token.
 *
 * Docs: https://www.canva.dev/docs/apps/rest-apis/authentication/
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";

const AUTHORIZE_URL = "https://www.canva.com/api/oauth/authorize";
const TOKEN_URL = "https://api.canva.com/rest/v1/oauth/token";
const REVOKE_URL = "https://api.canva.com/rest/v1/oauth/revoke";

export const SESSION_COOKIE = "craft_session";
export const CANVA_SCOPES = "asset:read asset:write design:content:write";
export const DEFAULT_REDIRECT_URI = "http://127.0.0.1:3000/api/auth/callback";

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

type SessionRecord = {
  stateHash: string | null;
  encryptedVerifier: string | null;
  stateExpiresAt: number | null;
  encryptedAccessToken: string | null;
  encryptedRefreshToken: string | null;
  accessTokenExpiresAt: number | null;
};

type TokenResult = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
};

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 401,
    readonly code = "canva_auth_required",
  ) {
    super(message);
    this.name = "AuthError";
  }
}

const refreshJobs = new Map<string, Promise<string>>();
let writeQueue: Promise<unknown> = Promise.resolve();

export function getOAuthConfig() {
  const clientId = process.env.CANVA_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.CANVA_CLIENT_SECRET?.trim() ?? "";
  const sessionSecret = process.env.SESSION_SECRET?.trim() ?? "";
  const redirectUri = (process.env.CANVA_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI).replace(
    /\/$/,
    "",
  );

  if (!clientId || !clientSecret || !sessionSecret) {
    throw new AuthError(
      "Add CANVA_CLIENT_ID, CANVA_CLIENT_SECRET, and SESSION_SECRET to .env.local, then restart the dev server.",
      503,
      "canva_not_configured",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new AuthError(
      "CANVA_REDIRECT_URI is not a valid URL.",
      503,
      "canva_not_configured",
    );
  }

  const localHttp = parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !localHttp) {
    throw new AuthError(
      "CANVA_REDIRECT_URI must be https, or http://127.0.0.1 for local development. Canva does not accept localhost.",
      503,
      "canva_not_configured",
    );
  }

  return { clientId, clientSecret, sessionSecret, redirectUri };
}

export function isOAuthConfigured(): boolean {
  try {
    getOAuthConfig();
    return true;
  } catch {
    return false;
  }
}

export function sessionCookieOptions(redirectUri: string) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: new URL(redirectUri).protocol === "https:",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function createOAuthChallenge() {
  const sessionId = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { sessionId, state, verifier, challenge };
}

export function authorizationUrl(challenge: string, state: string): string {
  const { clientId, redirectUri } = getOAuthConfig();
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", CANVA_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "s256");
  return url.toString();
}

function encryptionKey(): Buffer {
  const { sessionSecret } = getOAuthConfig();
  return createHash("sha256").update(`craft-studio:${sessionSecret}`).digest();
}

function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

function decrypt(value: string): string {
  const [encodedIv, encodedTag, encodedCiphertext] = value.split(".");
  if (!encodedIv || !encodedTag || !encodedCiphertext) {
    throw new AuthError(
      "Stored Canva session data could not be read. Connect Canva again.",
      401,
      "canva_session_invalid",
    );
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(),
      Buffer.from(encodedIv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new AuthError(
      "Stored Canva session data could not be decrypted. Connect Canva again.",
      401,
      "canva_session_invalid",
    );
  }
}

function hashOpaque(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function storePath(): string {
  return path.join(process.cwd(), ".data", "sessions.json");
}

function emptySession(): SessionRecord {
  return {
    stateHash: null,
    encryptedVerifier: null,
    stateExpiresAt: null,
    encryptedAccessToken: null,
    encryptedRefreshToken: null,
    accessTokenExpiresAt: null,
  };
}

async function withStore<T>(fn: (store: Record<string, SessionRecord>) => Promise<T> | T): Promise<T> {
  const run = writeQueue.then(async () => {
    const file = storePath();
    await mkdir(path.dirname(file), { recursive: true });
    let store: Record<string, SessionRecord> = {};
    try {
      const raw = await readFile(file, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        store = parsed as Record<string, SessionRecord>;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw new AuthError(
          "The local session store could not be read.",
          500,
          "session_store_unreadable",
        );
      }
    }

    const result = await fn(store);
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(store), { mode: 0o600 });
    await rename(temp, file);
    return result;
  });
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function readSessionId(): Promise<string | undefined> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  return value && value.length >= 40 ? value : undefined;
}

export async function storeOAuthAttempt(
  sessionId: string,
  state: string,
  verifier: string,
): Promise<void> {
  const sessionHash = hashOpaque(sessionId);
  await withStore((store) => {
    const current = store[sessionHash] ?? emptySession();
    store[sessionHash] = {
      ...current,
      stateHash: hashOpaque(state),
      encryptedVerifier: encrypt(verifier),
      stateExpiresAt: Date.now() + STATE_TTL_MS,
    };
  });
}

function hashesMatch(expectedHex: string, providedHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const provided = Buffer.from(providedHex, "hex");
  if (expected.length === 0 || expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

export async function completeOAuth(
  sessionId: string,
  state: string,
  code: string,
): Promise<void> {
  const sessionHash = hashOpaque(sessionId);
  const providedHash = hashOpaque(state);
  const verifier = await withStore((store) => {
    const session = store[sessionHash];
    const fresh =
      session?.stateHash &&
      session.encryptedVerifier &&
      session.stateExpiresAt &&
      session.stateExpiresAt > Date.now() &&
      hashesMatch(session.stateHash, providedHash);
    if (!session || !fresh || !session.encryptedVerifier) {
      throw new AuthError(
        "The Canva authorization expired or could not be verified. Connect again.",
        400,
        "canva_oauth_state_invalid",
      );
    }
    const value = decrypt(session.encryptedVerifier);
    session.stateHash = null;
    session.encryptedVerifier = null;
    session.stateExpiresAt = null;
    return value;
  });

  const { redirectUri } = getOAuthConfig();
  const token = await requestToken(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  );
  if (!token.refreshToken) {
    throw new AuthError(
      "Canva did not return a refresh token.",
      502,
      "invalid_token_response",
    );
  }

  await withStore((store) => {
    const session = store[sessionHash] ?? emptySession();
    session.encryptedAccessToken = encrypt(token.accessToken);
    session.encryptedRefreshToken = encrypt(token.refreshToken!);
    session.accessTokenExpiresAt = token.expiresAt;
    store[sessionHash] = session;
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function requestToken(body: URLSearchParams): Promise<TokenResult> {
  const { clientId, clientSecret } = getOAuthConfig();
  const credentials = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AuthError("Canva did not respond while signing in.", 502, "canva_unavailable");
  }

  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const payload = asRecord(parsed);
  if (!response.ok || !payload) {
    const nested = asRecord(payload?.error);
    const code =
      asString(nested?.code) ??
      asString(payload?.error) ??
      asString(payload?.code) ??
      "token_request_failed";
    const message =
      asString(payload?.error_description) ??
      asString(nested?.message) ??
      asString(payload?.message) ??
      "Canva rejected the sign-in request.";
    throw new AuthError(
      message,
      response.status >= 400 && response.status < 500 ? response.status : 502,
      code,
    );
  }

  const accessToken = asString(payload.access_token);
  const seconds = payload.expires_in;
  if (!accessToken || typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    throw new AuthError(
      "Canva returned an access token the app could not use.",
      502,
      "invalid_token_response",
    );
  }

  return {
    accessToken,
    refreshToken: asString(payload.refresh_token),
    expiresAt: Date.now() + seconds * 1000,
  };
}

async function refreshAccessToken(sessionHash: string): Promise<string> {
  const encryptedRefreshToken = await withStore((store) => {
    const token = store[sessionHash]?.encryptedRefreshToken;
    if (!token) throw new AuthError("Connect Canva to continue.");
    return token;
  });
  const oldRefreshToken = decrypt(encryptedRefreshToken);

  let token: TokenResult;
  try {
    token = await requestToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: oldRefreshToken,
      }),
    );
  } catch (error) {
    if (error instanceof AuthError && error.code === "invalid_grant") {
      await withStore((store) => {
        const session = store[sessionHash];
        if (session?.encryptedRefreshToken === encryptedRefreshToken) {
          session.encryptedAccessToken = null;
          session.encryptedRefreshToken = null;
          session.accessTokenExpiresAt = null;
        }
      });
      throw new AuthError(
        "Your Canva connection is no longer valid. Connect again.",
        401,
        "canva_reconnect_required",
      );
    }
    throw error;
  }

  const refreshToken = token.refreshToken ?? oldRefreshToken;
  await withStore((store) => {
    const session = store[sessionHash] ?? emptySession();
    session.encryptedAccessToken = encrypt(token.accessToken);
    session.encryptedRefreshToken = encrypt(refreshToken);
    session.accessTokenExpiresAt = token.expiresAt;
    store[sessionHash] = session;
  });
  return token.accessToken;
}

export async function getAccessToken(): Promise<string> {
  const sessionId = await readSessionId();
  if (!sessionId) throw new AuthError("Connect Canva to continue.");
  const sessionHash = hashOpaque(sessionId);

  const fresh = await withStore((store) => {
    const session = store[sessionHash];
    if (!session?.encryptedRefreshToken) return null;
    const usable =
      session.encryptedAccessToken &&
      session.accessTokenExpiresAt &&
      session.accessTokenExpiresAt > Date.now() + 60_000;
    return usable ? decrypt(session.encryptedAccessToken!) : "refresh";
  });

  if (!fresh) throw new AuthError("Connect Canva to continue.");
  if (fresh !== "refresh") return fresh;

  const existing = refreshJobs.get(sessionHash);
  if (existing) return existing;
  const job = refreshAccessToken(sessionHash).finally(() => {
    refreshJobs.delete(sessionHash);
  });
  refreshJobs.set(sessionHash, job);
  return job;
}

export async function getConnectionStatus(): Promise<{
  configured: boolean;
  connected: boolean;
}> {
  if (!isOAuthConfigured()) return { configured: false, connected: false };
  const sessionId = await readSessionId();
  if (!sessionId) return { configured: true, connected: false };
  const connected = await withStore((store) =>
    Boolean(store[hashOpaque(sessionId)]?.encryptedRefreshToken),
  );
  return { configured: true, connected };
}

export async function disconnectSession(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  const sessionHash = hashOpaque(sessionId);
  const encryptedRefreshToken = await withStore((store) => {
    return store[sessionHash]?.encryptedRefreshToken ?? null;
  });

  if (encryptedRefreshToken) {
    const { clientId, clientSecret } = getOAuthConfig();
    const credentials = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");
    const response = await fetch(REVOKE_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ token: decrypt(encryptedRefreshToken) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new AuthError(
        "Canva could not revoke this connection. Try disconnecting again.",
        response.status >= 500 ? 502 : response.status,
        "canva_revoke_failed",
      );
    }
  }

  await withStore((store) => {
    delete store[sessionHash];
  });
  refreshJobs.delete(sessionHash);
}

export function appHome(redirectUri: string, status: string): string {
  const target = new URL("/", redirectUri);
  target.searchParams.set("canva", status);
  return target.toString();
}
