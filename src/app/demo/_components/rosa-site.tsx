"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ArrowDown, ArrowRight, ArrowUp, GripVertical, ImagePlus, Play, X } from "lucide-react";
import Image from "next/image";
import { useRef, useState } from "react";
import type { SiteContent } from "../_lib/mock-data";
import {
  DEMO_FILM,
  FEATURES,
  demoPhotos,
  type GuideDraft,
  type Hero,
  type Placement,
} from "../_lib/rosa-guide";
import { PREVIEW_BACKDROP_POSTER_URL } from "@/lib/builder/preview-backdrop-media";

export type GuidePreview = { draft: GuideDraft; onPlacement: (placement: Placement) => void };
export type GuidePage = "home" | "offer" | "about";

export function RosaHero({
  content,
  guide,
  page,
  onPage,
}: {
  content: SiteContent;
  guide: GuidePreview;
  page: GuidePage;
  onPage: (page: GuidePage) => void;
}) {
  const { draft, onPlacement } = guide;
  const [dragging, setDragging] = useState(false);
  const touch = useRef<{ id: number; startY: number; moved: boolean } | null>(null);
  const suppressTap = useRef(false);
  const isMulti = draft.structure === "base-nextjs";
  const minimal = draft.look === "minimal";
  const hero = draft.hero;
  const home = !isMulti || page === "home";
  const media = (placement: Placement) => {
    if (hero.kind === "none") return null;
    const occupied = hero.placement === placement;
    return (
      <div
        className={dragging ? "rounded-xl border-2 border-dashed border-pink-500 p-2" : ""}
        onDragOver={(event) => {
          if (dragging) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!dragging || event.dataTransfer.getData("text/plain") !== "rosa-hero") return;
          event.preventDefault();
          setDragging(false);
          onPlacement(placement);
        }}
      >
        {occupied && (
          <figure className="relative my-3">
            <HeroMedia key={hero.url} hero={hero} />
            <button
              type="button"
              draggable
              onPointerDown={(event) => {
                suppressTap.current = false;
                if (event.pointerType === "mouse") return;
                touch.current = { id: event.pointerId, startY: event.clientY, moved: false };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const gesture = touch.current;
                if (!gesture || gesture.id !== event.pointerId || Math.abs(gesture.startY - event.clientY) < 8) return;
                gesture.moved = true; setDragging(true);
              }}
              onPointerUp={(event) => {
                const gesture = touch.current;
                if (!gesture || gesture.id !== event.pointerId) return;
                touch.current = null; setDragging(false);
                if (!gesture.moved) return;
                suppressTap.current = true;
                const title = event.currentTarget.closest('[data-sid="hero"]')?.querySelector("h1")?.getBoundingClientRect();
                if (title) onPlacement(event.clientY < title.top + title.height / 2 ? "before-title" : "after-title");
              }}
              onPointerCancel={() => { touch.current = null; setDragging(false); }}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", "rosa-hero");
                setDragging(true);
              }}
              onDragEnd={() => setDragging(false)}
              onClick={(event) => {
                if (suppressTap.current && event.detail) { suppressTap.current = false; return; }
                onPlacement(placement === "before-title" ? "after-title" : "before-title");
              }}
              title="Dra till andra sidan om rubriken, eller klicka för att flytta"
              className="absolute top-2 right-2 inline-flex touch-none cursor-grab items-center gap-1 rounded-full border border-white/35 bg-black/75 px-3 py-2 text-xs font-medium text-white shadow-sm active:cursor-grabbing"
            >
              <GripVertical size={14} /> Flytta {hero.kind === "image" ? "bild" : "video"}{" "}
              {placement === "before-title" ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
            </button>
          </figure>
        )}
        {!occupied && dragging && (
          <span className="block py-2 text-center text-sm font-medium">
            Släpp {placement === "before-title" ? "före" : "efter"} rubriken
          </span>
        )}
      </div>
    );
  };
  function navigate(next: GuidePage, event: React.MouseEvent<HTMLButtonElement>) {
    if (isMulti) onPage(next);
    else
      event.currentTarget
        .closest(".lab-site")
        ?.querySelector('[data-sid="' + (next === "home" ? "hero" : next) + '"]')
        ?.scrollIntoView?.({ block: "start" });
  }
  return (
    <div className="px-5 pt-3 pb-5 @3xl:px-10">
      <nav
        aria-label={draft.target === "app" ? "Appens navigering" : "Kundsajtens meny"}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--s-line)] pb-2"
      >
        <button
          type="button"
          onClick={(event) => navigate("home", event)}
          className="mr-auto py-2 text-lg font-semibold tracking-tight"
        >
          {content.brand}{draft.target === "app" && " · Arbetsyta"}
        </button>
        {(["offer", "about"] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={(event) => navigate(key, event)}
            aria-current={isMulti && page === key ? "page" : undefined}
            className="min-h-9 text-xs underline-offset-4 hover:underline aria-[current=page]:underline"
          >
            {key === "offer" ? content.offerTitle : "Om oss"}
          </button>
        ))}
      </nav>
      {home && (
        <>
          {media("before-title")}
          <p className="mt-4 text-xs font-semibold tracking-[0.16em] text-[var(--s-accent)] uppercase">
            {content.hero.eyebrow} · {content.city}
          </p>
          <h1
            className="mt-2 max-w-[19ch] text-[2.1rem] leading-[1.04] tracking-tight text-balance @3xl:text-5xl"
            style={{ fontFamily: minimal ? "inherit" : "Georgia, serif" }}
          >
            {content.hero.title}
          </h1>
          {media("after-title")}
          <p className="mt-3 max-w-prose text-sm leading-relaxed text-[var(--s-muted)]">
            {content.hero.lead}
          </p>
          {draft.feature !== "none" && <button
            type="button"
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--s-accent)] px-4 py-2 text-sm font-semibold text-[var(--s-accent-text)]"
            onClick={(event) =>
              event.currentTarget
                .closest(".lab-site")
                ?.querySelector('[data-guide-feature="' + draft.feature + '"]')
                ?.scrollIntoView?.({ block: "nearest" })
            }
          >
            {FEATURES[draft.feature]} <ArrowRight size={14} />
          </button>}
        </>
      )}
    </div>
  );
}

