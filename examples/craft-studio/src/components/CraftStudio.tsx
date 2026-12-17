"use client";

import { BRIEFS } from "@/lib/briefs";
import {
  ASPECT_RATIOS,
  type AspectRatio,
  type CraftJob,
  type CraftRequestBody,
  type GeneratedImage,
} from "@/lib/craft";
import type { ImportJob } from "@/lib/import";
import { useEffect, useRef, useState } from "react";

const FRAME: Record<AspectRatio, string> = {
  square: "1 / 1",
  landscape: "16 / 9",
  portrait: "9 / 16",
  landscape_3_2: "3 / 2",
  portrait_2_3: "2 / 3",
  portrait_4_5: "4 / 5",
};

type Phase = "idle" | "starting" | "rendering" | "done" | "error";

type ApiError = { error?: string; code?: string };

async function readJson<T>(response: Response): Promise<T & ApiError> {
  return (await response.json()) as T & ApiError;
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

export function CraftStudio() {
  const [prompt, setPrompt] = useState(BRIEFS[0].prompt);
  const [aspect, setAspect] = useState<AspectRatio>(BRIEFS[0].aspect);
  const [activeBrief, setActiveBrief] = useState(BRIEFS[0].id);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [connected, setConnected] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<CraftJob | null>(null);
  const [request, setRequest] = useState<CraftRequestBody | null>(null);
  const [image, setImage] = useState<GeneratedImage | null>(null);
  const [editUrl, setEditUrl] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const startedAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/generate")
      .then((response) => response.json())
      .then((body: { configured?: boolean; connected?: boolean }) => {
        if (cancelled) return;
        setConfigured(Boolean(body.configured));
        setConnected(Boolean(body.connected));
      })
      .catch(() => {
        if (!cancelled) setConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const canva = params.get("canva");
    if (!canva) return;
    if (canva === "cancelled") {
      setPhase("error");
      setError("Canva sign-in was cancelled.");
    } else if (canva !== "connected") {
      setPhase("error");
      setError("Canva sign-in did not finish. Connect again.");
    }
    params.delete("canva");
    const next = params.toString();
    window.history.replaceState(null, "", next ? `/?${next}` : "/");
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      importAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (phase !== "starting" && phase !== "rendering" && !importing) return;
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000)));
    }, 250);
    return () => clearInterval(timer);
  }, [phase, importing]);

  function applyBrief(id: string) {
    const brief = BRIEFS.find((item) => item.id === id);
    if (!brief) return;
    setActiveBrief(brief.id);
    setPrompt(brief.prompt);
    setAspect(brief.aspect);
  }

  async function checkJob(jobId: string) {
    setPhase("rendering");
    setError(null);
    startedAt.current = Date.now();
    setElapsed(0);
    try {
      const response = await fetch(`/api/generate/${jobId}`);
      const body = await readJson<{ job?: CraftJob }>(response);
      if (!response.ok || !body.job) {
        throw new Error(body.error || "Could not read the CRAFT job.");
      }
      setJob(body.job);
      if (body.job.status === "success" && body.job.image) {
        setImage(body.job.image);
        setPhase("done");
        return;
      }
      if (body.job.status === "failed") {
        throw new Error(body.job.error?.message || "Image generation failed.");
      }
      setPhase("error");
      setError("CRAFT is still working. Check again in a few seconds.");
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  function stopWaiting() {
    abortRef.current?.abort();
    setPhase("error");
    setError(
      "Stopped waiting. If a job was created, it still uses AI credits and may finish in Canva.",
    );
  }

  async function generate() {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError("Write a prompt first.");
      setPhase("error");
      return;
    }

    abortRef.current?.abort();
    importAbortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    startedAt.current = Date.now();
    setPhase("starting");
    setError(null);
    setImage(null);
    setEditUrl(null);
    setImporting(false);
    setJob(null);
    setRequest(null);
    setElapsed(0);

    try {
      const createdResponse = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: trimmed, aspectRatio: aspect }),
        signal: controller.signal,
      });
      const created = await readJson<{ job?: CraftJob; request?: CraftRequestBody }>(
        createdResponse,
      );
      if (!createdResponse.ok || !created.job || !created.request) {
        if (created.code === "canva_auth_required" || created.code === "canva_reconnect_required") {
          setConnected(false);
        }
        throw new Error(created.error || "Could not start CRAFT.");
      }
      setJob(created.job);
      setRequest(created.request);
      if (created.job.status === "failed") {
        throw new Error(created.job.error?.message || "Image generation failed.");
      }
      if (created.job.status === "success" && created.job.image) {
        setImage(created.job.image);
        setPhase("done");
        return;
      }

      setPhase("rendering");
      const started = Date.now();
      let wait = 2000;
      while (Date.now() - started < 150_000) {
        await sleep(wait, controller.signal);
        wait = Math.min(wait + 750, 5000);
        const polledResponse = await fetch(`/api/generate/${created.job.id}`, {
          signal: controller.signal,
        });
        const polled = await readJson<{ job?: CraftJob }>(polledResponse);
        if (!polledResponse.ok || !polled.job) {
          throw new Error(polled.error || "Could not read the CRAFT job.");
        }
        setJob(polled.job);
        if (polled.job.status === "success" && polled.job.image) {
          setImage(polled.job.image);
          setPhase("done");
          return;
        }
        if (polled.job.status === "failed") {
          throw new Error(polled.job.error?.message || "Image generation failed.");
        }
      }
      throw new Error(
        "Still working after two and a half minutes. CRAFT usually finishes in about a minute — try polling this job again shortly.",
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setPhase("error");
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  async function editInCanva() {
    if (!image) return;
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;
    startedAt.current = Date.now();
    setElapsed(0);
    setImporting(true);
    setError(null);
    setEditUrl(null);
    try {
      const createdResponse = await fetch("/api/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId: image.assetId,
          imageUrl: image.url,
          title: prompt,
        }),
        signal: controller.signal,
      });
      const created = await readJson<{ job?: ImportJob }>(createdResponse);
      if (!createdResponse.ok || !created.job) {
        if (created.code === "canva_auth_required" || created.code === "canva_reconnect_required") {
          setConnected(false);
        }
        throw new Error(created.error || "Could not start the Canva import.");
      }
      let current = created.job;
      const started = Date.now();
      let wait = 1500;
      while (current.status === "in_progress" && Date.now() - started < 150_000) {
        await sleep(wait, controller.signal);
        wait = Math.min(wait + 500, 4000);
        const polledResponse = await fetch(`/api/import/${current.id}`, {
          signal: controller.signal,
        });
        const polled = await readJson<{ job?: ImportJob }>(polledResponse);
        if (!polledResponse.ok || !polled.job) {
          throw new Error(polled.error || "Could not read the import job.");
        }
        current = polled.job;
      }
      if (current.status === "failed") {
        throw new Error(current.error?.message || "Canva could not create an editable design.");
      }
      if (current.status !== "success" || !current.editUrl) {
        throw new Error("The design is still being created. Try Edit in Canva again.");
      }
      setEditUrl(current.editUrl);
      window.open(current.editUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not open the design in Canva.");
    } finally {
      if (importAbortRef.current === controller) setImporting(false);
    }
  }

  async function disconnect() {
    setDisconnecting(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      const body = await readJson<Record<string, never>>(response);
      if (!response.ok) throw new Error(body.error || "Could not disconnect Canva.");
      setConnected(false);
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : "Could not disconnect Canva.");
    } finally {
      setDisconnecting(false);
    }
  }

  const busy = phase === "starting" || phase === "rendering";
  const statusLabel = importing
    ? "Making an editable design"
    : phase === "starting"
      ? "Opening the job"
      : phase === "rendering"
        ? "CRAFT is planning, then rendering"
        : phase === "done"
          ? "Ready"
          : phase === "error"
            ? "Could not finish"
            : "Waiting for a prompt";

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex flex-wrap items-end justify-between gap-4 px-6 py-5 sm:px-10">
        <p className="font-display text-2xl tracking-tight">CRAFT Studio</p>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#1a1814]/45">
            model {request?.model ?? "craft_v1_2k"}
          </p>
          {configured && connected ? (
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={disconnecting}
              className="rounded-full px-3 py-1.5 text-xs font-medium text-[#1a1814]/70 ring-1 ring-[#1a1814]/15 disabled:opacity-50"
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          ) : null}
          {configured && !connected ? (
            <a
              href="/api/auth/start"
              className="rounded-full bg-[#1a1814] px-3 py-1.5 text-xs font-medium text-[#f4f0e8]"
            >
              Connect Canva
            </a>
          ) : null}
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 gap-10 px-6 pb-16 sm:px-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
        <section>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#1a1814]/45">
            Canva image generation
          </p>
          <h1 className="mt-2 font-display text-5xl leading-[0.92] tracking-[-0.03em] sm:text-6xl">
            A prompt in.
            <br />
            A 2K image out.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-[#1a1814]/70">
            This demo pins <span className="font-medium text-[#1a1814]">craft_v1_2k</span> on{" "}
            <span className="font-mono text-[13px]">POST /v1/image-generations</span>, then
            polls the job until Canva returns a download URL. Sign in with Canva first.
            Edit in Canva sends that image to{" "}
            <span className="font-mono text-[13px]">POST /v1/image-to-design-imports</span>{" "}
            and opens the editable design. Starting either job spends the user’s AI credits.
            CRAFT usually takes about a minute.
          </p>

          {configured === false ? (
            <p className="mt-4 rounded-xl bg-[#c44a2a]/10 px-4 py-3 text-sm leading-relaxed text-[#6e2616]">
              Add <span className="font-mono">CANVA_CLIENT_ID</span>,{" "}
              <span className="font-mono">CANVA_CLIENT_SECRET</span>, and{" "}
              <span className="font-mono">SESSION_SECRET</span> to{" "}
              <span className="font-mono">.env.local</span>, then restart the dev server.
              The integration needs the <span className="font-mono">asset:read</span>,{" "}
              <span className="font-mono">asset:write</span>, and{" "}
              <span className="font-mono">design:content:write</span> scopes
              and this redirect URL:{" "}
              <span className="font-mono">http://127.0.0.1:3000/api/auth/callback</span>.
            </p>
          ) : null}

          {configured && !connected ? (
            <p className="mt-4 rounded-xl bg-white/70 px-4 py-3 text-sm leading-relaxed text-[#1a1814]/80 ring-1 ring-[#1a1814]/10">
              Connect Canva to sign in. You’ll approve{" "}
              <span className="font-mono">asset:read</span>,{" "}
              <span className="font-mono">asset:write</span>, and{" "}
              <span className="font-mono">design:content:write</span>. Generation and editing
              run as that user.
            </p>
          ) : null}

          <div className="mt-6 flex flex-wrap gap-2">
            {BRIEFS.map((brief) => {
              const selected = brief.id === activeBrief && prompt === brief.prompt;
              return (
                <button
                  key={brief.id}
                  type="button"
                  onClick={() => applyBrief(brief.id)}
                  className={`rounded-full px-3 py-1.5 text-sm transition ${
                    selected
                      ? "bg-[#1a1814] text-[#f4f0e8]"
                      : "bg-white/70 text-[#1a1814] ring-1 ring-[#1a1814]/10 hover:bg-white"
                  }`}
                >
                  {brief.label}
                </button>
              );
            })}
          </div>

          <label className="mt-5 block">
            <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-[#1a1814]/45">
              Prompt
            </span>
            <textarea
              value={prompt}
              onChange={(event) => {
                setPrompt(event.target.value);
                setActiveBrief("");
              }}
              rows={8}
              maxLength={10000}
              className="mt-2 w-full resize-y rounded-2xl border border-[#1a1814]/10 bg-white px-4 py-3 text-sm leading-relaxed outline-none placeholder:text-[#1a1814]/35 focus:ring-2 focus:ring-[#c44a2a]/40"
            />
          </label>

          <fieldset className="mt-4">
            <legend className="text-[11px] font-medium uppercase tracking-[0.16em] text-[#1a1814]/45">
              Aspect ratio
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {ASPECT_RATIOS.map((ratio) => {
                const selected = ratio.id === aspect;
                return (
                  <label
                    key={ratio.id}
                    className={`cursor-pointer rounded-xl px-3 py-2 text-sm ${
                      selected
                        ? "bg-[#1a1814] text-[#f4f0e8]"
                        : "bg-white/70 text-[#1a1814] ring-1 ring-[#1a1814]/10"
                    }`}
                  >
                    <input
                      type="radio"
                      name="aspect"
                      value={ratio.id}
                      checked={selected}
                      onChange={() => setAspect(ratio.id)}
                      className="sr-only"
                    />
                    <span className="font-medium">{ratio.label}</span>
                    <span className={selected ? "text-[#f4f0e8]/70" : "text-[#1a1814]/50"}>
                      {" "}
                      {ratio.hint}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void generate()}
              disabled={busy || importing || !prompt.trim() || !connected}
              className="rounded-full bg-[#c44a2a] px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Generating…" : "Generate with CRAFT"}
            </button>
            {busy ? (
              <button
                type="button"
                onClick={stopWaiting}
                className="rounded-full px-4 py-2.5 text-sm text-[#1a1814]/70 ring-1 ring-[#1a1814]/15"
              >
                Stop waiting
              </button>
            ) : null}
            {!busy && job?.id && phase !== "done" ? (
              <button
                type="button"
                onClick={() => void checkJob(job.id)}
                className="rounded-full px-4 py-2.5 text-sm text-[#1a1814]/70 ring-1 ring-[#1a1814]/15"
              >
                Check the job
              </button>
            ) : null}
          </div>
        </section>

        <section className="min-w-0 lg:sticky lg:top-6">
          <div className="overflow-hidden rounded-[28px] bg-[#141311] text-[#f4f0e8] shadow-[0_24px_60px_rgba(26,24,20,0.16)]">
            <div className="flex items-center justify-between gap-3 px-5 py-4 text-xs uppercase tracking-[0.16em] text-[#f4f0e8]/55">
              <span aria-live="polite">{statusLabel}</span>
              <span>
                {busy || importing ? `${elapsed}s` : image ? `${image.width ?? "—"}×${image.height ?? "—"}` : "up to 2K"}
              </span>
            </div>
            <div className="px-5 pb-5">
              <div
                className="flex max-h-[68vh] items-center justify-center overflow-hidden rounded-2xl bg-[#221f1c]"
                style={{ aspectRatio: FRAME[aspect] }}
              >
                {image ? (
                  // The download URL is a short-lived Canva file URL, not a bundled asset.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image.url}
                    alt={prompt.slice(0, 180)}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <p className="max-w-xs px-6 text-center text-sm leading-relaxed text-[#f4f0e8]/55">
                    {busy
                      ? "CRAFT plans the image before it renders. Leave this open."
                      : "The finished image lands here. The download URL lasts 24 hours."}
                  </p>
                )}
              </div>
              {error ? (
                <p className="mt-4 text-sm leading-relaxed text-[#f0b2a2]" role="alert">
                  {error}
                </p>
              ) : null}
              {image && phase === "done" ? (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  {editUrl ? (
                    <a
                      href={editUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-full bg-[#f4f0e8] px-4 py-2 text-sm font-medium text-[#1a1814]"
                    >
                      Open in Canva
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void editInCanva()}
                      disabled={importing || !connected}
                      className="rounded-full bg-[#f4f0e8] px-4 py-2 text-sm font-medium text-[#1a1814] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {importing ? "Editing in Canva…" : "Edit in Canva"}
                    </button>
                  )}
                </div>
              ) : null}
              {job?.id ? (
                <p className="mt-4 truncate font-mono text-[11px] text-[#f4f0e8]/45">
                  job {job.id}
                  {image?.assetId ? ` · asset ${image.assetId}` : ""}
                </p>
              ) : null}
            </div>
          </div>

          <pre className="mt-4 overflow-x-auto whitespace-pre-wrap break-words rounded-2xl bg-white/60 p-4 text-xs leading-relaxed text-[#1a1814]/80 ring-1 ring-[#1a1814]/10">
            {JSON.stringify(
              request ?? {
                prompt: prompt.trim() || "…",
                aspect_ratio: aspect,
                model: "craft_v1_2k",
                idempotency_key: "set when the job is created",
                asset_upload: { type: "upload", asset_name: "set when the job is created" },
              },
              null,
              2,
            )}
          </pre>
        </section>
      </main>
    </div>
  );
}
