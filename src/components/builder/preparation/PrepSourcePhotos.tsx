"use client";

import { useEffect, useId, useRef, useState } from "react";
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
  const heroGroup = useId();
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [dimensions, setDimensions] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    if (active.current) onBusyChange(false);
  }, [onBusyChange]);

  const offer = offers.find((item) => item.pageUrl === page);
  const chosen = new Set(selected.map((item) => item.sourceKey));
  const candidates = offer?.photos.map((item) => ({
    ...item, ...item.larger?.[sizes[item.sourceKey] ?? 0], family: item.sourceKey,
  })) ?? [];
  const pending = picks.flatMap((key) => candidates.find((item) => item.sourceKey === key && !chosen.has(key)) ?? []);
  const full = selected.length + pending.length >= MAX_SOURCE_PHOTOS;
  useEffect(() => {
    onPendingChange(pending.length > 0);
    return () => onPendingChange(false);
  }, [onPendingChange, pending.length]);

  function changeSize(item: typeof candidates[number], failed: boolean) {
    const index = sizes[item.family] ?? 0;
    const count = item.larger?.length ?? 0;
    // A different file must be seen and selected again. Never substitute after approval.
    setPicks((list) => list.filter((key) => key !== item.sourceKey));
    if (failed && index >= count) {
      setDimensions((prev) => ({ ...prev, [item.sourceKey]: "Kan inte visas" }));
      return;
    }
    setSizes((prev) => ({ ...prev, [item.family]: index < count ? index + 1 : 0 }));
  }

  function selectHero(key?: string) {
    onChange(selected.map(({ id, url, sourceKey }) =>
      sourceKey === key ? { id, url, sourceKey, hero: true } : { id, url, sourceKey }));
  }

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
        <div className="space-y-2">
          <p className="text-sm font-medium">Huvudbild på startsidan</p>
          <label className="flex items-center gap-2">
            <input type="radio" name={heroGroup} checked={!selected.some((p) => p.hero)} onChange={() => selectHero()} />
            Låt byggaren välja
          </label>
          <p className="text-muted-foreground">Valet ändrar inte ordningen i bildgalleriet.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {selected.map((item, index) => (
              <div key={item.id} className="min-w-0">
                <label className={`block cursor-pointer rounded-lg border p-1.5 ${item.hero ? "border-brand-blue bg-brand-blue/10" : ""}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- Approved public media copy. */}
                  <img src={item.url} alt={`Vald bild ${index + 1}`} className="aspect-video w-full rounded-md object-cover" />
                  <span className="mt-1.5 flex items-center gap-2">
                    <input type="radio" name={heroGroup} checked={Boolean(item.hero)}
                      aria-label={`Huvudbild ${index + 1}`} onChange={() => selectHero(item.sourceKey)} />
                    {item.hero ? "Vald huvudbild" : "Välj som huvudbild"}
                  </span>
                </label>
                <Button type="button" size="xs" variant="ghost" className="h-auto max-w-full whitespace-normal" aria-label={`Ta bort bild ${index + 1} från bygget`}
                  onClick={() => {
                    onChange(selected.filter((p) => p.id !== item.id));
                  }}>Ta bort från bygget</Button>
              </div>
            ))}
          </div>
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
            {candidates.map((item, index) => {
              const { family, sourceKey, recommended, url, alt, larger } = item;
              const used = chosen.has(family) || chosen.has(sourceKey) || larger?.some((p) => chosen.has(p.sourceKey));
              const checked = used || picks.includes(sourceKey);
              return (
                <div key={family} className={`min-w-0 rounded-md border p-1.5 ${checked ? "border-brand-blue bg-brand-blue/10" : ""}`}>
                  <label className="block cursor-pointer">
                    {/* eslint-disable-next-line @next/next/no-img-element -- Only after the customer opens the source. Never optimize arbitrary URLs. */}
                    <img key={sourceKey} src={url} alt={alt || `Källbild ${index + 1}`} loading="lazy" referrerPolicy="no-referrer"
                      onLoad={({ currentTarget: img }) => {
                        const resolution = `${img.naturalWidth} × ${img.naturalHeight}`;
                        setDimensions((prev) => ({ ...prev, [sourceKey]: resolution }));
                      }}
                      onError={() => changeSize(item, true)}
                      className="mb-1.5 aspect-video w-full rounded object-contain" />
                    <input type="checkbox" checked={checked} className="mr-1.5"
                      disabled={used || (full && !checked) || dimensions[sourceKey] === "Kan inte visas" || !dimensions[sourceKey]}
                      onChange={() => setPicks((list) => checked ? list.filter((key) => key !== sourceKey) : [...list, sourceKey])} />
                    Bild {index + 1}{used ? " · Vald" : recommended ? " · Alinas förslag" : ""}
                    {alt && <span className="text-muted-foreground mt-1 line-clamp-2 break-words">{alt}</span>}
                  </label>
                  <div className="text-muted-foreground mt-1 flex flex-wrap items-center justify-between gap-1">
                    <span>{dimensions[sourceKey] ?? "Laddar…"}</span>
                    {larger?.length && !used ? (
                      <button type="button" className="underline" onClick={() => changeSize(item, false)}
                        aria-label={`Byt storlek för bild ${index + 1}`}>Byt storlek</button>
                    ) : null}
                  </div>
                </div>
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
