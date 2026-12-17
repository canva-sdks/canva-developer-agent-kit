# AGENTS.md

## Project purpose

CRAFT Studio is a Next.js demo that generates one image with Canva’s CRAFT model through the image generations REST API. The model stays pinned to `craft_v1_2k`.

## Architecture

- `src/components/CraftStudio.tsx` is the prompt, aspect-ratio, and polling UI.
- `src/lib/auth.ts` runs Authorization Code + PKCE and stores encrypted user tokens.
- `src/app/api/auth/start/route.ts` and `src/app/api/auth/callback/route.ts` are the OAuth redirect.
- `src/app/api/generate/route.ts` creates a job.
- `src/app/api/generate/[jobId]/route.ts` reads one poll of that job.
- `src/lib/import.ts` calls image-to-design import with the signed-in user's token.
- `src/app/api/import/route.ts` starts that job. `src/app/api/import/[jobId]/route.ts` reads one poll.
- `src/lib/craft.ts` calls image generation with the signed-in user's token. New jobs set `asset_upload.type` to `upload` so the import has an asset id.

The browser never sees the client secret or the user access token. `CANVA_CLIENT_ID`, `CANVA_CLIENT_SECRET`, and `SESSION_SECRET` live in `.env.local`. Encrypted tokens live in gitignored `.data/`.

Sign-in is the Authorization Code flow with PKCE. `GET /api/auth/start` sends the user to Canva. `GET /api/auth/callback` exchanges the code. Generation and import call Canva with that user’s bearer token. The scopes are `asset:read`, `asset:write`, and `design:content:write`.

## API contract

Follow the current Create image generation job reference. Do not invent fields.

Create body:

- `prompt`
- `aspect_ratio`: `square`, `landscape`, `portrait`, `landscape_3_2`, `portrait_2_3`, `portrait_4_5`
- `model`: `craft_v1_2k`
- `idempotency_key`
- `asset_upload`: `{ "type": "upload", "asset_name": "..." }`

Then poll `GET /v1/image-generations/{jobId}` until `job.status` is `success` or `failed`. Read `job.result.image.url` and, when present, `job.result.image.asset.id`.

Edit in Canva calls `POST /v1/image-to-design-imports` with `{ image: { asset_id }, title }`, then polls until success and opens `job.result.design.urls.edit_url`. If a finished image has no asset id, upload the download URL with `POST /v1/url-asset-uploads` first.

CRAFT jobs often take about a minute. Poll with backoff. A pinned model is never silently replaced. `model_not_available` means retry later or drop the pin on purpose. This demo keeps the pin.

Do not send `count`. It is not part of this endpoint.

## Definition of done

1. Generate sends `model: "craft_v1_2k"`.
2. The page shows the image URL from a successful job, or a specific error.
3. The client secret and user tokens stay server-side and out of git.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
