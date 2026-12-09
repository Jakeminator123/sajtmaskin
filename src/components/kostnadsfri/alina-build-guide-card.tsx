"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { ALINA_BUILD_WAIT_NOTE, type AlinaBuildGoal } from "@/lib/kostnadsfri/alina-build-guide";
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

/**
 * Så länge visas ett råd innan nästa kommer av sig självt. Lugn takt: fyra råd
 * räcker drygt två minuter, och kortet stannar sedan på det sista.
 */
export const ALINA_BUILD_TIP_MS = 40_000;
/**
 * En pekare som vilar i kortet utan att röra sig håller råden stilla så här
 * länge. Annars fastnar kortet på första rådet när det dyker upp under en
 * pekare som bara råkar stå där (mätt 2026-12-09: «Råd 1 av 4» efter tre minuter).
 */
export const ALINA_BUILD_POINTER_REST_MS = 40_000;
/** Efter turen: så länge väntar kortet på att byggarens nya version ska synas. */
export const ALINA_BUILD_RESULT_GRACE_MS = 8_000;

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const isPageHidden = () => document.visibilityState === "hidden";
const isPageHiddenOnServer = () => false;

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
  const [index, setIndex] = useState(0);
  /** The customer stepped through the tips or answered the question: the tips stop changing by themselves for good. */
  const [held, setHeld] = useState(false);
  /** Focus is inside the card. */
  const [focused, setFocused] = useState(false);
  /** The pointer moved inside the card within the last `ALINA_BUILD_POINTER_REST_MS`. */
  const [pointing, setPointing] = useState(false);
  const pointerRest = useRef<number | null>(null);
  const hidden = useSyncExternalStore(subscribeVisibility, isPageHidden, isPageHiddenOnServer);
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
  const lastTip = Math.max((guide?.tips.length ?? 0) - 1, 0);
  const shownIndex = Math.min(index, lastTip);

  // One tip at a time, at a calm pace, and it stops on the last tip instead of
  // starting over. Each pause starts the wait again from the beginning. With
  // reduced motion the tips still change, only without the fade (globals.css).
  useEffect(() => {
    if (!active || finished || held || focused || pointing || hidden || isCollapsed || shownIndex >= lastTip) return;
    const timer = window.setTimeout(() => setIndex((value) => Math.min(value + 1, lastTip)), ALINA_BUILD_TIP_MS);
    return () => window.clearTimeout(timer);
  }, [active, finished, held, focused, pointing, hidden, isCollapsed, shownIndex, lastTip]);

  useEffect(
    () => () => {
      if (pointerRest.current !== null) window.clearTimeout(pointerRest.current);
    },
    [],
  );
  const stopPointing = () => {
    if (pointerRest.current !== null) window.clearTimeout(pointerRest.current);
    pointerRest.current = null;
    setPointing(false);
  };
  // Only a pointer that moves counts: a card that appears under a pointer
  // standing still (where «Bygg vår sajt» was) is not being read.
  const notePointer = () => {
    setPointing(true);
    if (pointerRest.current !== null) window.clearTimeout(pointerRest.current);
    pointerRest.current = window.setTimeout(stopPointing, ALINA_BUILD_POINTER_REST_MS);
  };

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

  const tip = guide.tips[shownIndex];
  const step = (delta: number) => {
    setHeld(true);
    setIndex((value) => (value + delta + guide.tips.length) % guide.tips.length);
  };
  // Datorn under bygget: uppe till höger, under förhandsvisningens verktygsrad.
  // Förhandsvisningens startruta («Sajten startar») står mitt i, och kortets
  // kropp slutar ovanför den även i ett lägre fönster. Klart bygge: nere till
  // höger, eller uppe under sidhuvudet när chattens skrivfält svävar längs
  // nederkanten. Mobil: under flikraden, så att chattens skrivfält och
  // cookie-remsan är fria.
  const place = built ? (avoidBottom ? "top" : "bottom") : "building";

  return (
    <aside
      aria-labelledby={headingId}
      data-testid="alina-build-guide"
      data-phase={built ? "done" : "building"}
      data-place={place === "bottom" ? "bottom" : "top"}
      className={`fx-fade-in fixed right-3 z-30 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col rounded-2xl border border-zinc-700 bg-zinc-950/95 text-zinc-100 shadow-2xl backdrop-blur-sm max-lg:top-24 lg:right-14 ${
        place === "building" ? "lg:top-24" : place === "top" ? "lg:top-20" : "lg:bottom-4"
      }`}
      onPointerMove={notePointer}
      onPointerLeave={stopPointing}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div className="flex items-center gap-3 px-3 py-2">
        <AlinaPortrait />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 id={headingId} className="text-sm font-semibold text-zinc-50">
            Alina
          </h2>
          {built ? (
            <p className="truncate text-xs text-zinc-400">Första versionen är klar</p>
          ) : (
            // Syns också i den hopfällda listen: utkastet är inte resultatet.
            <p className="mt-0.5 text-xs text-zinc-300">{ALINA_BUILD_WAIT_NOTE}</p>
          )}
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
            : `flex max-h-[min(32rem,calc(100dvh-14rem))] flex-col gap-2.5 overflow-y-auto overscroll-contain border-t border-zinc-800 px-3 pt-2.5 pb-2.5 ${
                place === "building"
                  ? // Under bygget: 6rem ovanför och kortets huvud (cirka 4,25rem). Kroppen
                    // slutar strax ovanför startrutans rubrik, som står cirka 3,2rem under
                    // fönstrets mitt (mätt i fyra storlekar); kortet får täcka rutans övre
                    // kant men aldrig rubriken eller brödtexten.
                    "lg:max-h-[max(8rem,min(32rem,calc(50dvh-7.75rem)))]"
                  : place === "top"
                    ? // Uppe under sidhuvudet: 5rem ovanför, kortets huvud och 15rem fritt nedanför.
                      "lg:max-h-[min(32rem,calc(100dvh-24rem))]"
                    : ""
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
                Råd {shownIndex + 1} av {guide.tips.length}
              </p>
              {guide.tips.length > 1 ? (
                <div className="-my-1 flex items-center">
                  <button type="button" className={icon} aria-label="Förra rådet" onClick={() => step(-1)}>
                    <ChevronLeft aria-hidden="true" className="size-4" />
                  </button>
                  <button type="button" className={icon} aria-label="Nästa råd" onClick={() => step(1)}>
                    <ChevronRight aria-hidden="true" className="size-4" />
                  </button>
                </div>
              ) : null}
            </div>
            {/* Råden byts av sig själva, så de läses inte upp varje gång (ingen aria-live); knapparna når alla. */}
            <div key={tip.id} className="fx-fade-in min-h-16">
              <p className="text-sm font-semibold text-zinc-50">{tip.title}</p>
              <p className="mt-1 text-sm leading-snug text-zinc-300">{tip.text}</p>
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
