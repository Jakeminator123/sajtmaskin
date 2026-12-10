"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ImageGenerationIntent, ImageGenerationMedia } from "@/lib/media/image-generation-contract";
import type { VideoGenerationIntent } from "@/lib/media/video-generation-intent";
import { prepareGeneratedVideoInBuilder, type VideoBuilderHandoff } from "@/lib/media/video-builder-action";
import { getBuilderBridge } from "@/lib/openclaw/builder-bridge";
import { ImageGenerationForm } from "./image-generation-form";
import {
  defaultVideoGenerationModel,
  VIDEO_GENERATION_OPTIONS,
  VIDEO_GENERATION_PROMPT_MAX_LENGTH,
  VIDEO_GENERATION_SOURCE_MIME_TYPES,
  parseVideoGenerationMediaId,
  videoQuoteCredits,
  type VideoGenerationJob,
  type VideoGenerationModel,
  type VideoGenerationOrder,
  type VideoGenerationsResponse,
  type VideoGenerationResponse,
} from "@/lib/media/video-generation-contract";

type SourceImage = { id: string; filename: string; mimeType: string; fileType: string; projectId: string | null };
type MediaLibraryImage = Omit<SourceImage, "id"> & { id: unknown };
type Context = VideoGenerationsResponse & { projectId: string; images: SourceImage[] };
type MediaKind = "video" | "image";
type Props = {
  projectId?: string;
  chatId?: string | null;
  intent?: VideoGenerationIntent;
  /** Öppnar fliken Bild ifylld med ett förslag (Sajtagentens `propose_image_generation`). */
  imageIntent?: ImageGenerationIntent;
  requestId?: string;
  onClose: () => void;
  onSaved?: (job: VideoGenerationJob) => void;
  /** Fliken Bild sparade en ny bild i mediebiblioteket. */
  onImageSaved?: (image: ImageGenerationMedia) => void;
  allowBuilderHandoff?: boolean;
};

const ENDPOINT = "/api/media/video-generations";
const POLL_MS = 2500;

class VideoGenerationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new VideoGenerationError(
      typeof body?.error === "string" ? body.error : "Kunde inte kontakta videogenereringen.",
      response.status,
    );
  }
  return body as T;
}

function isActive(job: VideoGenerationJob | undefined) {
  return job?.status === "pending" || job?.status === "processing";
}

/**
 * «Skapa media»: video och bild på ett ställe (H29 B). Video beställs här med
 * pris som visas och godkänns före beställningen. Kunden väljer Runway-modell;
 * startbilden är valfri utom för modeller som kräver en. Fliken Bild skapar en
 * bild ur en beskrivning (`ImageGenerationForm`).
 */
