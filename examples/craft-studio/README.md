# CRAFT Studio

A small demo that generates one image with Canva CRAFT through the image generations API.

The model is pinned to `craft_v1_2k`. Canva does not fall back to another model when a model is pinned. If CRAFT cannot serve the request, the job fails with `model_not_available`.

This API is in preview. Public apps that call preview APIs do not pass Canva’s app review.

> **App type: Public or private apps**
>
> This example acts on behalf of a signed-in user using the **OAuth authorization code flow** with PKCE. It is **not** a **Service app**: it does not act on behalf of the app itself using the OAuth client credentials flow.

## Run locally

```bash
cd examples/craft-studio
cp .env.example .env.local
npm install
npm run dev
```

Put the integration’s client ID and client secret in `.env.local`, plus a `SESSION_SECRET`. The integration needs the `asset:read`, `asset:write`, and `design:content:write` scopes, which are set in the developer portal. The signed-in user needs the `image_generation` and `image_to_design_imports` capabilities, which are controlled by the end users plan and user settings. Register this redirect URL exactly:

`http://127.0.0.1:3000/api/auth/callback`

Canva allows `http://127.0.0.1` for local development. It does not allow `localhost`. Open the app at [http://127.0.0.1:3000](http://127.0.0.1:3000), then choose **Connect Canva**. Restart the dev server after changing `.env.local`.

The app signs the user in with the Authorization Code flow and PKCE. The client secret and the user’s tokens stay on the server. Generate uses that user’s access token.

## What the app calls

`src/lib/auth.ts` signs the user in. `src/lib/craft.ts` generates the image.

1. The browser opens `GET /api/auth/start`, which redirects to `https://www.canva.com/api/oauth/authorize` with PKCE and `scope=asset:read asset:write design:content:write`
2. Canva returns to `GET /api/auth/callback`, and the server exchanges the code at `POST /v1/oauth/token` with the client ID and secret
3. `POST https://api.canva.com/rest/v1/image-generations` with the user access token, `prompt`, `aspect_ratio`, `model: "craft_v1_2k"`, `idempotency_key`, and `asset_upload.type: "upload"`
4. While `job.status` is `in_progress`, the browser polls `GET /v1/image-generations/{jobId}` through `/api/generate/{jobId}`
5. On `success`, the page shows `job.result.image.url`. The saved upload is `job.result.image.asset.id`
6. **Edit in Canva** calls `POST /v1/image-to-design-imports` with that asset id, polls `GET /v1/image-to-design-imports/{jobId}`, and opens `job.result.design.urls.edit_url`

The download URL is valid for 24 hours. New jobs also save the image into the user’s uploads so Edit in Canva can pass that asset id to the import. An image that was generated without an asset id is uploaded from its download URL first. The import uses Magic Layers and spends AI credits. The edit link is valid for 30 days.

`aspect_ratio` is one of `square`, `landscape`, `portrait`, `landscape_3_2`, `portrait_2_3`, or `portrait_4_5`. CRAFT supports every ratio the endpoint offers. Output pixels depend on the model and come back as `width` and `height`.

CRAFT plans before it renders, so a job often takes about a minute. The page polls with a short backoff for up to two and a half minutes. Starting a job spends the user’s AI credits. The create route is limited to 20 requests per minute per user.

## Errors you will see

| Code | What it means |
|---|---|
| `canva_not_configured` | Client ID, client secret, or session secret is missing, or the redirect URL is invalid |
| `canva_auth_required` | Nobody is signed in |
| `invalid_access_token` | The user token was rejected. Disconnect and connect again |
| `missing_scope` / `permission_denied` | The token cannot generate or import. Disconnect, enable the scopes, and connect again |
| `credit_quota_exceeded` | The account is out of AI credits |
| `unsafe_input` | Safety checks rejected the prompt |
| `model_not_available` | CRAFT could not take this job. Retry later, still pinned to CRAFT |
| `timeout` | Generation did not finish in Canva’s time limit |

Set `IMAGE_GEN_URL` only if you need a different `https://*.canva.com` host. The default is the public image-generations endpoint.

## Docs

- [Authentication](https://www.canva.dev/docs/apps/rest-apis/authentication/)
- [Create image generation job](https://www.canva.dev/docs/apps/rest-apis/reference/generations/create-image-generation-job/)
- [Create image-to-design import job](https://www.canva.dev/docs/apps/rest-apis/reference/design-imports/create-image-to-design-import-job/)
- [Introducing Canva Craft](https://www.canva.com/newsroom/news/canva-craft/)
