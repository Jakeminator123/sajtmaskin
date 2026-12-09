"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { usePrefersReducedMotion } from "@/components/landing-v2/landing-hooks";
import type { AlinaBuildGoal } from "@/lib/kostnadsfri/alina-build-guide";
import {
  clearAlinaBuildGuide,
  restoreAlinaBuildGuide,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import { AlinaPortrait } from "./alina-portrait";

/**
 * Alinas kort i byggaren under det första kampanjbygget (ägarbeslut 2026-12-09).
 * Medan bygget pågår visar hon råd om affären, ett i taget, och frågar vad
 * sajten ska hjälpa till med först. När den första versionen finns föreslår hon
 * nästa ändring utifrån svaret, och kunden skickar den själv med ett tryck.
 *
 * Kortet läser guiden ur `alina-build-guide-store`; texterna kommer färdiga från
 * servern (`alina-build-guide.ts`). Inget modellanrop görs här, och inget
 * skickas förrän kunden trycker på «Skicka som nästa ändring». Knappen följer
 * byggarens eget lås, som skrivfältet, och ett nekat förslag kommer tillbaka.
 */

/** Så länge visas ett råd innan nästa kommer av sig självt. */
export const ALINA_BUILD_TIP_MS = 12_000;
/** Efter turen: så länge väntar kortet på att byggarens nya version ska synas. */
export const ALINA_BUILD_RESULT_GRACE_MS = 8_000;

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
const icon = `inline-flex size-8 items-center justify-center rounded-full text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40 ${focus}`;
const chip = (selected: boolean) =>
  `rounded-full border px-3 py-1.5 text-left text-sm transition-colors ${focus} ${
    selected
      ? "border-brand-teal/60 bg-brand-teal/15 text-zinc-50"
      : "border-zinc-700 bg-zinc-900/80 text-zinc-100 hover:border-brand-teal/50 hover:bg-zinc-800"
  }`;

export function AlinaBuildGuideCard({
  chatId,
  latestVersionId,
  locked,
  startCollapsed = false,
  avoidBottom = false,
  onRequest,
}: {
  chatId: string | null;
  latestVersionId: string | null;
  /** The builder's own interaction lock: a turn streams, or a version is being checked or repaired. */
  locked: boolean;
  /** On a phone the card starts as a small bar, so the chat and the preview stay visible. */
  startCollapsed?: boolean;
  /**
   * The chat is folded down and its composer floats along the bottom edge
   * (desktop): the card sits under the header instead and ends 15rem above the
   * bottom edge, which is the room the composer has in its default place.
   */
  avoidBottom?: boolean;
  /**
   * Sends the proposed next change as the customer's own message. `false`: the
   * turn was refused before anything was written, so the proposal is shown again.
   */
  onRequest: (text: string) => void | Promise<boolean | void>;
}) {
  const current = useAlinaBuildGuideStore((state) => state.current);
  const active = current && current.chatId === chatId ? current : null;
  const headingId = useId();
  const bodyId = useId();
  const goalId = useId();
  const reducedMotion = usePrefersReducedMotion();
  const [index, setIndex] = useState(0);
  /** The customer chose a tip, or is reading: the tips stop changing by themselves. */
  const [held, setHeld] = useState(false);
  const [paused, setPaused] = useState(false);
  const [goal, setGoal] = useState<AlinaBuildGoal | null>(null);
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  const isCollapsed = collapsed ?? startCollapsed;

  // A new guide (a retried first build) starts from its first tip. The same
  // guide coming back after a refused proposal keeps the chosen goal.
  const guide = active?.guide;
  const [shownGuide, setShownGuide] = useState(guide);
  if (guide && guide !== shownGuide) {
    setShownGuide(guide);
    setIndex(0);
    setHeld(false);
    setGoal(null);
  }

  const finished = active?.phase === "finished";
  const built = Boolean(finished && latestVersionId && latestVersionId !== active?.baseVersionId);
  const tipCount = guide?.tips.length ?? 0;

  useEffect(() => {
    if (!active || finished || held || paused || reducedMotion || isCollapsed || tipCount < 2) return;
    const timer = window.setInterval(() => setIndex((value) => (value + 1) % tipCount), ALINA_BUILD_TIP_MS);
    return () => window.clearInterval(timer);
  }, [active, finished, held, paused, reducedMotion, isCollapsed, tipCount]);

  // The turn is over but no new version came: the chat has said what happened,
  // so Alina has nothing to add. The wait covers the version list catching up.
  useEffect(() => {
    if (!finished || built || locked) return;
    const timer = window.setTimeout(() => clearAlinaBuildGuide(chatId ?? undefined), ALINA_BUILD_RESULT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [finished, built, locked, chatId]);

  if (!active || !guide) return null;
  // Between the end of the turn and the new version there is nothing to say.
  if (finished && !built) return null;

  const tip = guide.tips[Math.min(index, guide.tips.length - 1)];
  const step = (delta: number) => {
    setHeld(true);
    setIndex((value) => (value + delta + guide.tips.length) % guide.tips.length);
  };

  return (
    <aside
      aria-labelledby={headingId}
      data-testid="alina-build-guide"
      data-phase={built ? "done" : "building"}
      // Datorn: nere till höger över förhandsvisningen, bredvid högerkantens list.
      // Med hopfälld chatt svävar skrivfältet längs nederkanten, och då står
      // kortet uppe under sidhuvudet. Mobil: under flikraden, så att chattens
      // skrivfält och cookie-remsan är fria.
      data-place={avoidBottom ? "top" : "bottom"}
      className={`fx-fade-in fixed right-3 z-30 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col rounded-2xl border border-zinc-700 bg-zinc-950/95 text-zinc-100 shadow-2xl backdrop-blur-sm max-lg:top-24 lg:right-14 ${
        avoidBottom ? "lg:top-20" : "lg:bottom-4"
      }`}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div className="flex items-center gap-3 px-3 py-2.5">
        <AlinaPortrait />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 id={headingId} className="text-sm font-semibold text-zinc-50">
            Alina
          </h2>
          <p className="truncate text-xs text-zinc-400">
            {built ? "Första versionen är klar" : "Medan jag bygger er sajt"}
          </p>
        </div>
        <button
          type="button"
          className={icon}
          aria-expanded={!isCollapsed}
          aria-controls={bodyId}
          aria-label={isCollapsed ? "Visa Alinas råd" : "Fäll ihop Alinas råd"}
          onClick={() => setCollapsed(!isCollapsed)}
        >
          <ChevronDown aria-hidden="true" className={`size-4 transition-transform motion-reduce:transition-none ${isCollapsed ? "rotate-180" : ""}`} />
        </button>
        <button
          type="button"
          className={icon}
          aria-label="Stäng Alinas råd"
          onClick={() => clearAlinaBuildGuide(active.chatId)}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      <div id={bodyId} className={
          isCollapsed
            ? "hidden"
            : `flex max-h-[min(32rem,calc(100dvh-14rem))] flex-col gap-3 overflow-y-auto overscroll-contain border-t border-zinc-800 px-3 pt-3 pb-3 ${
                // Uppe under sidhuvudet: 5rem ovanför, kortets huvud och 15rem fritt nedanför.
                avoidBottom ? "lg:max-h-[min(32rem,calc(100dvh-24rem))]" : ""
              }`
        }>
        {built ? (
          <p className="text-sm text-zinc-200">
            Titta igenom den i lugn och ro. Det som behöver era egna uppgifter är markerat.
          </p>
        ) : (
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium tracking-wide text-brand-teal uppercase">
                Råd {Math.min(index, guide.tips.length - 1) + 1} av {guide.tips.length}
              </p>
              {guide.tips.length > 1 ? (
                <div className="flex items-center">
                  <button type="button" className={icon} aria-label="Förra rådet" onClick={() => step(-1)}>
                    <ChevronLeft aria-hidden="true" className="size-4" />
                  </button>
                  <button type="button" className={icon} aria-label="Nästa råd" onClick={() => step(1)}>
                    <ChevronRight aria-hidden="true" className="size-4" />
                  </button>
                </div>
              ) : null}
            </div>
            {/* Råden byts av sig själva, så de läses inte upp varje gång; knapparna når alla. */}
            <div key={tip.id} className="fx-fade-in min-h-24">
              <p className="text-sm font-semibold text-zinc-50">{tip.title}</p>
              <p className="mt-1 text-sm text-zinc-300">{tip.text}</p>
            </div>
          </div>
        )}

        <div role="group" aria-labelledby={goalId} className="flex flex-col gap-2 border-t border-zinc-800 pt-3">
          <p id={goalId} className="text-sm font-medium text-zinc-100">
            {guide.goalPrompt}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {guide.goals.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={goal?.id === item.id}
                className={chip(goal?.id === item.id)}
                onClick={() => {
                  setHeld(true);
                  setGoal(goal?.id === item.id ? null : item);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div aria-live="polite" className="flex flex-col gap-2">
            {goal ? (
              <>
                <p className="text-sm text-zinc-300">{goal.advice}</p>
                {built ? (
                  <>
                    <p className="rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100">
                      {goal.request}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={locked}
                        className={`rounded-full bg-brand-teal px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${focus}`}
                        onClick={() => {
                          const shown = active;
                          clearAlinaBuildGuide(shown.chatId);
                          void Promise.resolve(onRequest(goal.request)).then((ran) => {
                            if (ran === false) restoreAlinaBuildGuide(shown);
                          });
                        }}
                      >
                        Skicka som nästa ändring
                      </button>
                      <span className="text-xs text-zinc-400">Räknas som en ändring. Ni kan också skriva själva i chatten.</span>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-zinc-400">
                    När den första versionen är klar föreslår jag en ändring för det, som ni skickar med ett tryck.
                  </p>
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>
    </aside>
  );
}
