"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SourcePhotoOffer } from "@/lib/alina-library/contract";
import { MAX_SOURCE_PHOTOS, type SourcePhoto } from "@/lib/builder/preparation/types";
import { hostedMediaUrl } from "@/lib/openclaw/source-page";
import { PROJECT_MEDIA_LIBRARY_CATEGORY } from "@/lib/media/project-media-library";
import { parseMediaLibraryId } from "@/lib/media/media-library-id";

type Candidate = SourcePhotoOffer["photos"][number];

async function copyPhoto(projectId: string, pageUrl: string, photo: Candidate, signal: AbortSignal): Promise<SourcePhoto> {
  const response = await fetch("/api/media/upload-from-url", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({
      url: photo.url, filename: "kallbild", projectId, source: "sajtagent-source",
      mediaScope: PROJECT_MEDIA_LIBRARY_CATEGORY, sourcePageUrl: pageUrl, requireHostedMedia: true,
    }),
  });
  const { media, error } = await response.json();
  const id = parseMediaLibraryId(media?.id);
  if (!response.ok || !id || media.storageType !== "blob" || !hostedMediaUrl(media.url)) {
    throw new Error(typeof error === "string" ? error : "Bilden gick inte att spara. Välj en annan bild.");
  }
  return { id, url: media.url, sourceKey: photo.sourceKey };
}

type Props = {
  projectId: string;
  offers: SourcePhotoOffer[];
  selected: SourcePhoto[];
  disabled: boolean;
  onChange: (selected: SourcePhoto[]) => void;
  onBusyChange: (busy: boolean) => void;
  onPendingChange: (pending: boolean) => void;
};

/** Mounted with the project as key. Opening a page previews images only. The copy needs a separate click. */
export function PrepSourcePhotos({ projectId, offers, selected, disabled, onChange, onBusyChange, onPendingChange }: Props) {
  const [page, setPage] = useState<string>();
  const [picks, setPicks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    if (active.current) onBusyChange(false);
  }, [onBusyChange]);

  const offer = offers.find((item) => item.pageUrl === page);
  const chosen = new Set(selected.map((item) => item.sourceKey));
  const pending = picks.flatMap((key) => offer?.photos.find((item) => item.sourceKey === key && !chosen.has(key)) ?? []);
  const full = selected.length + pending.length >= MAX_SOURCE_PHOTOS;
  useEffect(() => {
    onPendingChange(pending.length > 0);
    return () => onPendingChange(false);
  }, [onPendingChange, pending.length]);

  async function approve() {
    if (!offer || disabled || active.current || !pending.length || pending.length + selected.length > MAX_SOURCE_PHOTOS) return;
    const job = new AbortController();
    active.current = job;
    setBusy(true);
    onBusyChange(true);
    setError("");
    const next = [...selected];
    try {
      for (const photo of pending) {
        const item = await copyPhoto(projectId, offer.pageUrl, photo, job.signal);
        if (job.signal.aborted) return;
        next.push(item);
      }
    } catch (reason) {
      if (!job.signal.aborted) setError(reason instanceof Error ? reason.message : "En bild gick inte att spara.");
    } finally {
      if (!job.signal.aborted) {
        if (next.length > selected.length) onChange(next);
        setPicks((list) => list.filter((key) => !next.some((item) => item.sourceKey === key)));
        active.current = null;
        setBusy(false);
        onBusyChange(false);
      }
    }
  }

  if (!offers.length && !selected.length) return null;
  return (
    <fieldset disabled={disabled || busy} className="mt-4 min-w-0 space-y-3 rounded-lg border p-3 text-xs">
      <legend className="px-1 text-sm font-medium">Bilder från webbplatsen</legend>
      <p aria-live="polite">{selected.length} av {MAX_SOURCE_PHOTOS} bilder valda till bygget</p>
      {selected.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {selected.map((item, index) => (
            <div key={item.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- Approved public media copy. */}
              <img src={item.url} alt={`Vald bild ${index + 1}`} className="aspect-video w-full rounded-md object-cover" />
              <Button type="button" size="xs" variant="ghost" aria-label={`Ta bort bild ${index + 1} från bygget`}
                onClick={() => {
                  onChange(selected.filter((p) => p.id !== item.id));
                }}>Ta bort från bygget</Button>
            </div>
          ))}
        </div>
      )}
      {offers.map(({ pageUrl, photos }) => (
        <div key={pageUrl}>
          <Button type="button" size="xs" variant="outline" aria-expanded={pageUrl === page} onClick={() => {
            setPicks([]);
            setError("");
            setPage(pageUrl === page ? undefined : pageUrl);
          }}>
            {pageUrl === page ? "Dölj bilder" : `Visa bilder (${photos.length})`}
          </Button>
          <a className="ml-2 break-all underline" href={pageUrl} target="_blank" rel="noopener noreferrer">{pageUrl}</a>
        </div>
      ))}
      {!offer && offers.length > 0 && <p>Visa bilder hämtar förhandsvisningar från webbplatsens bildkällor.</p>}
      {offer && (
        <>
          <p>Markera de bilder du vill använda. Alinas förslag utgår från bildbeskrivningarna.</p>
          <div className="grid max-h-96 grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">
            {offer.photos.map(({ sourceKey, recommended, url, alt }, index) => {
              const used = chosen.has(sourceKey);
              const checked = used || picks.includes(sourceKey);
              return (
                <label key={sourceKey} className={`min-w-0 cursor-pointer rounded-md border p-1.5 ${checked ? "border-brand-blue bg-brand-blue/10" : ""}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- Only after the customer opens the source. Never optimize arbitrary URLs. */}
                  <img src={url} alt={alt || `Källbild ${index + 1}`} loading="lazy" referrerPolicy="no-referrer"
                    className="mb-1.5 aspect-video w-full rounded object-cover" />
                  <input type="checkbox" checked={checked} className="mr-1.5" disabled={used || (full && !checked)}
                    onChange={() => setPicks((list) => checked ? list.filter((key) => key !== sourceKey) : [...list, sourceKey])} />
                  Bild {index + 1}{used ? " · Vald" : recommended ? " · Alinas förslag" : ""}
                  {alt && <span className="text-muted-foreground mt-1 line-clamp-2 break-words">{alt}</span>}
                </label>
              );
            })}
          </div>
          <p>Genom att godkänna intygar du att du får använda bilderna. Kopior sparas i projektets mediebibliotek även om du senare tar bort dem från bygget.</p>
          <Button type="button" size="sm" disabled={!pending.length} onClick={() => void approve()}>
            {busy ? "Sparar bilder…" : `Godkänn och använd (${pending.length})`}
          </Button>
          {error && <p role="alert" className="text-rose-300">{error}</p>}
        </>
      )}
    </fieldset>
  );
}
