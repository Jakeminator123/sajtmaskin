"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { LibraryItemSource } from "@/lib/alina-library/contract";
import {
  ALINA_PREVIEW_SHELL_PATH,
  PREVIEW_MESSAGE,
  buildPreviewLoadMessage,
  buildPreviewLook,
  clampPreviewHeight,
  isPreviewStatusMessage,
  type PreviewLook,
  type PreviewState,
} from "@/lib/alina-library/preview/protocol";
import { cn } from "@/lib/utils";

export interface LibraryPreviewFrameProps {
  source: LibraryItemSource;
  tokens?: Record<string, string>;
  effects?: { motion?: boolean; parallax?: boolean };
  dark?: boolean;
  /** Fixed height in px; omit to follow the content height (min 240, max 900). */
  height?: number;
  className?: string;
  onStatus?(status: { state: "loading" | "ready" | "error"; message?: string }): void;
}

interface FrameStatus {
  state: PreviewState;
  message?: string;
}

/** The shell must answer and finish within this time (first esm.sh loads can be slow). */
const PREVIEW_TIMEOUT_MS = 60_000;

const sourceIds = new WeakMap<LibraryItemSource, number>();
let nextSourceId = 1;

/** A new source object gets a fresh iframe: the shell's import map cannot be replaced. */
function sourceIdOf(source: LibraryItemSource): number {
  let id = sourceIds.get(source);
  if (id === undefined) {
    id = nextSourceId++;
    sourceIds.set(source, id);
  }
  return id;
}

/**
 * Live preview of a registry item (component, block, chart, effect) in a
 * sandboxed iframe. The shell transforms and runs the item's real source in the
 * browser; tokens and dark mode apply live, effect switches re-mount it.
 */
export function LibraryPreviewFrame({
  source,
  tokens,
  effects,
  dark,
  height,
  className,
  onStatus,
}: LibraryPreviewFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const sourceId = sourceIdOf(source);
  const [trackedId, setTrackedId] = useState(sourceId);
  const [status, setStatus] = useState<FrameStatus>({ state: "loading" });
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  // Reset when the source changes (adjusting state during render, not in an effect).
  if (trackedId !== sourceId) {
    setTrackedId(sourceId);
    setStatus({ state: "loading" });
    setContentHeight(null);
  }

  const look = buildPreviewLook({ tokens, dark, effects });
  const lookKey = JSON.stringify(look);
  const latest = useRef({ source, look, onStatus });
  const payloadSent = useRef(false);
  const lastReported = useRef<string | null>(null);

  useEffect(() => {
    latest.current = { source, look: JSON.parse(lookKey) as PreviewLook, onStatus };
  });

  // Handshake with the current iframe: `ready` → payload; `status` → state + height.
  useEffect(() => {
    const frame = iframeRef.current;
    payloadSent.current = false;
    lastReported.current = null;
    let settled = false;

    const publish = (next: FrameStatus) => {
      settled = next.state !== "loading";
      setStatus(next);
      const key = `${next.state}\u0000${next.message ?? ""}`;
      if (lastReported.current === key) return;
      lastReported.current = key;
      latest.current.onStatus?.(next.message ? { state: next.state, message: next.message } : { state: next.state });
    };

    const onMessage = (event: MessageEvent) => {
      if (!frame || event.source !== frame.contentWindow) return;
      const data: unknown = event.data;
      if (data && typeof data === "object" && (data as { type?: unknown }).type === PREVIEW_MESSAGE.ready) {
        if (payloadSent.current) return;
        payloadSent.current = true;
        frame.contentWindow?.postMessage(buildPreviewLoadMessage(latest.current.source, latest.current.look), "*");
        return;
      }
      if (!isPreviewStatusMessage(data)) return;
      if (typeof data.height === "number" && data.height > 0) setContentHeight(data.height);
      publish(data.message ? { state: data.state, message: data.message } : { state: data.state });
    };

    window.addEventListener("message", onMessage);
    const timer = window.setTimeout(() => {
      if (!settled) publish({ state: "error", message: "Förhandsvisningen svarade inte i tid." });
    }, PREVIEW_TIMEOUT_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer);
    };
  }, [sourceId]);

  // New look without new source: tokens/dark apply live, effects re-mount inside the shell.
  useEffect(() => {
    if (!payloadSent.current) return;
    const look = JSON.parse(lookKey) as PreviewLook;
    iframeRef.current?.contentWindow?.postMessage({ type: PREVIEW_MESSAGE.update, ...look }, "*");
  }, [lookKey]);

  const frameHeight =
    typeof height === "number" && Number.isFinite(height) && height > 0
      ? Math.round(height)
      : clampPreviewHeight(contentHeight);

  return (
    <div className={cn("w-full", className)}>
      <div
        className="relative w-full overflow-hidden rounded-lg border bg-background"
        style={{ height: frameHeight }}
        data-preview-state={status.state}
      >
        <iframe
          key={sourceId}
          ref={iframeRef}
          src={ALINA_PREVIEW_SHELL_PATH}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title="Förhandsvisning av byggsten"
          className="block h-full w-full border-0"
        />
        {status.state === "loading" ? (
          <div className="absolute inset-0 flex flex-col gap-3 bg-background p-5" aria-live="polite">
            <span className="sr-only">Laddar förhandsvisningen …</span>
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="w-full flex-1" />
          </div>
        ) : null}
        {status.state === "error" ? (
          <div className="absolute inset-0 overflow-auto bg-background p-4" role="alert">
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p className="min-w-0 break-words">
                Den här byggstenen gick inte att visa direkt: {status.message ?? "okänt fel."}
              </p>
            </div>
          </div>
        ) : null}
      </div>
      {status.state === "ready" && status.message ? (
        <p className="mt-1.5 text-xs text-muted-foreground">{status.message}</p>
      ) : null}
    </div>
  );
}
