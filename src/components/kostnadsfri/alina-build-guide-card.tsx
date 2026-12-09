"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  ALINA_BUILD_ANSWER_MAX,
  ALINA_BUILD_WAIT_NOTE,
  composeAlinaBuildRequest,
  type AlinaBuildAnswer,
  type AlinaBuildAnswers,
  type AlinaBuildGuide,
} from "@/lib/kostnadsfri/alina-build-guide";
import {
  clearAlinaBuildGuide,
  restoreAlinaBuildGuide,
  restoreAlinaBuildGuideFromSession,
  setAlinaBuildVoiceLine,
  updateAlinaBuildAnswers,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import { ALINA_BUILD_DONE_LINE, alinaBuildQuestionLine } from "@/lib/kostnadsfri/alina-build-voice";
import { AlinaPortrait } from "./alina-portrait";

/**
 * Alinas kort i byggaren under det första kampanjbygget (ägarbeslut 2026-12-09).
 * Medan bygget pågår visar hon råd om affären, ett i taget, och ställer korta
 * frågor om affären, en i taget: vad sajten ska hjälpa till med först, sedan
 * högst fyra till. När den första versionen finns blir alla svar ETT förslag på
 * första ändringen, och kunden skickar det själv med ett tryck.
 *
 * Kortet läser guiden ur `alina-build-guide-store`; texterna kommer färdiga från
 * servern (`alina-build-guide.ts`). Kundens egna ord stannar i lagret och
 * fliken: kortet skickar inga händelser, och inget skickas förrän kunden
 * trycker på «Skicka som nästa ändring». Under bygget finns ingen sådan knapp.
 * Knappen följer byggarens eget lås, som skrivfältet, och ett nekat förslag
 * kommer tillbaka med svaren.
 *
 * Rösten (J2): står byggkubens scen med Alina framme läser hon kortets frågor
 * och att förslaget är klart (`alina-build-voice.ts`) när kunden har slagit på
 * rösten med kubens reglage. Medan scenen syns lämnar kortet sitt porträtt. Råden
 * och svaren läses aldrig upp. Annars står allt bara i text.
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
  const [index, setIndex] = useState(0);
  /** The customer stepped through the tips or answered the question: the tips stop changing by themselves for good. */
  const [held, setHeld] = useState(false);
  /** Focus is inside the card. */
  const [focused, setFocused] = useState(false);
  /** The pointer moved inside the card within the last `ALINA_BUILD_POINTER_REST_MS`. */
  const [pointing, setPointing] = useState(false);
  const pointerRest = useRef<number | null>(null);
  const hidden = useSyncExternalStore(subscribeVisibility, isPageHidden, isPageHiddenOnServer);
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  const isCollapsed = collapsed ?? startCollapsed;

  // After a reload: the guide and the answers come back from this tab.
  useEffect(() => {
    restoreAlinaBuildGuideFromSession(chatId);
  }, [chatId]);

  // A new guide (a retried first build) starts from its first tip. The answers
  // live in the store, so a refused proposal comes back with them.
  const guide = active?.guide;
  const [shownGuide, setShownGuide] = useState(guide);
  if (guide && guide !== shownGuide) {
    setShownGuide(guide);
    setIndex(0);
    setHeld(false);
  }

  const finished = active?.phase === "finished";
  // A guide read back after a reload has no turn to follow in this page load:
  // a newer version than the draft is the finished build, once nothing runs.
  const built = Boolean(
    (finished || (active?.restored && !locked)) &&
    latestVersionId &&
    latestVersionId !== active?.baseVersionId,
  );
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

  // What Alina may say aloud now (J2): the question the open card stands on,
  // and once the first version is there, that the proposal is ready. Fixed
  // lines only, never the answers. The scene in the builder cube says a new
  // line only when the customer has turned the voice on and the scene shows.
  const voiceChat = active?.chatId ?? null;
  const voiceStep = active ? Math.min(Math.max(active.answers.step, 0), (guide?.questions.length ?? 0) + 1) : 0;
  const hasRequest = Boolean(active && guide && composeAlinaBuildRequest(guide, active.answers) !== null);
  const voiceKey = !voiceChat || !guide || isCollapsed ? null : built ? (hasRequest ? "klar" : null) : `fraga:${voiceStep}`;
  useEffect(() => {
    if (!voiceChat || !guide) return;
    setAlinaBuildVoiceLine(
      voiceChat,
      voiceKey === null ? null : voiceKey === "klar" ? ALINA_BUILD_DONE_LINE : alinaBuildQuestionLine(guide, voiceStep),
    );
  }, [voiceChat, guide, voiceKey, voiceStep]);
  // Byggkubens scen syns: den är Alina på skärmen, så kortet visar inget eget porträtt.
  const sceneOnScreen = useAlinaBuildGuideStore((state) => state.scenes > 0);

  if (!active || !guide) return null;
  // Between the end of the turn and the new version there is nothing to say.
  if (finished && !built) return null;

  const tip = guide.tips[shownIndex];
  // All answers as one proposal, made here and sent only by the customer's press.
  const request = composeAlinaBuildRequest(guide, active.answers);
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
        {sceneOnScreen ? null : <AlinaPortrait />}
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
        ) : null}

        {/* Frågan först: under bygget är den det enda kunden kan göra, så den ska synas utan rullning. */}
        <AlinaBuildQuestions
          guide={guide}
          answers={active.answers}
          built={built}
          onChange={(update) => {
            setHeld(true);
            updateAlinaBuildAnswers(active.chatId, update);
          }}
        />

        {built ? null : (
          <div className="border-t border-zinc-800 pt-2.5">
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

        {built && request ? (
          <div className="flex flex-col gap-2 border-t border-zinc-800 pt-2.5">
            <p className="text-xs font-medium tracking-wide text-brand-teal uppercase">Det här blir er första ändring</p>
            <p
              data-testid="alina-build-request"
              className="rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm whitespace-pre-line text-zinc-100"
            >
              {request}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={locked}
                className={`rounded-full bg-brand-teal px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${focus}`}
                onClick={() => {
                  const shown = active;
                  clearAlinaBuildGuide(shown.chatId);
                  void Promise.resolve(onRequest(request)).then((ran) => {
                    if (ran === false) restoreAlinaBuildGuide(shown);
                  });
                }}
              >
                Skicka som nästa ändring
              </button>
              <span className="text-xs text-zinc-400">Räknas som en ändring. Ni kan också skriva själva i chatten.</span>
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

const link = `rounded-full px-2 py-1 text-sm text-zinc-300 underline-offset-4 hover:text-white hover:underline ${focus}`;
const next = `shrink-0 rounded-full border border-brand-teal/60 px-3 py-1 text-sm font-medium text-zinc-50 hover:bg-brand-teal/15 ${focus}`;
const small = (selected: boolean) => chip(selected).replace("py-1.5", "py-1");

/** Bygget som pågår har fått sina instruktioner: svaren används i nästa version. */
export const ALINA_BUILD_QUESTIONS_NOTE =
  "Bygget som pågår har redan sina instruktioner. Era svar blir en ändring som ni skickar med ett tryck när första versionen är klar.";

/**
 * Frågorna en i taget: målfrågan och sedan följdfrågorna. Varje fråga går att
 * hoppa över. Svaren sparas i lagret direkt, så en omladdning eller ett nekat
 * förslag inte tappar dem; de lämnar aldrig webbläsaren härifrån.
 *
 * Tätt med flit: frågan, valen och knappen vidare ska rymmas utan rullning i
 * kortets kropp under bygget också i ett fönster på 1280×720. Därför står
 * räknaren och «Tillbaka» på frågans rad och knappen vidare i valens eller
 * fältets rad.
 */
function AlinaBuildQuestions({
  guide,
  answers,
  built,
  onChange,
}: {
  guide: AlinaBuildGuide;
  answers: AlinaBuildAnswers;
  built: boolean;
  onChange: (update: (answers: AlinaBuildAnswers) => AlinaBuildAnswers) => void;
}) {
  const promptId = useId();
  const total = 1 + guide.questions.length;
  const current = Math.min(Math.max(answers.step, 0), total);
  const goal = answers.goalId ? guide.goals.find((item) => item.id === answers.goalId) : undefined;
  const go = (target: number) => onChange((value) => ({ ...value, step: target }));
  const frame = "flex flex-col gap-1.5 border-zinc-800 not-first:border-t not-first:pt-2.5";
  const note = built ? null : <p className="text-xs text-zinc-400">{ALINA_BUILD_QUESTIONS_NOTE}</p>;

  if (current >= total) {
    return (
      <div className={frame} data-question="klar">
        {built ? null : <p className="text-sm text-zinc-200">Tack. Fler frågor har jag inte just nu.</p>}
        {note}
        <button type="button" className={`self-start ${link}`} onClick={() => go(0)}>
          Ändra svaren
        </button>
      </div>
    );
  }

  const item = current === 0 ? null : guide.questions[current - 1];
  const answer: AlinaBuildAnswer | undefined =
    item && Object.hasOwn(answers.questions, item.id) ? answers.questions[item.id] : undefined;
  const answered = item ? Boolean(answer) : Boolean(goal);
  const choices = item ? item.choices : guide.goals;
  const chosen = item ? (answer && "choiceId" in answer ? answer.choiceId : null) : (goal?.id ?? null);
  const setAnswer = (value: AlinaBuildAnswer | null) => {
    if (!item) return;
    onChange((previous) => {
      const questions = { ...previous.questions };
      if (value) questions[item.id] = value;
      else delete questions[item.id];
      return { ...previous, questions };
    });
  };
  const choose = (id: string) => {
    if (!item) onChange((previous) => ({ ...previous, goalId: previous.goalId === id ? undefined : id }));
    else setAnswer(chosen === id ? null : { choiceId: id });
  };
  const last = current === total - 1;
  const onward = (
    <button type="button" className={next} onClick={() => go(current + 1)}>
      {answered ? (last ? "Klar" : "Nästa fråga") : "Hoppa över"}
    </button>
  );

  return (
    <div role="group" aria-labelledby={promptId} className={frame} data-question={item ? item.id : "mal"}>
      <div className="flex items-start justify-between gap-2">
        <p id={promptId} aria-live="polite" className="text-sm font-medium text-zinc-100">
          {item ? item.prompt : guide.goalPrompt}
        </p>
        <div className="flex shrink-0 items-center gap-0.5 text-xs text-zinc-400">
          {current > 0 ? (
            <button
              type="button"
              className={`${icon} size-6`}
              aria-label="Förra frågan"
              onClick={() => go(current - 1)}
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
          {total > 1 ? (
            <span>
              <span className="sr-only">Fråga </span>
              {current + 1} av {total}
            </span>
          ) : null}
        </div>
      </div>
      {choices.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              aria-pressed={chosen === choice.id}
              className={small(chosen === choice.id)}
              onClick={() => choose(choice.id)}
            >
              {choice.label}
            </button>
          ))}
          {item ? null : onward}
        </div>
      ) : null}
      {item ? (
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            aria-label={item.freeTextLabel}
            maxLength={ALINA_BUILD_ANSWER_MAX}
            autoComplete="off"
            enterKeyHint={last ? "done" : "next"}
            placeholder={item.placeholder}
            value={answer && "text" in answer ? answer.text : ""}
            onChange={(event) => {
              const value = event.target.value.slice(0, ALINA_BUILD_ANSWER_MAX);
              if (value.trim()) setAnswer({ text: value });
              // Bara blanksteg: ett valt snabbval står kvar, en egen text töms.
              else if (!answer || "text" in answer) setAnswer(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                go(current + 1);
              }
            }}
            className={`min-w-0 flex-1 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1 text-sm text-zinc-50 placeholder:text-zinc-500 ${focus}`}
          />
          {onward}
        </div>
      ) : goal ? (
        <p aria-live="polite" className="text-sm text-zinc-300">
          {goal.advice}
        </p>
      ) : null}
      {note}
    </div>
  );
}