function HeroMedia({ hero }: { hero: Hero }) {
  const [failed, setFailed] = useState(false);
  const frame = "block aspect-[2.55/1] w-full rounded-xl bg-[var(--s-line)] object-cover";
  if (failed)
    return (
      <p role="status" className="rounded-xl border border-[var(--s-line)] px-4 py-8 text-sm">
        Det gick inte att visa mediet. Välj en annan källa under Utseende.
      </p>
    );
  return hero.kind === "video" ? (
    <video
      className={frame}
      aria-label="Startsidans video"
      src={hero.url}
      poster={hero.url === DEMO_FILM ? PREVIEW_BACKDROP_POSTER_URL : undefined}
      controls
      playsInline
      preload="metadata"
      onError={() => setFailed(true)}
    />
  ) : (
    <Image
      className={frame}
      src={hero.url}
      width={1100}
      height={430}
      loading="eager"
      unoptimized
      alt="Miljöbild för startsidan"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

export function RosaFeature({
  content,
  feature,
}: {
  content: SiteContent;
  feature: Exclude<GuideDraft["feature"], "none">;
}) {
  const [slide, setSlide] = useState(0);
  const [result, setResult] = useState("");
  const lightbox = useRef<HTMLDialogElement>(null);
  const images = demoPhotos(content.kind);
  const caption = ["Miljön", "Detaljen"];
  return (
    <section
      data-guide-feature={feature}
      aria-label={FEATURES[feature]}
      className="mx-5 mb-5 rounded-2xl border border-[var(--s-line)] bg-[var(--s-surface)] p-4 @3xl:mx-10"
    >
      <h2 className="mb-3 flex items-center gap-2 text-xl font-semibold">
        {feature === "gallery-lightbox" && <ImagePlus size={19} />}
        {FEATURES[feature]}
      </h2>
      {feature === "gallery-lightbox" ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            {images.map((src, index) => (
              <button
                key={src}
                type="button"
                onClick={() => {
                  setSlide(index);
                  lightbox.current?.showModal();
                }}
                className="group relative overflow-hidden rounded-xl text-left"
              >
                <Image
                  alt=""
                  src={src}
                  width={550}
                  height={306}
                  unoptimized
                  loading="lazy"
                  className="aspect-[1.8] w-full object-cover motion-safe:transition-transform motion-safe:group-hover:scale-105"
                />
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-2 pt-5 text-xs text-white">
                  Öppna {caption[index].toLowerCase()}
                </span>
              </button>
            ))}
          </div>
          <dialog
            ref={lightbox}
            aria-label="Bildvisare"
            className="fixed inset-0 m-auto w-[min(90vw,800px)] rounded-2xl bg-[#17141b] p-3 text-white backdrop:bg-black/75"
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                setSlide((current) => 1 - current);
            }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <strong>{caption[slide]}</strong>
              <button
                type="button"
                aria-label="Stäng bildvisaren"
                onClick={() => lightbox.current?.close()}
                className="p-2"
              >
                <X size={18} />
              </button>
            </div>
            <Image
              src={images[slide]}
              width={1100}
              height={733}
              unoptimized
              alt={caption[slide]}
              className="max-h-[65dvh] w-full object-contain"
            />
            <button
              type="button"
              onClick={() => setSlide(1 - slide)}
              className="mt-2 rounded-full border border-white/35 px-3 py-2 text-sm"
            >
              Nästa bild
            </button>
          </dialog>
        </>
      ) : (
        <>
          <p className="mb-3 text-sm text-[var(--s-muted)]">
            {feature === "calcom-booking"
              ? "Demokalender. En Cal.com-länk behövs för riktiga tider."
              : "Demoformulär. Resend och en mottagaradress behövs för leverans."}
          </p>
          {feature === "calcom-booking" ? (
            <button
              type="button"
              className="rounded-full border px-4 py-2 text-sm"
              onClick={() => setResult("Exempeltiden 14.00 är vald. Ingen tid har reserverats.")}
            >
              <Play size={12} className="mr-1 inline" /> Prova en tid 14.00
            </button>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setResult("Formuläret är provat. Inget meddelande skickades.");
              }}
              className="flex flex-wrap gap-2"
            >
              <input
                aria-label="Din e-post"
                type="email"
                required
                placeholder="Din e-post"
                className="min-w-0 flex-auto rounded-lg border border-[var(--s-line)] px-3 py-2 text-sm"
              />
              <button className="rounded-full border px-4 py-2 text-sm" type="submit">
                Prova formuläret
              </button>
            </form>
          )}
          <AnimatePresence>
            {result && (
              <motion.p
                role="status"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="mt-2 text-sm"
              >
                {result}
              </motion.p>
            )}
          </AnimatePresence>
        </>
      )}
    </section>
  );
}
