"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bot, Check, Plus } from "lucide-react";
import { AlinaStage } from "@/components/avatar/alina-stage";
import {
  ALINA_FREE_TEXT_MAX,
  alinaClosingLine,
  alinaQuestionCountText,
  type AlinaQuestion,
  type AlinaQuestionId,
  type AlinaStart,
} from "@/lib/kostnadsfri/alina-questions";
import {
  ALINA_CLEAN_START_LINE,
  alinaPlanLine,
  buildAlinaPlan,
  type AlinaPlanSection,
} from "@/lib/kostnadsfri/alina-plan";
import { alinaCurrentVoiceLine } from "@/lib/kostnadsfri/alina-voice-lines";

/**
 * Alinas steg på förslagssidan i direktlänksflödet: en kort, manusstyrd chatt
 * med högst tre frågor innan bygget startar (beslut D2). Frågorna kommer
 * färdiga från servern (`buildAlinaStart`); här finns ingen modell och inget
 * anrop förrän kunden trycker på «Bygg vår sajt». När frågorna är klara visar
 * hon sin byggplan (`alina-plan.ts`): delarna sajten får, förvalda efter
 * branschtema och svar, som kunden kan ta bort eller lägga till.
 *
 * Utseendet är Alinas från byggaren: robotmärket i teal och namnet över
 * repliken (`SajtagentRow`). På mobil är panelen ett bottenark som aldrig
 * täcker hela förslaget; från `sm` är den ett kort i hörnet.
 */

export const ALINA_PANEL_LABEL = "Alina, Sajtmaskins sajtagent";

/** Ett svar som det visas i chatten. `label` är det kunden ser i sin bubbla. */
export type AlinaAnswerDraft = {
  questionId: AlinaQuestionId;
  choiceId?: string;
  text?: string;
  skipped?: true;
  label: string;
};

/** Svaret som det skickas till servern (`alinaAnswerInputSchema`). */
export type AlinaAnswerPayload =
  | { questionId: AlinaQuestionId; choiceId: string }
  | { questionId: AlinaQuestionId; text: string }
  | { questionId: AlinaQuestionId; skipped: true };

export function alinaAnswerPayload(answer: AlinaAnswerDraft): AlinaAnswerPayload {
  if (answer.skipped) return { questionId: answer.questionId, skipped: true };
  if (answer.choiceId) return { questionId: answer.questionId, choiceId: answer.choiceId };
  return { questionId: answer.questionId, text: (answer.text ?? "").slice(0, ALINA_FREE_TEXT_MAX) };
}

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
// 44 px tryckyta på mobil, som resten av förslagssidan.
const tap = "max-sm:min-h-11";
const primary = `rounded-full bg-brand-teal px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${tap} ${focus}`;
const secondary = `rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const choiceButton = `rounded-full border border-zinc-600 bg-zinc-900 px-3.5 py-2 text-left text-sm hover:border-brand-teal/60 hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const quiet = `rounded-full px-3 py-2 text-sm text-zinc-300 underline-offset-4 hover:text-white hover:underline disabled:opacity-50 ${tap} ${focus}`;
const alinaBubble = "rounded-2xl rounded-tl-sm bg-zinc-900 px-3 py-2 text-sm text-zinc-100";
const userBubble =
  "ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-sm bg-brand-teal/15 px-3 py-2 text-sm text-zinc-100 ring-1 ring-brand-teal/30";

/** Alinas märke, samma som i byggarens chatt. */
export function AlinaMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-teal/15 text-brand-teal ring-1 ring-brand-teal/30"
    >
      <Bot className="size-4" />
    </span>
  );
}

function AlinaSheet({
  children,
  compact = false,
  split = false,
  tall = false,
  action,
}: {
  children: ReactNode;
  compact?: boolean;
  /** Samtalet rullar för sig och svarsknapparna står kvar längst ned i arket. */
  split?: boolean;
  /**
   * Med Alinas scen (H30 PR B): högre ark på mobil, så att frågan och svaren ryms
   * under den. Aldrig högre än ytan arket står i, så att arkets huvud inte klipps
   * när cookie-remsan och rubrikraden tar plats.
   */
  tall?: boolean;
  /** Sist i arkets huvud, till exempel knappen som stänger av rösten. */
  action?: ReactNode;
}) {
  return (
    <aside
      aria-label={ALINA_PANEL_LABEL}
      data-testid="alina-start-panel"
      className={`absolute inset-x-0 bottom-0 z-10 flex flex-col gap-3 ${split ? "overflow-hidden" : "overflow-y-auto overscroll-contain"} rounded-t-2xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 shadow-2xl sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[24rem] sm:rounded-2xl ${compact ? "max-h-[40dvh]" : tall ? "max-h-[min(84dvh,100%)]" : "max-h-[60dvh]"} sm:max-h-[calc(100%-2rem)]`}
    >
      <div className="flex items-center gap-2">
        <AlinaMark />
        <div className="min-w-0 leading-tight">
          <p className="text-sm font-semibold">Alina</p>
          <p className="text-xs text-zinc-400">Sajtmaskins sajtagent</p>
        </div>
        {action ? <div className="ml-auto shrink-0">{action}</div> : null}
      </div>
      {children}
    </aside>
  );
}

