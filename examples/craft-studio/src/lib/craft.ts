/**
 * Canva image generation, pinned to CRAFT.
 *
 * POST {endpoint} with prompt, aspect_ratio, model: "craft_v1_2k", idempotency_key.
 * GET  {endpoint}/{jobId} until job.status is success or failed.
 * Read job.result.image.url. The URL is valid for 24 hours.
 *
 * Docs: https://www.canva.dev/docs/apps/rest-apis/reference/generations/create-image-generation-job/
 */

export const CRAFT_MODEL = "craft_v1_2k" as const;

export const DEFAULT_IMAGE_GENERATIONS_URL =
  "https://api.canva.com/rest/v1/image-generations";

export const ASPECT_RATIOS = [
  { id: "square", label: "1:1", hint: "Square" },
  { id: "landscape", label: "16:9", hint: "Landscape" },
  { id: "portrait", label: "9:16", hint: "Portrait" },
  { id: "landscape_3_2", label: "3:2", hint: "Photo" },
  { id: "portrait_2_3", label: "2:3", hint: "Poster" },
  { id: "portrait_4_5", label: "4:5", hint: "Feed" },
] as const;

export type AspectRatio = (typeof ASPECT_RATIOS)[number]["id"];

export type GeneratedImage = {
  url: string;
  width?: number;
  height?: number;
  assetId?: string;
};

export type CraftRequestBody = {
  prompt: string;
  aspect_ratio: AspectRatio;
  model: typeof CRAFT_MODEL;
  idempotency_key: string;
  asset_upload: {
    type: "upload";
    asset_name: string;
  };
};

export type CraftJob = {
  id: string;
  status: "in_progress" | "success" | "failed";
  image: GeneratedImage | null;
  error: { code: string; message: string } | null;
};

export class CraftError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "CraftError";
  }
}

const ASPECT_IDS = new Set<string>(ASPECT_RATIOS.map((ratio) => ratio.id));

export function isAspectRatio(value: string): value is AspectRatio {
  return ASPECT_IDS.has(value);
}

export function isJobId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function imageGenerationsEndpoint(): string {
  const raw = process.env.IMAGE_GEN_URL?.trim() || DEFAULT_IMAGE_GENERATIONS_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CraftError(
      "IMAGE_GEN_URL is not a valid URL.",
      500,
      "invalid_endpoint",
    );
  }
  const allowed =
    url.protocol === "https:" &&
    (url.hostname === "api.canva.com" || url.hostname.endsWith(".canva.com"));
  if (!allowed) {
    throw new CraftError(
      "IMAGE_GEN_URL must be an https Canva API host.",
      500,
      "invalid_endpoint",
    );
  }
  return url.toString().replace(/\/$/, "");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function errorFromBody(body: Record<string, unknown> | null, status: number): CraftError {
  const nested = asRecord(body?.error);
  const code =
    asString(nested?.code) ?? asString(body?.code) ?? "canva_error";
  const message =
    asString(nested?.message) ??
    asString(body?.message) ??
    fallbackMessage(status, code);
  const httpStatus = status >= 400 && status < 500 ? status : 502;
  return new CraftError(message, httpStatus, code);
}

function fallbackMessage(status: number, code: string): string {
  if (status === 401 || code === "invalid_access_token" || code === "revoked_access_token") {
    return "Canva rejected the signed-in user. Disconnect, then connect Canva again.";
  }
  if (status === 403 || code === "missing_scope" || code === "permission_denied") {
    return "This connection is missing a scope. Enable asset:read, asset:write, and design:content:write on the integration, then disconnect and connect again.";
  }
  if (code === "credit_quota_exceeded" || code === "credit_quota_cooldown") {
    return "This Canva account has used its AI credit allowance.";
  }
  if (status === 429) return "Canva rate-limited this request. Wait a moment and try again.";
  return `Canva returned HTTP ${status}.`;
}

export async function canvaFetch(
  token: string,
  url: string,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (error instanceof CraftError) throw error;
    throw new CraftError(
      "Canva did not respond. Try again in a moment.",
      502,
      "canva_unavailable",
    );
  }

  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const body = asRecord(parsed);
  if (!response.ok) throw errorFromBody(body, response.status);
  if (!body) {
    throw new CraftError("Canva returned an empty response.", 502, "invalid_canva_response");
  }
  return body;
}

export function parseJob(body: Record<string, unknown>): CraftJob {
  const job = asRecord(body.job);
  const id = asString(job?.id);
  const status = job?.status;
  if (!id || (status !== "in_progress" && status !== "success" && status !== "failed")) {
    throw new CraftError(
      "Canva returned an image job the app could not read.",
      502,
      "invalid_canva_response",
    );
  }

  const result = asRecord(job?.result);
  const image = asRecord(result?.image);
  const url = asString(image?.url);
  const asset = asRecord(image?.asset);
  const assetId = asString(asset?.id);
  const error = asRecord(job?.error);

  return {
    id,
    status,
    image: url
      ? {
          url,
          width: typeof image?.width === "number" ? image.width : undefined,
          height: typeof image?.height === "number" ? image.height : undefined,
          assetId: assetId ?? undefined,
        }
      : null,
    error: error
      ? {
          code: asString(error.code) ?? "generation_failed",
          message: asString(error.message) ?? jobErrorMessage(asString(error.code)),
        }
      : null,
  };
}

function assetName(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  const clipped = compact.length > 240 ? `${compact.slice(0, 239)}…` : compact;
  return clipped || "CRAFT image";
}

function jobErrorMessage(code: string | null): string {
  switch (code) {
    case "unsafe_input":
      return "Canva’s safety checks rejected this prompt.";
    case "model_not_available":
      return "CRAFT can’t serve this request right now. Retry in a moment. The job is not sent to another model.";
    case "model_retired":
      return "This model has been retired. Check the image generation docs for the current CRAFT model id.";
    case "timeout":
      return "CRAFT did not finish in time. Try the same prompt again.";
    default:
      return "Image generation failed.";
  }
}

export async function createCraftJob(
  token: string,
  input: {
    prompt: string;
    aspectRatio: AspectRatio;
  },
): Promise<{ job: CraftJob; request: CraftRequestBody }> {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 10_000) {
    throw new CraftError(
      "Write a prompt between 1 and 10,000 characters.",
      400,
      "invalid_prompt",
    );
  }

  const request: CraftRequestBody = {
    prompt,
    aspect_ratio: input.aspectRatio,
    model: CRAFT_MODEL,
    idempotency_key: crypto.randomUUID(),
    asset_upload: {
      type: "upload",
      asset_name: assetName(prompt),
    },
  };

  const body = await canvaFetch(token, imageGenerationsEndpoint(), {
    method: "POST",
    body: JSON.stringify(request),
  });

  return { job: parseJob(body), request };
}

export async function getCraftJob(token: string, jobId: string): Promise<CraftJob> {
  if (!isJobId(jobId)) {
    throw new CraftError("That job id is not valid.", 400, "invalid_job");
  }
  const body = await canvaFetch(
    token,
    `${imageGenerationsEndpoint()}/${encodeURIComponent(jobId)}`,
  );
  const job = parseJob(body);
  if (job.status === "failed" && !job.error) {
    job.error = { code: "generation_failed", message: "Image generation failed." };
  }
  if (job.status === "success" && !job.image) {
    throw new CraftError(
      "CRAFT finished without an image URL.",
      502,
      "invalid_canva_response",
    );
  }
  return job;
}
