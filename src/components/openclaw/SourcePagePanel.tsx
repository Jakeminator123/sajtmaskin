"use client";

import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Globe, X } from "lucide-react";
import type { UploadedFile } from "@/components/media/file-upload-zone";
import { PROJECT_MEDIA_LIBRARY_CATEGORY } from "@/lib/media/project-media-library";
import type { PublicSourcePage, SelectedSourcePage } from "@/lib/openclaw/source-page";
import { parseWebsiteInputUrl, WEBSITE_INPUT_URL_MAX_LENGTH } from "@/lib/website-input-url";

export interface ImportedSourceImage {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
}

export function replaceImportedSourceImage(files: UploadedFile[], previousId?: string, image?: ImportedSourceImage): UploadedFile[] {
  const remaining = previousId ? files.filter((file) => file.id !== previousId) : files;
  if (!image || remaining.some((file) => file.url === image.url)) return remaining;
  return [...remaining, { ...image, size: 0, status: "success", isPublicUrl: true }];
}

export interface SourcePagePanelHandle {
  read: (url: string) => void;
  /** Öppnar panelen och flyttar fokus till adressfältet. */
  open: () => void;
}

export function SourcePagePanel({
  ref,
  disabled,
  importImage = true,
  chatId,
  projectId,
  onUse,
  variant = "plain",
}: {
  ref?: Ref<SourcePagePanelHandle>;
  /**
   * `composer` = builderns komposer: panelen öppnas från «Lägg till»-menyn
   * (`ref.open()`) och syns bara medan den är öppen, med en rubrik som stänger
   * den igen.
   */
  variant?: "plain" | "composer";
  disabled?: boolean;
  importImage?: boolean;
  chatId?: string | null;
  projectId?: string | null;
  onUse: (source: SelectedSourcePage, image?: ImportedSourceImage) => void;
}) {
  const id = useId();
  const composer = variant === "composer";
  const details = useRef<HTMLDetailsElement>(null);
  const readUrl = useRef<string | undefined>(undefined);
  const [link, setLink] = useState("");
  const [page, setPage] = useState<PublicSourcePage>();
  const [passage, setPassage] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [permit, setPermit] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setPending(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Källan gick inte att använda.");
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
      activeRequest.current = null;
    }
  }

  function readPage(input: string) {
    readUrl.current = undefined;
    // Same owner as the server and the chat pattern, so a typed
    // `aftonbladet.se` is remembered as the address the chat asks for.
    const url = parseWebsiteInputUrl(input)?.href;
    if (!url) {
      setLink(input);
      setError("Ange en publik webbadress, till exempel aftonbladet.se.");
      return;
    }
    setLink(url);
    void run(async (signal) => {
      setPage(undefined);
      setPassage("");
      setImageUrl("");
      setPermit(false);
      const response = await fetch("/api/openclaw/source-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Sidan gick inte att läsa.");
      if (!signal.aborted) {
        readUrl.current = url;
        setPage(data);
      }
    });
  }

  useImperativeHandle(ref, () => ({
    read(url) {
      if (details.current) details.current.open = true;
      if (readUrl.current !== url && !activeRequest.current && !disabled) readPage(url);
    },
    open() {
      if (details.current) details.current.open = true;
      // Panelen blir synlig i samma bild; fokus flyttas när den är utlagd.
      requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
    },
  }));

  function usePage() {
    if (!page || (!passage && !imageUrl)) return;
    const image = page.images.find((candidate) => candidate.url === imageUrl);
    const source = { url: page.url, requestedUrl: readUrl.current, passage, image };
    const accept = (imported?: ImportedSourceImage) => {
      // The saved copy travels with the selection, so a later build can use it.
      onUse(image && imported
        ? { ...source, image: { ...image, saved: { url: imported.url, filename: imported.filename, mimeType: imported.mimeType } } }
        : source, imported);
      setPassage("");
      setImageUrl("");
      setPermit(false);
    };
    if (!image || !importImage) {
      accept();
      return;
    }
    if (!permit) return;
    void run(async (signal) => {
      const response = await fetch("/api/media/upload-from-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: image.url,
          filename: "kallbild",
          source: "sajtagent-source",
          mediaScope: PROJECT_MEDIA_LIBRARY_CATEGORY,
          sourcePageUrl: page.url,
          ...(chatId ? { chatId } : {}),
          ...(projectId ? { projectId } : {}),
        }),
        signal,
      });
      const data = await response.json();
      if (!response.ok || !data.media || data.media.storageType === "local") {
        throw new Error(data.error || "Bilden gick inte att spara för bygget.");
      }
      if (!signal.aborted) {
        accept({
          id: String(data.media.id ?? data.media.url),
          url: data.media.url,
          filename: data.media.filename,
          mimeType: data.media.contentType,
        });
      }
    });
  }

  return (
    <details
      ref={details}
      className={composer
        ? "border-border/60 bg-background/60 max-w-full rounded-xl border text-xs [&:not([open])]:hidden"
        : "max-w-full text-sm"}
    >
      <summary
        className={composer
          ? "text-foreground hover:bg-muted/50 focus-visible:ring-ring flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-t-xl px-2.5 text-[11.5px] font-medium focus-visible:ring-2 focus-visible:outline-none max-sm:min-h-11 [&::-webkit-details-marker]:hidden"
          : "cursor-pointer"}
      >
        {composer ? <Globe className="text-muted-foreground size-3.5" aria-hidden="true" /> : null}
        Läs en webbsida
        {composer ? (
          <span className="text-muted-foreground ml-auto inline-flex items-center gap-1 font-normal" aria-hidden="true">
            Stäng
            <X className="size-3.5" />
          </span>
        ) : null}
      </summary>
      <div className={composer ? "grid gap-2 px-2.5 pb-2.5 [&_button]:border-border/70 [&_button]:bg-background [&_button]:h-8 [&_button]:rounded-lg [&_button]:px-2.5 [&_button]:font-medium [&_button:disabled]:opacity-40 max-sm:[&_button]:h-11 [&_input[type=text]]:border-border/70 [&_input[type=text]]:bg-background [&_input[type=text]]:h-8 [&_input[type=text]]:rounded-lg max-sm:[&_input[type=text]]:h-11 [&_select]:border-border/70 [&_select]:bg-background [&_select]:rounded-lg" : "mt-2 grid gap-2"}>
        <p className={composer ? "text-muted-foreground" : undefined}>Skriv ”Sök på webben …” i chatten när du vill söka bredare.</p>
        <label htmlFor={id}>Publik URL</label>
        <input id={id} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          placeholder="aftonbladet.se" className="rounded border p-2" value={link}
          maxLength={WEBSITE_INPUT_URL_MAX_LENGTH} onChange={(event) => { setLink(event.target.value); setPage(undefined); readUrl.current = undefined; }}
          disabled={pending || disabled} />
        <button type="button" className="rounded border px-2 py-1"
          disabled={!link.trim() || pending || disabled} onClick={() => readPage(link)}>
          {pending && !page ? "Läser sidan…" : "Läs sidan"}
        </button>
        {page && (
          <>
            <p className="break-all">{page.title || page.url}</p>
            {page.passages.length === 0 && page.images.length === 0 && <p>Hittade inget textstycke eller bild.</p>}
            {page.passages.length > 0 && (
              <label>
                Textstycke
                <select className="block w-full rounded border p-2" value={passage} disabled={pending || disabled}
                  onChange={(event) => setPassage(event.target.value)}>
                  <option value="">Välj text</option>
                  {page.passages.map((text) => <option key={text} value={text}>{text.slice(0, 160)}</option>)}
                </select>
              </label>
            )}
            {passage && <p className="max-h-32 overflow-auto whitespace-pre-wrap">{passage}</p>}
            {page.images.length > 0 && (
              <label>
                Bild
                <select className="block w-full rounded border p-2" value={imageUrl} disabled={pending || disabled}
                  onChange={(event) => { setImageUrl(event.target.value); setPermit(false); }}>
                  <option value="">Välj bild</option>
                  {page.images.map(({ url, alt, kind }) => (
                    <option key={url} value={url}>{kind === "logo" ? `Logga: ${alt || url}` : alt || url}</option>
                  ))}
                </select>
              </label>
            )}
            {imageUrl && <a href={imageUrl} target="_blank" rel="noopener noreferrer">Visa vald bild</a>}
            {imageUrl && !importImage && <p>Bildens alt-text följer med om den finns. Lägg till bilden som bilaga för bildanalys.</p>}
            {imageUrl && importImage && (
              <label>
                <input type="checkbox" checked={permit} disabled={pending || disabled}
                  onChange={(event) => setPermit(event.target.checked)} /> Jag får återanvända bilden
              </label>
            )}
            <button type="button" className="rounded border px-2 py-1"
              disabled={pending || disabled || (!passage && !imageUrl) || Boolean(importImage && imageUrl && !permit)} onClick={usePage}>
              Använd i utkastet
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}