/** Innan sidans tillstånd har kommit: inget blinkar, Alina skriver. */
export function AlinaWaiting() {
  return (
    <AlinaSheet compact>
      <p role="status" className="fx-shimmer-text text-sm">
        Alina skriver …
      </p>
    </AlinaSheet>
  );
}

/** Återbesök när sajten redan ligger i byggaren: inga frågor, en tydlig väg in. */
export function AlinaReturning({
  companyName,
  busy,
  error,
  onContinue,
  onDismiss,
}: {
  companyName: string;
  busy: boolean;
  error?: string;
  onContinue: () => void;
  onDismiss: () => void;
}) {
  return (
    <AlinaSheet compact>
      <p aria-live="polite" className={alinaBubble}>
        Välkommen tillbaka. Sajten för {companyName} ligger i byggaren och väntar på er.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={onContinue} disabled={busy}>
          {busy ? "Öppnar byggaren …" : "Fortsätt där ni slutade"}
        </button>
        <button type="button" className={secondary} onClick={onDismiss} disabled={busy}>
          Titta på utkastet
        </button>
      </div>
    </AlinaSheet>
  );
}

/**
 * The line by the build button. `remaining` is the page's count of free changes
 * before the builder exists; the first build takes one of them, so the visitor
 * keeps `remaining - 1` afterwards. Never a negative or larger number.
 */
function firstBuildText(remaining: number): string {
  const left = Math.min(3, Math.max(0, Math.floor(Number.isFinite(remaining) ? remaining : 0)));
  if (left >= 3) return "Det första bygget ingår utan kostnad. Efter det har ni två fria ändringar kvar.";
  if (left === 2) return "Det första bygget ingår utan kostnad. Efter det har ni en fri ändring kvar.";
  if (left === 1) return "Det första bygget ingår utan kostnad och använder den sista fria ändringen.";
  return "De fria ändringarna är redan använda, så bygget startar inte av sig självt. Utkastet öppnas i byggaren, där ni kan fortsätta.";
}

function AnswerBubble({ answer }: { answer: AlinaAnswerDraft }) {
  if (answer.skipped) {
    return <p className="ml-auto w-fit px-1 text-xs text-zinc-400 italic">Hoppade över</p>;
  }
  return <p className={userBubble}>{answer.label}</p>;
}

function FreeText({
  question,
  onSubmit,
}: {
  question: AlinaQuestion;
  onSubmit: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const inputId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.replace(/\s+/g, " ").trim().slice(0, ALINA_FREE_TEXT_MAX);
    if (!text) return;
    onSubmit(text);
    setDraft("");
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-xs text-zinc-400">
        {question.freeTextLabel}
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          type="text"
          value={draft}
          maxLength={ALINA_FREE_TEXT_MAX}
          placeholder={question.freeTextPlaceholder}
          onChange={(event) => setDraft(event.target.value)}
          className={`min-w-0 flex-1 rounded-full border border-zinc-600 bg-zinc-900 px-4 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 ${tap} ${focus}`}
        />
        <button type="submit" className={secondary} disabled={!draft.trim()}>
          Skicka
        </button>
      </div>
    </form>
  );
}

/** The visitor's changes to Alina's plan: section id to on or off. Unchanged sections keep her choice. */
export type AlinaPlanToggles = Readonly<Record<string, boolean>>;

function planAnswers(answers: AlinaAnswerDraft[]) {
  return answers.map((answer) => ({ questionId: answer.questionId, choiceId: answer.choiceId }));
}