export function VideoGenerationPanel({
  projectId, chatId, intent, imageIntent, onClose, onSaved, onImageSaved, requestId, allowBuilderHandoff = false,
}: Props) {
  const [kind, setKind] = useState<MediaKind>(imageIntent ? "image" : "video");
  const [context, setContext] = useState<Context>();
  const [prompt, setPrompt] = useState(intent?.prompt ?? "");
  const [sourceId, setSourceId] = useState(intent?.sourceMediaId ?? "");
  const [chosenModel, setChosenModel] = useState<VideoGenerationModel>();
  const [job, setJob] = useState<VideoGenerationJob>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [handoff, setHandoff] = useState<VideoBuilderHandoff>();
  const scope = useRef<AbortController>(null);
  const order = useRef<VideoGenerationOrder>(null);
  const orderedAgainstVersion = useRef<string | undefined>(undefined);
  const posting = useRef(false);
  const paidJobId = useRef<string | null>(null);
  const savedJobs = useRef(new Set<string>());
  const autoTried = useRef(false);
  const [retryOrder, setRetryOrder] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void (async () => {
      if (!projectId && !chatId) throw new Error("Öppna videobeställningen från en sparad sajt.");
      const params = new URLSearchParams();
      if (projectId) params.set("projectId", projectId);
      if (chatId) params.set("chatId", chatId);
      const readQuote = (id: string) => readJson<VideoGenerationsResponse>(
        `${ENDPOINT}?projectId=${encodeURIComponent(id)}`,
        { signal: controller.signal },
      );
      const [media, knownQuote] = await Promise.all([
        readJson<{ success: boolean; projectId: string | null; items: MediaLibraryImage[] }>(
          `/api/media/upload?${params}`,
          { signal: controller.signal },
        ),
        projectId ? readQuote(projectId) : undefined,
      ]);
      if (!media.success || !media.projectId || (projectId && media.projectId !== projectId)) {
        throw new Error("Kunde inte verifiera vilken sajt som videon ska sparas i.");
      }
      const verifiedProjectId = media.projectId;
      const config = knownQuote ?? await readQuote(verifiedProjectId);
      if (!controller.signal.aborted) {
        const images = media.items.flatMap((item) => {
          if ((item.projectId !== verifiedProjectId && item.projectId !== null) ||
              (item.fileType !== "image" && item.fileType !== "logo") ||
              !VIDEO_GENERATION_SOURCE_MIME_TYPES.includes(item.mimeType)) return [];
          const id = parseVideoGenerationMediaId(item.id);
          return id ? [{ ...item, id }] : [];
        });
        setSourceId((current) => images.some((item) => item.id === current) ? current : "");
        setContext({ ...config, images, projectId: verifiedProjectId });
      }
    })().catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Kunde inte öppna Skapa media.");
    });
    return () => controller.abort();
  }, [chatId, projectId]);

  const hasSource = Boolean(sourceId && context?.images.some((image) => image.id === sourceId));
  // The customer's choice while it works with the chosen input, otherwise the
  // default for that input (an image-only model needs a start image).
  const model = chosenModel && (hasSource || !VIDEO_GENERATION_OPTIONS[chosenModel].requiresSourceImage)
    ? chosenModel : defaultVideoGenerationModel(hasSource);
  const quote = context?.quotes.find((candidate) => candidate.model === model);
  // A start image can cost extra at Runway, so the price follows the input.
  const credits = quote ? videoQuoteCredits(quote, hasSource) : undefined;

  const submit = useCallback(async (maxCredits: number) => {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || !context?.enabled || !quote || posting.current || paidJobId.current) return;
    const source = context.images.find((image) => image.id === sourceId);
    if ((!source && quote.requiresSourceImage) || !prompt.trim() ||
        prompt.trim().length > VIDEO_GENERATION_PROMPT_MAX_LENGTH ||
        videoQuoteCredits(quote, Boolean(source)) > maxCredits) return;
    // After an ambiguous network failure, repeat precisely the same order ID.
    const next: VideoGenerationOrder = order.current ?? {
      projectId: context.projectId,
      ...(source ? { sourceMediaId: source.id } : {}),
      model: quote.model,
      prompt: prompt.trim(),
      requestId: requestId ?? crypto.randomUUID(),
      maxCredits,
    };
    const bridge = getBuilderBridge();
    if (!order.current && chatId && bridge?.getChatId() === chatId) {
      orderedAgainstVersion.current = bridge.getActiveVersionId() ?? undefined;
    }
    order.current = next;
    posting.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await readJson<VideoGenerationResponse>(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
        signal,
      });
      if (signal.aborted) return;
      if (response.job.projectId !== next.projectId) throw new Error("Jobbet gäller fel sajt.");
      paidJobId.current = response.job.id;
      setRetryOrder(false);
      setJob(response.job);
    } catch (reason: unknown) {
      if (signal.aborted) return;
      const rejected = reason instanceof VideoGenerationError && reason.status >= 400 && reason.status < 500;
      // Keep the original receipt through every uncertain retry, even if a
      // later attempt receives a rate limit or another definite HTTP error.
      if (rejected && !retryOrder) order.current = null;
      setRetryOrder(!rejected || retryOrder);
      setError(reason instanceof Error ? reason.message : "Kunde inte beställa videon.");
    } finally {
      posting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }, [chatId, context, prompt, quote, requestId, retryOrder, sourceId]);

  const approvedCredits = intent?.approvedCredits;
  useEffect(() => {
    // Only while the Video tab, with its price line, is what the customer sees.
    if (kind !== "video" || autoTried.current || approvedCredits === undefined || !context?.enabled ||
        credits === undefined || credits > approvedCredits || !intent?.sourceMediaId ||
        sourceId !== intent.sourceMediaId || prompt !== intent.prompt || !prompt.trim()) return;
    // The budget is explicit in the user’s command. The price is shown before
    // sending and the API receives the same pre-approved cap.
    const timer = window.setTimeout(() => {
      autoTried.current = true;
      void submit(credits);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [approvedCredits, context, credits, intent?.prompt, intent?.sourceMediaId, kind, prompt, sourceId, submit]);

  useEffect(() => {
    if (!job || !isActive(job) || !context || job.projectId !== context.projectId) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const result = await readJson<VideoGenerationResponse>(
          `${ENDPOINT}/${encodeURIComponent(job.id)}?projectId=${encodeURIComponent(job.projectId)}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (result.job.id !== job.id || result.job.projectId !== job.projectId) {
          throw new Error("Jobbet gäller fel sajt.");
        }
        setError("");
        setJob(result.job);
      } catch (reason: unknown) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Kunde inte läsa status. Försöker igen.");
          timer = window.setTimeout(poll, POLL_MS);
        }
      }
    };
    timer = window.setTimeout(poll, POLL_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [context, job]);

  function prepareDraft(ready: VideoGenerationJob) {
    const signal = scope.current?.signal;
    if (!chatId || !context || !signal || signal.aborted) return;
    try {
      const outcome = prepareGeneratedVideoInBuilder(ready, {
        chatId,
        projectId: context.projectId,
        placement: intent?.placement,
        versionId: orderedAgainstVersion.current,
      }, signal, { allowHandoff: allowBuilderHandoff });
      setError("");
      if (outcome.kind === "draft") setPrepared(true);
      else setHandoff(outcome);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Videon sparades. Kunde inte förbereda utkastet.");
    }
  }

  useEffect(() => {
    if (!job || job.status !== "succeeded" || !job.media || savedJobs.current.has(job.id)) return;
    savedJobs.current.add(job.id);
    onSaved?.(job);
  }, [job, onSaved]);
  return (
    <section aria-label="Skapa media" className="space-y-3 rounded-xl border border-current/20 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Skapa media</h3>
        <Button type="button" size="sm" variant="ghost" onClick={onClose} className="max-sm:h-11">Stäng</Button>
      </div>
      <div role="group" aria-label="Vad vill du skapa?" className="bg-muted/40 inline-flex rounded-lg p-0.5">
        {([["video", "Video"], ["image", "Bild"]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={kind === value}
            onClick={() => setKind(value)}
            className={`focus-visible:ring-ring h-8 rounded-md px-3 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none max-sm:h-11 max-sm:px-4 ${
              // Samma markering som lägesväljaren i komposern: `bg-background`
              // mot panelens egen bakgrund syntes inte.
              kind === value ? "bg-primary/15 text-foreground ring-primary/40 ring-1" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {kind === "image" ? (
        <ImageGenerationForm projectId={projectId} chatId={chatId} intent={imageIntent} onSaved={onImageSaved} />
      ) : (
      <>
      {error && <p role="alert">{error}</p>}
      {!context && !error && <p role="status">Hämtar pris och startbilder…</p>}
      {context && !context.enabled && <p role="status">Videogenerering är inte aktiverad i den här miljön.</p>}
      {quote && credits !== undefined && (context?.enabled || job) && <p>{quote.durationSeconds} sekunders video · {job?.credits ?? credits} krediter</p>}
      {context?.enabled && credits !== undefined && approvedCredits !== undefined && (!job || credits <= approvedCredits) && (
        <p>{credits <= approvedCredits
          ? `Godkänt budgettak för videon ${approvedCredits} krediter`
          : `Videopriset överstiger ditt budgettak på ${approvedCredits} krediter. En ny beställning kräver ditt godkännande.`}</p>
      )}
      {context?.enabled && quote && credits !== undefined && !job && (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          void submit(order.current?.maxCredits ?? credits);
        }}>
          {intent?.insert && <p>
            Du kan öppna ett avgiftsfritt byggutkast när videon är klar. Infogningen startar när du själv skickar en byggtur.
            {intent.placement ? ` Placering: ${intent.placement}` : ""}
          </p>}
          <label className="block">
            Startbild (valfri)
            <select className="block w-full rounded border bg-background p-2 text-foreground" value={sourceId}
              disabled={busy || retryOrder} onChange={(event) => setSourceId(event.currentTarget.value)}>
              <option value="">Ingen startbild, bara beskrivningen</option>
              {context.images.map((image) => <option key={image.id} value={image.id}>{image.filename}</option>)}
            </select>
          </label>
          <fieldset className="space-y-1" disabled={busy || retryOrder}>
            <legend>Videomodell</legend>
            {context.quotes.map((option) => {
              const details = VIDEO_GENERATION_OPTIONS[option.model];
              const unavailable = option.requiresSourceImage && !hasSource;
              return (
                <label key={option.model} className={`flex items-start gap-2 ${unavailable ? "opacity-60" : ""}`}>
                  <input type="radio" name="video-model" value={option.model} className="mt-1"
                    checked={model === option.model} disabled={unavailable}
                    onChange={() => setChosenModel(option.model)} />
                  <span>
                    {details.label} · {option.durationSeconds} s · {videoQuoteCredits(option, hasSource)} krediter
                    <span className="text-muted-foreground block text-xs">{details.description}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <label className="block">
            Beskriv videon
            <textarea className="block w-full rounded border bg-background p-2 text-foreground" required rows={2} maxLength={VIDEO_GENERATION_PROMPT_MAX_LENGTH}
              value={prompt} disabled={busy || retryOrder} onChange={(event) => setPrompt(event.currentTarget.value)} />
          </label>
          <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy || (quote.requiresSourceImage && !hasSource) || !prompt.trim() || prompt.trim().length > VIDEO_GENERATION_PROMPT_MAX_LENGTH}>
            {busy ? "Beställer…" : retryOrder ? "Kontrollera samma beställning" : `Beställ video för ${credits} krediter`}
          </Button>
        </form>
      )}
      {job && isActive(job) && <p role="status">Videon genereras. Den sparas i mediebanken när den är klar.</p>}
      {job?.status === "failed" && <p role="alert">{job.error || "Det gick inte att skapa videon."}</p>}
      {job?.status === "succeeded" && job.media && (
        <div className="space-y-2">
          <p role="status">{prepared ? "Videon sparades och bifogades i byggutkastet." : "Videon har sparats i mediebanken."}</p>
          <a className="underline" href={job.media.url} target="_blank" rel="noreferrer">Öppna {job.media.filename}</a>
          {paidJobId.current === job.id && intent?.insert && !prepared && (
            handoff
              ? <a className="ml-2 underline" href={handoff.href} onClick={(event) => {
                try {
                  handoff.prepare();
                } catch {
                  event.preventDefault();
                  setError("Videon finns i mediebanken. Kunde inte öppna infogningen.");
                }
              }}>Öppna byggutkastet i rätt sajt</a>
              : chatId ? (
                <div className="space-y-1">
                  <p>Öppna utkastet avgiftsfritt och skicka den separata byggturen när du är redo.</p>
                  <Button type="button" size="sm" variant="outline" onClick={() => prepareDraft(job)}>
                    Öppna i byggaren
                  </Button>
                </div>
              ) : null
          )}
        </div>
      )}
      {!job && context?.jobs.some(isActive) && (
        <div className="space-y-1">
          <p>Pågående beställningar</p>
          {context.jobs.filter(isActive).map((existing) => (
            <Button key={existing.id} type="button" variant="outline" size="sm" disabled={busy || retryOrder}
              onClick={() => setJob(existing)}>Följ video {existing.id.slice(0, 8)}</Button>
          ))}
        </div>
      )}
      </>
      )}
    </section>
  );
}
