"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BlockWireframe,
  wireframeKindFor,
  type WireframeHints,
  type WireframeSize,
} from "./BlockWireframe";

/**
 * En förhandsvisning per block, oavsett källa:
 * - `image` → riktig bild; trasig bild faller tillbaka till wireframe.
 * - `frame` → live-preview i en icke-interaktiv, sandlådad iframe som renderas
 *   i desktopbredd (`BLOCK_PREVIEW_FRAME_WIDTH`) och skalas ned till
 *   behållaren. Monteras först när kortet syns; wireframen visas tills den laddat.
 * - `none` → kategori-wireframe ur `hints`.
 *
 * Fyller behållaren (`h-full w-full`); föräldern bestämmer storlek/aspekt.
 */

export type BlockPreviewSource =
  | { kind: "image"; url: string }
  | { kind: "frame"; url: string }
  | { kind: "none" };

export const BLOCK_PREVIEW_FRAME_WIDTH = 1280;

export interface BlockPreviewProps {
  preview: BlockPreviewSource;
  /** Används för wireframe-sorten och, via `title`, för etiketterna. */
  hints?: WireframeHints;
  size?: WireframeSize;
  /** Tillgänglig etikett, t.ex. blockets titel. Faller tillbaka till `hints.title`/`hints.name`. */
  label?: string;
  className?: string;
}

export function BlockPreview({ preview, hints = {}, size = "thumb", label, className = "" }: BlockPreviewProps) {
  const wireframeKind = wireframeKindFor(hints);
  const name = label ?? hints.title ?? hints.name ?? "blocket";
  const wireframe = (
    <BlockWireframe kind={wireframeKind} size={size} label={`Schematisk förhandsvisning av ${name}`} />
  );

  if (preview.kind === "image") {
    return (
      <ImagePreview key={preview.url} url={preview.url} alt={`Förhandsbild av ${name}`} className={className}>
        {wireframe}
      </ImagePreview>
    );
  }
  if (preview.kind === "frame") {
    return (
      <FramePreview key={preview.url} url={preview.url} title={`Live-förhandsvisning av ${name}`} className={className}>
        {wireframe}
      </FramePreview>
    );
  }
  return <div className={`h-full w-full ${className}`}>{wireframe}</div>;
}

function ImagePreview({ url, alt, className, children }: {
  url: string;
  alt: string;
  className: string;
  children: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={`h-full w-full ${className}`} data-block-preview="image-fallback">
        {children}
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={alt}
      loading="lazy"
      className={`h-full w-full object-cover object-top ${className}`}
      onError={() => setFailed(true)}
    />
  );
}

function FramePreview({ url, title, className, children }: {
  url: string;
  title: string;
  className: string;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Utan IntersectionObserver (äldre miljöer) monteras iframen direkt.
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [loaded, setLoaded] = useState(false);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scale = box && box.width > 0 ? box.width / BLOCK_PREVIEW_FRAME_WIDTH : 0;
  const frameHeight = scale > 0 && box ? Math.ceil(box.height / scale) : 0;

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden ${className}`}
      data-block-preview="frame"
    >
      {!loaded && <div className="absolute inset-0">{children}</div>}
      {visible && scale > 0 && (
        <iframe
          src={url}
          title={title}
          loading="lazy"
          sandbox="allow-same-origin"
          tabIndex={-1}
          aria-hidden={!loaded}
          onLoad={() => setLoaded(true)}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-background"
          style={{
            width: BLOCK_PREVIEW_FRAME_WIDTH,
            height: frameHeight,
            transform: `scale(${scale})`,
            opacity: loaded ? 1 : 0,
          }}
        />
      )}
    </div>
  );
}