/** The plan's sections as they stand after the visitor's changes. */
/** What Alina's plan is chosen from: the draft's theme and its subtype. */
export function alinaPlanSite(start: Pick<AlinaStart, "planTheme" | "planVariant">) {
  return { template: start.planTheme, variant: start.planVariant };
}

export function alinaChosenSections(
  start: Pick<AlinaStart, "planTheme" | "planVariant">,
  answers: AlinaAnswerDraft[],
  toggles: AlinaPlanToggles,
): AlinaPlanSection[] {
  return buildAlinaPlan(alinaPlanSite(start), planAnswers(answers)).map((section) => ({
    ...section,
    selected: section.locked ? true : (toggles[section.id] ?? section.selected),
  }));
}

const planChip = (selected: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm ${tap} ${focus} ${
    selected
      ? "border-brand-teal/50 bg-brand-teal/15 text-zinc-100"
      : "border-dashed border-zinc-600 text-zinc-400 hover:border-zinc-400 hover:text-zinc-200"
  } disabled:cursor-default`;

function AlinaPlan({
  sections,
  disabled,
  onToggle,
}: {
  sections: AlinaPlanSection[];
  disabled: boolean;
  onToggle: (id: string, selected: boolean) => void;
}) {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} data-testid="alina-plan" className="flex flex-col gap-2">
      <p id={headingId} className="text-xs font-medium text-zinc-300">
        Sajtens delar
      </p>
      <div className="flex flex-wrap gap-1.5">
        {sections.map((section) => (
          <button
            key={section.id}
            type="button"
            aria-pressed={section.selected}
            // A locked part is always in: pressing it changes nothing, and it says so.
            title={section.locked ? "Finns alltid med" : undefined}
            disabled={disabled || section.locked}
            className={planChip(section.selected)}
            onClick={() => onToggle(section.id, !section.selected)}
          >
            {section.selected ? (
              <Check aria-hidden="true" className="size-3.5 text-brand-teal" />
            ) : (
              <Plus aria-hidden="true" className="size-3.5" />
            )}
            {section.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The handover to the builder, over the draft, while the builder opens: what
 * Alina takes with her and what the first build is. The panel stays where it
 * is and says «Jag startar bygget nu …».
 */
export function AlinaHandoff({
  companyName,
  answered,
  parts,
}: {
  companyName: string;
  /** How many questions got an answer (not skipped). */
  answered: number;
  /** «Startsida, Tjänster och Kontakt», or empty without a plan. */
  parts: string;
}) {
  const steps = [
    answered > 0
      ? `${answered === 1 ? "Ert svar" : `Era ${answered === 2 ? "två" : "tre"} svar`} följer med till byggaren`
      : "Uppgifterna ur registret följer med till byggaren",
    parts ? `Sajten får ${parts}` : "Utkastets färger och ton följer med som förlaga",
  ];
  return (
    <div
      data-testid="alina-handoff"
      className="fx-fade-in pointer-events-none absolute inset-0 z-[5] flex items-start justify-center bg-zinc-950/70 p-4 backdrop-blur-[2px] sm:items-center sm:pr-[26rem]"
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 shadow-2xl sm:p-5">
        <p className="text-xs font-medium tracking-wide text-brand-teal uppercase">Alina lämnar över till byggaren</p>
        <p className="mt-1 text-base font-semibold sm:text-lg">Första versionen av sajten för {companyName}</p>
        <ol className="mt-3 flex flex-col gap-2 text-sm sm:mt-4 sm:gap-2.5">
          {steps.map((step) => (
            <li key={step} className="flex items-start gap-2.5">
              <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-brand-teal/15 text-brand-teal ring-1 ring-brand-teal/30">
                <Check aria-hidden="true" className="size-3" />
              </span>
              <span>{step}</span>
            </li>
          ))}
          <li className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center">
              <span className="size-2.5 animate-pulse rounded-full bg-brand-teal motion-reduce:animate-none" />
            </span>
            <span className="fx-shimmer-text">Byggaren öppnas och bygget startar</span>
          </li>
        </ol>
        <p className="mt-3 border-t border-zinc-800 pt-3 text-xs text-zinc-400 sm:mt-4">{ALINA_CLEAN_START_LINE}</p>
      </div>
    </div>
  );
}

export function AlinaStartPanel({
  start,
  answers,
  remaining,
  building,
  error,
  onAnswer,
  onBuild,
  onPeek,
  planToggles,
  onPlanToggle,
  returning = false,
  voice = false,
  onVoiceUnavailable,
}: {
  start: AlinaStart;
  answers: AlinaAnswerDraft[];
  /** Free changes left before the builder exists (the page's state call). */
  remaining: number;
  building: boolean;
  error?: string;
  onAnswer: (answer: AlinaAnswerDraft) => void;
  onBuild: () => void;
  onPeek: () => void;
  /** The visitor's changes to Alina's plan. The page keeps them, so a failed start loses nothing. */
  planToggles: AlinaPlanToggles;
  onPlanToggle: (id: string, selected: boolean) => void;
  /** Shown again after «Titta på utkastet först»: take focus, do not re-announce the log. */
  returning?: boolean;
  /**
   * Alina's scene says her lines aloud (H30 PR B): the page's state offered
   * voice and `/api/alina/config` answered on. A complement to the text log.
   */
  voice?: boolean;
  /** The scene cannot speak (cap, talserver error): the page goes on in text. */
  onVoiceUnavailable?: () => void;
}) {
  const { intro, questions } = start;
  const current: AlinaQuestion | undefined = questions[answers.length];
  const done = !current;
  const free = remaining >= 1;
  // The plan comes when the questions are done and a build will start. Without
  // a free change the builder only opens, so there is nothing to plan.
  const plan = useMemo(
    () => (done && free ? alinaChosenSections(start, answers, planToggles) : []),
    [done, free, start, answers, planToggles],
  );
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const buildRef = useRef<HTMLButtonElement>(null);
  const answeredCount = useRef(returning ? -1 : answers.length);
  const logRef = useRef<HTMLDivElement>(null);
  // A live region only announces what is added after it exists. The log mounts
  // empty and gets the greeting and the first question on the next tick, so a
  // screen reader reads them too, not only the later replies. Back from a look at
  // the draft the log is filled at once, so the conversation is not read again.
  const [announced, setAnnounced] = useState(returning);
  useEffect(() => {
    if (announced) return;
    const timer = window.setTimeout(() => setAnnounced(true), 0);
    return () => window.clearTimeout(timer);
  }, [announced]);

  // Samtalet rullar för sig, så den senaste repliken (frågan som gäller nu) syns
  // ovanför svarsknapparna även på en liten skärm.
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [answers.length, building, error, announced]);

  // Loggens höjd ändras när scenen kommer eller går och när cookie-remsan
  // försvinner. Den senaste repliken ska synas då också.
  useEffect(() => {
    const log = logRef.current;
    if (!log || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  // Fokus följer samtalet efter varje svar, men tas aldrig vid första visningen.
  // Back from a look at the draft (`returning`, count starts at -1) focus returns
  // at once to where the conversation stands.
  useEffect(() => {
    if (answeredCount.current === answers.length) return;
    answeredCount.current = answers.length;
    (done ? buildRef.current : headingRef.current)?.focus();
  }, [answers.length, done]);

  const spoken = alinaCurrentVoiceLine(start, answers, free);
  const reply = useMemo(() => ({ id: spoken.id, text: spoken.text, summary: false }), [spoken.id, spoken.text]);

  return (
    <AlinaSheet
      split
      // While the builder opens, the sheet is low on a phone so the handover above it is seen whole.
      compact={building && plan.length > 0}
      // The plan needs room below the conversation, as the scene does above it.
      tall={voice || plan.length > 0}
      action={
        voice ? (
          <button
            type="button"
            // Knappen försvinner med scenen, så fokus går till det som gäller nu.
            onClick={() => {
              onVoiceUnavailable?.();
              (done ? buildRef.current : headingRef.current)?.focus();
            }}
            className={`rounded-full px-3 py-1 text-xs font-medium text-zinc-300 underline-offset-4 hover:text-white hover:underline ${tap} ${focus}`}
          >
            Stäng av rösten
          </button>
        ) : undefined
      }
    >
      {voice ? (
        // Between the sheet's head and the log, small enough that the answers stay
        // visible on a small phone. Back from the draft the current line is silent.
        <AlinaStage
          reply={reply}
          draft=""
          userTurn={spoken.id}
          maxHeight="min(9rem, 14dvh)"
          onUnavailable={onVoiceUnavailable}
          skipWelcome
          speakInitialReply={!returning}
        />
      ) : null}
      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-1"
      >
        {announced ? (
          <>
            {/* Hälsningen är en replik, så att frågan syns direkt även på en liten skärm. */}
            <div className={`${alinaBubble} flex flex-col gap-1`}>
              {intro.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              {/* What she knows from the register, so the company sees what the site is made from. */}
              {intro.facts.length > 0 ? (
                <dl
                  aria-label="Det här vet jag om er ur registret"
                  className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 border-t border-zinc-800 pt-2 text-xs"
                >
                  {intro.facts.map((fact) => (
                    <div key={fact.label} className="contents">
                      <dt className="text-zinc-400">{fact.label}</dt>
                      <dd className="text-zinc-200">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {questions.length > 0 ? <p>{alinaQuestionCountText(questions.length, free, start.personal)}</p> : null}
            </div>
            {answers.map((answer, index) => {
              const question = questions[index];
              if (!question) return null;
              return (
                <div key={question.id} className="flex flex-col gap-2">
                  <p className={alinaBubble}>{question.prompt}</p>
                  <AnswerBubble answer={answer} />
                </div>
              );
            })}
            {current ? (
              <h2
                id={headingId}
                ref={headingRef}
                tabIndex={-1}
                className={`${alinaBubble} font-medium outline-none`}
              >
                {current.prompt}
              </h2>
            ) : (
              <>
                <p className={alinaBubble}>{alinaClosingLine(free, answers.some((answer) => !answer.skipped))}</p>
                {/* Shown, never said aloud: the scene's script is the closing line. */}
                {plan.length > 0 ? (
                  <p className={alinaBubble}>
                    {alinaPlanLine(
                      alinaPlanSite(start),
                      planAnswers(answers),
                      plan.filter((section) => section.selected).map((section) => section.id),
                    )}
                  </p>
                ) : null}
              </>
            )}
            {building ? (
              <p className={`${alinaBubble} fx-shimmer-text`}>
                {remaining < 1 ? "Jag öppnar byggaren nu …" : "Jag startar bygget nu …"}
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      {current ? (
        <div className="flex shrink-0 flex-col gap-3">
          <div role="group" aria-labelledby={headingId} className="flex flex-wrap gap-2">
            {current.choices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                className={choiceButton}
                onClick={() => onAnswer({ questionId: current.id, choiceId: choice.id, label: choice.label })}
              >
                {choice.label}
              </button>
            ))}
          </div>
          <FreeText
            key={current.id}
            question={current}
            onSubmit={(text) => onAnswer({ questionId: current.id, text, label: text })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={secondary}
              onClick={() => onAnswer({ questionId: current.id, skipped: true, label: "Hoppade över" })}
            >
              Hoppa över
            </button>
            <button type="button" className={quiet} onClick={onPeek}>
              Titta på utkastet först
            </button>
          </div>
        </div>
      ) : (
        <div className="flex shrink-0 flex-col gap-2">
          {plan.length > 0 ? (
            // On a phone the handover card shows the plan while the builder opens.
            <div className={building ? "max-sm:hidden" : undefined}>
              <AlinaPlan sections={plan} disabled={building} onToggle={onPlanToggle} />
            </div>
          ) : null}
          <p className={`text-xs text-zinc-400${building && plan.length > 0 ? " max-sm:hidden" : ""}`}>
            {plan.length > 0 ? `${ALINA_CLEAN_START_LINE} ` : null}
            {firstBuildText(remaining)}
          </p>
          {error ? (
            <p role="alert" className="text-sm text-red-300">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button ref={buildRef} type="button" className={primary} onClick={onBuild} disabled={building}>
              {/* No free change left: the build does not start by itself, so the button only opens. */}
              {remaining < 1
                ? building ? "Öppnar byggaren …" : "Öppna i byggaren"
                : building ? "Startar bygget …" : "Bygg vår sajt"}
            </button>
            {!building ? (
              <button type="button" className={quiet} onClick={onPeek}>
                Titta på utkastet först
              </button>
            ) : null}
          </div>
        </div>
      )}
    </AlinaSheet>
  );
}

/** Kvar när kunden tittar på utkastet: samma Alina, ett tryck bort. */
export function AlinaReturnButton({ onReturn }: { onReturn: () => void }) {
  // It replaces the panel whose button had focus, so focus moves here instead of to <body>.
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onReturn}
      className={`absolute right-3 bottom-3 z-10 inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-950 py-1.5 pr-4 pl-1.5 text-sm font-medium text-zinc-100 shadow-2xl hover:bg-zinc-900 sm:right-4 sm:bottom-4 ${tap} ${focus}`}
    >
      <AlinaMark />
      Tillbaka till Alina
    </button>
  );
}
