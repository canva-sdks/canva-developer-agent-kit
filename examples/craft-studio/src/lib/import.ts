/**
 * Turn a generated image into an editable Canva design.
 *
 * The import endpoint only accepts an asset id. New CRAFT jobs save that
 * asset with asset_upload. An older result that only has a download URL is
 * uploaded first, then imported.
 *
 * POST /v1/image-to-design-imports
 * GET  /v1/image-to-design-imports/{jobId}
 * Read job.result.design.urls.edit_url.
 *
 * Docs: https://www.canva.dev/docs/apps/rest-apis/reference/design-imports/create-image-to-design-import-job/
 */

import { canvaFetch, CraftError, imageGenerationsEndpoint } from "@/lib/craft";

export type ImportJob = {
  id: string;
  status: "in_progress" | "success" | "failed";
  editUrl: string | null;
  designId: string | null;
  error: { code: string; message: string } | null;
};

const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/;

function apiUrl(path: string): string {
  const endpoint = new URL(imageGenerationsEndpoint());
  return `${endpoint.origin}/rest/v1${path}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function designTitle(prompt: string): string {
  const compact = prompt.replace(/\s+/g, " ").trim();
  if (!compact) return "CRAFT image";
  return compact.length > 255 ? `${compact.slice(0, 254)}…` : compact;
}

function canvaFileUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CraftError("That image URL is not valid.", 400, "invalid_image_url");
  }
  const allowed =
    url.protocol === "https:" &&
    (url.hostname === "canva.com" || url.hostname.endsWith(".canva.com"));
  if (!allowed) {
    throw new CraftError(
      "Edit in Canva only accepts the download URL from the CRAFT job.",
      400,
      "invalid_image_url",
    );
  }
  return url.toString();
}

function editUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const allowed =
      url.protocol === "https:" &&
      (url.hostname === "www.canva.com" || url.hostname === "www.canva.cn");
    return allowed ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseStatus(value: unknown): ImportJob["status"] | null {
  return value === "in_progress" || value === "success" || value === "failed" ? value : null;
}

function importErrorMessage(code: string | null): string {
  switch (code) {
    case "bad_input":
    case "unsupported_asset":
      return "Canva can’t turn this file into an editable design.";
    case "moderation_error":
      return "Canva’s safety checks rejected this image.";
    case "quota_exceeded":
    case "credit_quota_exceeded":
      return "This Canva account has used its AI credit allowance.";
    case "design_creation_throttled":
      return "Canva is limiting new designs right now. Try again in a moment.";
    case "asset_not_found":
      return "Canva could not find that uploaded image. Generate again, then edit.";
    default:
      return "Canva could not create an editable design.";
  }
}

function parseImportJob(body: Record<string, unknown>): ImportJob {
  const job = asRecord(body.job);
  const id = asString(job?.id);
  const status = parseStatus(job?.status);
  if (!id || !status) {
    throw new CraftError(
      "Canva returned an import job the app could not read.",
      502,
      "invalid_canva_response",
    );
  }
  const result = asRecord(job?.result);
  const design = asRecord(result?.design);
  const urls = asRecord(design?.urls);
  const error = asRecord(job?.error);
  return {
    id,
    status,
    editUrl: editUrl(asString(urls?.edit_url)),
    designId: asString(design?.id),
    error: error
      ? {
          code: asString(error.code) ?? "import_failed",
          message: asString(error.message) ?? importErrorMessage(asString(error.code)),
        }
      : null,
  };
}

async function uploadDownloadUrl(token: string, imageUrl: string, name: string): Promise<string> {
  const created = await canvaFetch(token, apiUrl("/url-asset-uploads"), {
    method: "POST",
    body: JSON.stringify({ name, url: canvaFileUrl(imageUrl) }),
  });
  const started = parseUpload(created);
  if (started.status === "success" && started.assetId) return started.assetId;
  if (started.status === "failed") {
    throw new CraftError(
      started.message ?? "Canva could not save this image to your uploads.",
      502,
      started.code ?? "upload_failed",
    );
  }

  const startedAt = Date.now();
  let wait = 1000;
  while (Date.now() - startedAt < 60_000) {
    await sleep(wait);
    wait = Math.min(wait + 500, 3000);
    const polled = await canvaFetch(
      token,
      apiUrl(`/url-asset-uploads/${encodeURIComponent(started.id)}`),
    );
    const job = parseUpload(polled);
    if (job.status === "success" && job.assetId) return job.assetId;
    if (job.status === "failed") {
      throw new CraftError(
        job.message ?? "Canva could not save this image to your uploads.",
        502,
        job.code ?? "upload_failed",
      );
    }
  }
  throw new CraftError(
    "Saving the image to Canva took too long. Try Edit in Canva again.",
    504,
    "upload_timeout",
  );
}

function parseUpload(body: Record<string, unknown>): {
  id: string;
  status: "in_progress" | "success" | "failed";
  assetId: string | null;
  code: string | null;
  message: string | null;
} {
  const job = asRecord(body.job);
  const id = asString(job?.id);
  const status = parseStatus(job?.status);
  if (!id || !status) {
    throw new CraftError(
      "Canva returned an upload job the app could not read.",
      502,
      "invalid_canva_response",
    );
  }
  const asset = asRecord(job?.asset);
  const error = asRecord(job?.error);
  return {
    id,
    status,
    assetId: asString(asset?.id),
    code: asString(error?.code),
    message: asString(error?.message),
  };
}

export async function createImageToDesignJob(
  token: string,
  input: { assetId?: string; imageUrl?: string; title: string },
): Promise<ImportJob> {
  const title = input.title.trim();
  if (!title || title.length > 255) {
    throw new CraftError("The design title must be 1 to 255 characters.", 400, "invalid_title");
  }

  let assetId = input.assetId?.trim() ?? "";
  if (assetId && !ASSET_ID.test(assetId)) {
    throw new CraftError("That asset id is not valid.", 400, "invalid_asset");
  }
  if (!assetId) {
    if (!input.imageUrl) {
      throw new CraftError("Generate an image before editing it in Canva.", 400, "missing_image");
    }
    assetId = await uploadDownloadUrl(token, input.imageUrl, title);
  }

  const body = await canvaFetch(token, apiUrl("/image-to-design-imports"), {
    method: "POST",
    body: JSON.stringify({
      image: { asset_id: assetId },
      title,
    }),
  });
  const job = parseImportJob(body);
  if (job.status === "failed" && !job.error) {
    job.error = { code: "import_failed", message: "Canva could not create an editable design." };
  }
  if (job.status === "success" && !job.editUrl) {
    throw new CraftError(
      "Canva created a design without an edit link.",
      502,
      "invalid_canva_response",
    );
  }
  return job;
}

export async function getImageToDesignJob(token: string, jobId: string): Promise<ImportJob> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) {
    throw new CraftError("That import job id is not valid.", 400, "invalid_job");
  }
  const body = await canvaFetch(
    token,
    apiUrl(`/image-to-design-imports/${encodeURIComponent(jobId)}`),
  );
  const job = parseImportJob(body);
  if (job.status === "failed" && !job.error) {
    job.error = { code: "import_failed", message: "Canva could not create an editable design." };
  }
  if (job.status === "success" && !job.editUrl) {
    throw new CraftError(
      "Canva created a design without an edit link.",
      502,
      "invalid_canva_response",
    );
  }
  return job;
}
