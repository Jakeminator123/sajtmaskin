"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  IMAGE_GENERATION_FORMAT_LABELS,
  IMAGE_GENERATION_FORMATS,
  IMAGE_GENERATION_PROMPT_MAX_LENGTH,
  type ImageGenerationFormat,
  type ImageGenerationIntent,
  type ImageGenerationMedia,
  type ImageGenerationOrder,
  type ImageGenerationResponse,
  type ImageGenerationsResponse,
} from "@/lib/media/image-generation-contract";

const ENDPOINT = "/api/media/image-generations";

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new RequestError(
      typeof body?.error === "string" ? body.error : "Kunde inte kontakta bildgenereringen.",
      response.status,
    );
  }
  return body as T;
}

type Props = {
  projectId?: string;
  chatId?: string | null;
  /** Ett förslag fyller bara i formuläret; kunden ser priset och beställer själv. */
  intent?: ImageGenerationIntent;
  onSaved?: (image: ImageGenerationMedia) => void;
};

/**
 * Fliken Bild i «Skapa media» (etapp A2): kunden beskriver bilden, väljer
 * format och ser priset i krediter innan beställningen. Bilden sparas i
 * mediebiblioteket och märks som AI-genererad.
 */
export function ImageGenerationForm({ projectId, chatId, intent, onSaved }: Props) {
  const [config, setConfig] = useState<ImageGenerationsResponse & { projectId: string }>();
  const [prompt, setPrompt] = useState(intent?.prompt ?? "");
  const [format, setFormat] = useState<ImageGenerationFormat>(intent?.format ?? "landscape");
  const [image, setImage] = useState<ImageGenerationMedia>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retryOrder, setRetryOrder] = useState(false);
  const order = useRef<ImageGenerationOrder>(null);
  const scope = useRef<AbortController>(null);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void (async () => {
      let verified = projectId;
      if (!verified) {
        if (!chatId) throw new Error("Öppna bildbeställningen från en sparad sajt.");
        const media = await readJson<{ success: boolean; projectId: string | null }>(
          `/api/media/upload?chatId=${encodeURIComponent(chatId)}`,
          { signal: controller.signal },
        );
        if (!media.success || !media.projectId) throw new Error("Kunde inte verifiera vilken sajt bilden ska sparas i.");
        verified = media.projectId;
      }
      const quote = await readJson<ImageGenerationsResponse>(
        `${ENDPOINT}?projectId=${encodeURIComponent(verified)}`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setConfig({ ...quote, projectId: verified });
    })().catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Kunde inte öppna bildfliken.");
    });
    return () => controller.abort();
  }, [chatId, projectId]);

  const credits = config?.quotes[format];
  const text = prompt.trim();
  const canOrder = Boolean(config?.enabled && credits && text && text.length <= IMAGE_GENERATION_PROMPT_MAX_LENGTH);

  async function submit() {
    const signal = scope.current?.signal;
    if (!signal || signal.aborted || busy || !config || !canOrder || credits === undefined) return;
    // After an ambiguous network failure, repeat precisely the same order ID.
    const next: ImageGenerationOrder = order.current ?? {
      projectId: config.projectId,
      prompt: text,
      format,
      requestId: crypto.randomUUID(),
      maxCredits: credits,
    };
    order.current = next;
    setBusy(true);
    setError("");
    try {
      const result = await readJson<ImageGenerationResponse>(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
        signal,
      });
      if (signal.aborted) return;
      order.current = null;
      setRetryOrder(false);
      setImage(result.image);
      onSaved?.(result.image);
    } catch (reason: unknown) {
      if (signal.aborted) return;
      // 423: the same order is not settled yet. 4xx and 502 are settled, and a
      // 502 has already been refunded. Anything else may have been charged, so
      // the next click repeats the same order ID.
      const status = reason instanceof RequestError ? reason.status : 0;
      const settled = status !== 423 && ((status >= 400 && status < 500) || status === 502);
      if (settled) order.current = null;
      setRetryOrder(!settled);
      setError(reason instanceof Error ? reason.message : "Kunde inte beställa bilden.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {error && <p role="alert">{error}</p>}
      {!config && !error && <p role="status">Hämtar pris…</p>}
      {config && !config.enabled && <p role="status">Bildgenerering är inte aktiverad i den här miljön.</p>}
      {config?.enabled && !image && (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}>
          <label className="block">
            Beskriv bilden
            <textarea className="block w-full rounded border bg-background p-2 text-foreground" required rows={3}
              maxLength={IMAGE_GENERATION_PROMPT_MAX_LENGTH} value={prompt} disabled={busy || retryOrder}
              placeholder="Till exempel: ljus frisersalong med växter och trägolv, morgonljus"
              onChange={(event) => setPrompt(event.currentTarget.value)} />
          </label>
          <fieldset className="space-y-1">
            <legend>Format</legend>
            <div role="radiogroup" aria-label="Format" className="flex flex-wrap gap-1">
              {IMAGE_GENERATION_FORMATS.map((value) => (
                <button key={value} type="button" role="radio" aria-checked={format === value}
                  disabled={busy || retryOrder} onClick={() => setFormat(value)}
                  className={`h-8 rounded-md border px-3 text-xs max-sm:h-11 ${
                    format === value ? "bg-primary/15 ring-primary/40 ring-1" : "text-muted-foreground"
                  }`}>
                  {IMAGE_GENERATION_FORMAT_LABELS[value]} · {config.quotes[value]} krediter
                </button>
              ))}
            </div>
          </fieldset>
          <p>Pris: {credits} krediter. Dras när du beställer och betalas tillbaka om bilden inte kan skapas.</p>
          <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy || !canOrder}>
            {busy ? "Skapar bilden, det tar upp till en minut…" : retryOrder ? "Kontrollera samma beställning" : `Skapa bild för ${credits} krediter`}
          </Button>
        </form>
      )}
      {image && (
        <div className="space-y-2">
          <p role="status">Bilden har sparats i mediebiblioteket.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- Blob URL, already sized WebP */}
          <img src={image.url} alt={text || "AI-genererad bild"} className="max-h-48 rounded border" />
          <div className="flex gap-2">
            <a className="underline" href={image.url} target="_blank" rel="noreferrer">Öppna {image.filename}</a>
            <button type="button" className="underline" onClick={() => {
              setImage(undefined);
              setPrompt("");
            }}>Skapa en till</button>
          </div>
        </div>
      )}
    </div>
  );
}
