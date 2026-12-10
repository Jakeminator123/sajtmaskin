"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Image from "next/image";
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, Sparkles } from "lucide-react";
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
  ALINA_ONE_PAGE_HINT,
  ALINA_ONE_PAGE_LABEL,
  alinaPlanLabels,
  alinaPlanLine,
  buildAlinaPlan,
  type AlinaPlanSection,
} from "@/lib/kostnadsfri/alina-plan";
import {
  ALINA_FUNCTION_SUGGESTED,
  ALINA_FUNCTIONS_HEADING,
  ALINA_FUNCTIONS_NOTE,
  ALINA_FUNCTIONS_SHOWN,
  alinaFunctionBadge,
  alinaFunctionRow,
} from "@/lib/kostnadsfri/alina-functions";
import { ALINA_STYLES, type AlinaStyleId } from "@/lib/kostnadsfri/alina-style";
import { alinaCurrentVoiceLine } from "@/lib/kostnadsfri/alina-voice-lines";
import {
  DRAFT_LAYOUTS,
  draftLookLayout,
  draftLookPalette,
  type DraftLookColours,
  type DraftLookId,
  type DraftLookOption,
} from "@/lib/kostnadsfri/draft-look";
import { ALINA_PORTRAIT_SRC, AlinaPortrait } from "./alina-portrait";

/**
 * Alinas kub på förslagssidan i direktlänksflödet (ägarbeslut 2026-12-09):
 * byggarens kub utvikt till sex sidor över utkastet, i samma ordning som
 * `cube-model.ts`. Alina är toppen (avatarpolen), hennes högst tre frågor
 * (beslut D2) och byggarens stilval är de fyra sidorna runt om, och ritningen
 * med sajtens delar och byggknappen är botten (sajtkartans pol).
 *
 * Alla sidor syns på en gång på en dator, så ett svar går att ändra och bygget
 * går att starta när som helst: det som inte är ifyllt väljer Alina. På mobil
 * visas en sida i taget i ett bottenark som aldrig täcker hela utkastet. När
 * bygget startar viks sidorna ihop till kuben som följer med in i byggaren.
 *
 * Frågorna, planen och stilarna kommer färdiga från `src/lib/kostnadsfri/`;
 * här finns ingen modell och inget anrop förrän kunden trycker på «Bygg vår sajt».
 * Stilsidan har också väljaren för utkastets sex utseenden (`draft-look.ts`);
 * sidan ritar om utkastet i webbläsaren när kunden väljer ett.
 */

export const ALINA_PANEL_LABEL = "Alina, Sajtmaskins sajtagent";

/** Tailwind's `sm`: from here the net is a grid (`sm:grid`), below it the paged sheet. */
const NET_GRID_QUERY = "(min-width: 40rem)";

/** Ett svar som det visas på sin sida. `label` är det kunden ser. */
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

/** The visitor's changes to Alina's plan: section id to on or off. Unchanged sections keep her choice. */
export type AlinaPlanToggles = Readonly<Record<string, boolean>>;

function planAnswers(answers: ReadonlyArray<AlinaAnswerDraft>) {
  return answers.map((answer) => ({ questionId: answer.questionId, choiceId: answer.choiceId }));
}

/** What Alina's plan is chosen from: the draft's theme and its subtype. */
function alinaPlanSite(start: Pick<AlinaStart, "planTheme" | "planVariant">) {
  return { template: start.planTheme, variant: start.planVariant };
}

/** The plan's sections as they stand after the visitor's changes. */
export function alinaChosenSections(
  start: Pick<AlinaStart, "planTheme" | "planVariant">,
  answers: ReadonlyArray<AlinaAnswerDraft>,
  toggles: AlinaPlanToggles,
): AlinaPlanSection[] {
  return buildAlinaPlan(alinaPlanSite(start), planAnswers(answers)).map((section) => ({
    ...section,
    selected: section.locked ? true : (toggles[section.id] ?? section.selected),
  }));
}

/** The answers in the questions' own order, up to the first question without one. */
function alinaAnsweredPrefix(
  questions: ReadonlyArray<AlinaQuestion>,
  answers: ReadonlyArray<AlinaAnswerDraft>,
): AlinaAnswerDraft[] {
  const prefix: AlinaAnswerDraft[] = [];
  for (const question of questions) {
    const answer = answers.find((item) => item.questionId === question.id);
    if (!answer) break;
    prefix.push(answer);
  }
  return prefix;
}

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
// 44 px tryckyta på mobil, som resten av förslagssidan.
const tap = "max-sm:min-h-11";
const primary = `rounded-full bg-brand-teal px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${tap} ${focus}`;
const secondary = `rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const quiet = `rounded-full px-3 py-2 text-sm text-zinc-300 underline-offset-4 hover:text-white hover:underline disabled:opacity-50 ${tap} ${focus}`;
const chip = (selected: boolean) =>
  `rounded-xl border px-3 py-1.5 text-left text-sm transition-colors disabled:opacity-50 ${tap} ${focus} ${
    selected
      ? "border-brand-teal/60 bg-brand-teal/15 text-zinc-50"
      : "border-zinc-700 bg-zinc-900/80 text-zinc-100 hover:border-brand-teal/50 hover:bg-zinc-800"
  }`;
const bubble = "rounded-2xl rounded-tl-sm bg-zinc-900 px-3 py-2 text-sm text-zinc-100";

const BOX_FACES = [
  "rotateY(0deg)",
  "rotateY(90deg)",
  "rotateY(180deg)",
  "rotateY(270deg)",
  "rotateX(90deg)",
  "rotateX(-90deg)",
] as const;

/** The small cube the six sides fold into: the builder's cube, with Alina on the front. */
export function AlinaCubeMark({ size = 56 }: { size?: number }) {
  const half = size / 2;
  return (
    <span
      aria-hidden="true"
      data-testid="alina-cube-mark"
      className="inline-block shrink-0 [perspective:520px]"
      style={{ width: size, height: size }}
    >
      <span className="fx-cube-box relative block size-full">
        {BOX_FACES.map((turn, index) => (
          <span
            key={turn}
            className="absolute inset-0 overflow-hidden rounded-lg border border-brand-teal/50 bg-zinc-950/85 shadow-[inset_0_0_18px_hsl(var(--brand-teal)/0.18)]"
            style={{ transform: `${turn} translateZ(${half}px)` }}
          >
            {index === 0 ? (
              <Image src={ALINA_PORTRAIT_SRC} alt="" width={size} height={size} className="size-full object-cover object-top" />
            ) : null}
          </span>
        ))}
      </span>
    </span>
  );
}

/** The ring's columns on a wide screen, by its number of sides. Whole class names, so Tailwind sees them. */
const RING_COLUMNS: Record<number, string> = {
  1: "lg:grid-cols-1",
  2: "lg:grid-cols-2",
  3: "lg:grid-cols-3",
  4: "lg:grid-cols-4",
};

type SidePlace = { kind: "top" } | { kind: "bottom" } | { kind: "ring"; column: number; columns: number };

/**
 * Where a side folds to when the net closes: the ring's sides toward the
 * middle, turned around the edge they share, and the two poles down and up.
 */
function foldVars(index: number, place: SidePlace): CSSProperties {
  if (place.kind === "ring") {
    const fromMiddle = place.column - (place.columns - 1) / 2;
    return {
      "--cube-i": index,
      "--cube-x": `${-fromMiddle * 100}%`,
      "--cube-ry": `${-fromMiddle * 52}deg`,
    } as CSSProperties;
  }
  return {
    "--cube-i": index,
    "--cube-y": place.kind === "top" ? "90%" : "-90%",
    "--cube-rx": place.kind === "top" ? "-72deg" : "72deg",
  } as CSSProperties;
}

function Side({
  index,
  total,
  place,
  name,
  title,
  done,
  current = false,
  labelledBy,
  action,
  footer,
  children,
}: {
  index: number;
  total: number;
  place: SidePlace;
  name: string;
  title: string;
  done?: boolean;
  /** The side Alina waits on: the first question without an answer. */
  current?: boolean;
  labelledBy: string;
  /** Stands at the right of the side's label row while the side is not done. */
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  // The poles lie across the whole net, like the lid and the base of the box.
  const pole = place.kind !== "ring";
  return (
    <section
      aria-labelledby={labelledBy}
      data-side={name}
      data-current={current ? "" : undefined}
      style={foldVars(index, place)}
      className={`fx-cube-side flex w-full shrink-0 snap-center flex-col gap-3 rounded-2xl border bg-zinc-950/95 p-4 text-zinc-100 shadow-2xl backdrop-blur-sm sm:w-auto ${
        current ? "border-brand-teal/60 shadow-[0_0_0_1px_hsl(var(--brand-teal)/0.25),0_18px_48px_rgba(0,0,0,0.5)]" : "border-zinc-700/80"
      } ${
        pole ? "sm:col-span-full" : "sm:min-h-72 lg:min-h-0"
      }`}
    >
      {/* On a wide screen the two poles start with their own heading, so their label row is left out. */}
      <div className={`flex min-h-6 items-center gap-2 text-xs${pole ? " lg:hidden" : ""}`}>
        <span className="font-mono text-zinc-500 tabular-nums">
          {index + 1}/{total}
        </span>
        <span className="font-medium tracking-wide text-zinc-400 uppercase">{title}</span>
        {done ? (
          <span className="ml-auto inline-flex items-center gap-1 text-brand-teal">
            <Check aria-hidden="true" className="size-3.5" />
            Klart
          </span>
        ) : action ? (
          <span className="ml-auto">{action}</span>
        ) : null}
      </div>
      <div
        className={`-mx-1 flex min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain px-1 ${
          pole ? "flex-col lg:flex-row lg:items-start lg:gap-5" : "flex-col"
        }`}
      >
        {children}
        {footer && pole ? <div className="flex shrink-0 flex-col gap-2 lg:w-80">{footer}</div> : null}
      </div>
      {footer && !pole ? <div className="flex shrink-0 flex-col gap-2">{footer}</div> : null}
    </section>
  );
}

function FreeText({
  question,
  disabled,
  onSubmit,
}: {
  question: AlinaQuestion;
  disabled: boolean;
  onSubmit: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // Opened by the visitor's own press on «Eget svar»: the caret goes to the field.
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);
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
          ref={inputRef}
          id={inputId}
          type="text"
          value={draft}
          maxLength={ALINA_FREE_TEXT_MAX}
          placeholder={question.freeTextPlaceholder}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          className={`min-w-0 flex-1 rounded-full border border-zinc-600 bg-zinc-900 px-4 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 disabled:opacity-50 ${tap} ${focus}`}
        />
        <button type="submit" className={secondary} disabled={disabled || !draft.trim()}>
          Skicka
        </button>
      </div>
    </form>
  );
}

const SIDE_TITLE: Record<AlinaQuestionId, string> = {
  focus: "Först på sajten",
  action: "Besökarens mål",
  edge: "Er särprägel",
};

function QuestionSide({
  index,
  total,
  place,
  question,
  answer,
  disabled,
  current,
  headingRef,
  onAnswer,
  onReopen,
}: {
  index: number;
  total: number;
  place: SidePlace;
  question: AlinaQuestion;
  answer: AlinaAnswerDraft | undefined;
  disabled: boolean;
  current: boolean;
  headingRef: RefObject<HTMLHeadingElement | null> | undefined;
  onAnswer: (answer: AlinaAnswerDraft) => void;
  onReopen: (questionId: AlinaQuestionId) => void;
}) {
  const headingId = useId();
  // The field for an answer in the company's own words opens on request, so the
  // side holds the question and its choices without scrolling.
  const [writing, setWriting] = useState(false);
  return (
    <Side
      index={index}
      total={total}
      place={place}
      name={question.id}
      title={SIDE_TITLE[question.id]}
      done={Boolean(answer)}
      current={current}
      labelledBy={headingId}
      action={
        <button
          type="button"
          className={`rounded-full px-2 text-xs text-zinc-300 underline-offset-4 hover:text-white hover:underline disabled:opacity-50 ${tap} ${focus}`}
          disabled={disabled}
          onClick={() => {
            setWriting(false);
            onAnswer({ questionId: question.id, skipped: true, label: "Hoppade över" });
          }}
        >
          Hoppa över
        </button>
      }
    >
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-zinc-50 outline-none">
        {question.prompt}
      </h2>
      {answer ? (
        <>
          {answer.skipped ? (
            <p className="text-sm text-zinc-400 italic">Hoppade över. Jag väljer åt er.</p>
          ) : (
            <p className="w-fit max-w-full rounded-2xl rounded-tr-sm bg-brand-teal/15 px-3 py-2 text-sm text-zinc-50 ring-1 ring-brand-teal/30">
              {answer.label}
            </p>
          )}
          <button
            type="button"
            className={`${quiet} inline-flex w-fit items-center gap-1.5`}
            disabled={disabled}
            onClick={() => onReopen(question.id)}
          >
            <Pencil aria-hidden="true" className="size-3.5" />
            Ändra svaret
          </button>
        </>
      ) : (
        <>
          <div role="group" aria-labelledby={headingId} className="flex flex-wrap gap-2">
            {question.choices.map((choice) => {
              const suggested = choice.id === question.suggestedChoiceId;
              return (
                <button
                  key={choice.id}
                  type="button"
                  disabled={disabled}
                  className={`${chip(false)} inline-flex items-center gap-2${suggested ? " border-brand-teal/50" : ""}`}
                  onClick={() => onAnswer({ questionId: question.id, choiceId: choice.id, label: choice.label })}
                >
                  {choice.label}
                  {suggested ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand-teal/15 px-2 py-0.5 text-[0.6875rem] font-medium text-brand-teal">
                      <Sparkles aria-hidden="true" className="size-3" />
                      Alinas förslag
                    </span>
                  ) : null}
                </button>
              );
            })}
            {writing ? null : (
              <button
                type="button"
                disabled={disabled}
                className={`${chip(false)} inline-flex items-center gap-1.5 border-dashed text-zinc-300`}
                onClick={() => setWriting(true)}
              >
                <Pencil aria-hidden="true" className="size-3.5" />
                Eget svar
              </button>
            )}
          </div>
          {writing ? (
            <FreeText
              question={question}
              disabled={disabled}
              onSubmit={(text) => {
                setWriting(false);
                onAnswer({ questionId: question.id, text, label: text });
              }}
            />
          ) : null}
        </>
      )}
    </Side>
  );
}

/**
 * The draft's looks as the page offers them (`draft-look.ts`): every option, the
 * one on screen, and the draft's own. A pick redraws the draft.
 */
export type AlinaDraftLooks = {
  options: readonly DraftLookOption[];
  current: DraftLookId;
  own: DraftLookId;
  onPick: (look: DraftLookId) => void;
};

/** The look's name as the visitor reads it: «Mörk, färger 2». */
export function draftLookName(look: DraftLookId): string {
  return `${DRAFT_LAYOUTS[draftLookLayout(look)].label}, färger ${draftLookPalette(look) + 1}`;
}

/** The look's hero in small, in its own colours: light with a dark panel, dark, or one column with a band. */
function LookThumb({ look, colours }: { look: DraftLookId; colours: DraftLookColours }) {
  const layout = draftLookLayout(look);
  const dark = layout === 1;
  return (
    <span
      aria-hidden="true"
      className="relative block h-7 w-full overflow-hidden rounded-md ring-1 ring-black/20"
      style={{ background: dark ? colours.deep : colours.paper }}
    >
      {layout === 2 ? (
        <>
          <span className="absolute top-1.5 left-1.5 h-1 w-3/5 rounded-full" style={{ background: colours.accent }} />
          <span className="absolute inset-x-1.5 bottom-1.5 h-2 rounded-sm" style={{ background: colours.deep }} />
        </>
      ) : (
        <>
          <span className="absolute top-2 left-1.5 h-1 w-2/5 rounded-full" style={{ background: dark ? colours.soft : colours.accent }} />
          <span className="absolute top-3.5 left-1.5 h-0.5 w-1/3 rounded-full opacity-60" style={{ background: dark ? colours.paper : colours.deep }} />
          <span
            className={`absolute top-1.5 right-1.5 bottom-1.5 w-2/5 rounded-sm${dark ? " opacity-40" : ""}`}
            style={{ background: dark ? colours.soft : colours.deep }}
          />
        </>
      )}
    </span>
  );
}

/** The picker for the draft's six looks, on the style side and beside the draft when the visitor looks at it. */
export function DraftLookPicker({ looks, disabled = false }: { looks: AlinaDraftLooks; disabled?: boolean }) {
  const headingId = useId();
  const hintId = useId();
  return (
    <div role="group" aria-labelledby={headingId} aria-describedby={hintId} data-testid="draft-looks" className="flex flex-col gap-1.5">
      <p id={headingId} className="text-sm font-medium text-zinc-100">
        Skissens utseende
      </p>
      <div className="grid grid-cols-6 gap-1.5">
        {looks.options.map((option) => {
          const selected = option.look === looks.current;
          return (
            <button
              key={option.look}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              title={`${draftLookName(option.look)}: ${DRAFT_LAYOUTS[draftLookLayout(option.look)].about}`}
              className={`flex min-w-0 flex-col items-center gap-1 rounded-lg border p-1 text-[0.6875rem] leading-none transition-colors disabled:opacity-50 ${tap} ${focus} ${
                selected
                  ? "border-brand-teal/70 bg-brand-teal/15 text-zinc-50"
                  : "border-zinc-700 bg-zinc-900/80 text-zinc-300 hover:border-brand-teal/50"
              }`}
              onClick={() => looks.onPick(option.look)}
            >
              <LookThumb look={option.look} colours={option.colours} />
              <span className="sr-only">{`${draftLookName(option.look)}${option.look === looks.own ? ", skissens eget" : ""}`}</span>
              <span aria-hidden="true">{DRAFT_LAYOUTS[draftLookLayout(option.look)].label}</span>
            </button>
          );
        })}
      </div>
      <p id={hintId} className="text-xs text-zinc-400">
        Valet följer med till bygget.
      </p>
    </div>
  );
}

function StyleSide({
  index,
  total,
  place,
  style,
  disabled,
  onStyle,
  looks,
}: {
  index: number;
  total: number;
  place: SidePlace;
  style: AlinaStyleId | undefined;
  disabled: boolean;
  onStyle: (style: AlinaStyleId | undefined) => void;
  looks?: AlinaDraftLooks;
}) {
  const headingId = useId();
  return (
    <Side index={index} total={total} place={place} name="style" title="Stil" done labelledBy={headingId}>
      <h2 id={headingId} className="text-base font-semibold text-zinc-50">
        Vilken stil ska sajten ha?
      </h2>
      <div role="group" aria-labelledby={headingId} className="grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-pressed={style === undefined}
          disabled={disabled}
          className={`${chip(style === undefined)} col-span-2 flex items-center justify-between gap-2`}
          onClick={() => onStyle(undefined)}
        >
          <span>
            <span className="block font-medium">Som skissen</span>
            <span className="block text-xs text-zinc-400 lg:max-2xl:hidden">Färgerna och tonen bakom korten</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-teal/15 px-2 py-0.5 text-[0.6875rem] font-medium text-brand-teal">
            <Sparkles aria-hidden="true" className="size-3" />
            Alinas förslag
          </span>
        </button>
        {ALINA_STYLES.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={style === item.id}
            disabled={disabled}
            className={chip(style === item.id)}
            // Pressing the chosen style again goes back to the draft's look.
            onClick={() => onStyle(style === item.id ? undefined : item.id)}
          >
            <span className="block font-medium">{item.label}</span>
            <span className="block text-xs text-zinc-400 lg:max-2xl:hidden">{item.about}</span>
          </button>
        ))}
      </div>
      {looks ? <DraftLookPicker looks={looks} disabled={disabled} /> : null}
    </Side>
  );
}

const blueprintPart = (selected: boolean) =>
  `inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-sm transition-colors ${tap} ${focus} ${
    selected
      ? "border-brand-teal/50 bg-brand-teal/12 text-zinc-50"
      : "border-dashed border-zinc-600 text-zinc-400 hover:border-zinc-400 hover:text-zinc-200"
  } disabled:cursor-default`;

/** The site's parts as a drawing of the page, top to bottom. A press takes a part out or puts it in. */
function Blueprint({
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
    <div role="group" aria-labelledby={headingId} data-testid="alina-plan" className="flex min-w-0 flex-1 flex-col gap-1.5">
      <p id={headingId} className="sr-only">
        Sajtens delar
      </p>
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2">
        {sections.map((section) => (
          <button
            key={section.id}
            type="button"
            aria-pressed={section.selected}
            // A locked part is always in: pressing it changes nothing, and it says so.
            title={section.locked ? "Finns alltid med" : undefined}
            disabled={disabled || section.locked}
            className={blueprintPart(section.selected)}
            onClick={() => onToggle(section.id, !section.selected)}
          >
            {section.selected ? (
              <Check aria-hidden="true" className="size-3.5 shrink-0 text-brand-teal" />
            ) : (
              <Plus aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            {section.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The plan's choice of one page, like the draft. Unticked, the first build follows the builder's Auto. */
function OnePageChoice({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const hintId = useId();
  const inputId = useId();
  return (
    // The hint stays outside the label, so a screen reader reads it once, as the
    // description, and not also as part of the checkbox's name.
    <div className="flex items-start gap-2 text-sm text-zinc-200">
      <input
        id={inputId}
        type="checkbox"
        data-testid="alina-one-page"
        className="mt-0.5 size-4 shrink-0 accent-brand-teal"
        checked={checked}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="flex flex-col gap-0.5">
        <label htmlFor={inputId}>{ALINA_ONE_PAGE_LABEL}</label>
        <span id={hintId} className="text-xs text-zinc-400">
          {ALINA_ONE_PAGE_HINT}
        </span>
      </span>
    </div>
  );
}

/**
 * The blueprint's function row (`alina-functions.ts`): a fixed list ordered by
 * the theme, every box unticked until the visitor ticks it. Alina's suggestion
 * is a mark on one unticked box, never a tick. Four rows show; the rest open
 * with «Visa alla», and a ticked row stays in view.
 */
function FunctionRow({
  items,
  chosen,
  disabled,
  onToggle,
}: {
  items: ReturnType<typeof alinaFunctionRow>;
  chosen: readonly string[];
  disabled: boolean;
  onToggle: (id: string, chosen: boolean) => void;
}) {
  const headingId = useId();
  const noteId = useId();
  const baseId = useId();
  const [all, setAll] = useState(false);
  const shown = items.filter((item, index) => all || index < ALINA_FUNCTIONS_SHOWN || chosen.includes(item.id));
  return (
    <div role="group" aria-labelledby={headingId} aria-describedby={noteId} data-testid="alina-functions" className="flex flex-col gap-1.5">
      <p id={headingId} className="text-sm font-medium text-zinc-200">
        {ALINA_FUNCTIONS_HEADING}
      </p>
      <ul className="flex flex-col gap-1">
        {shown.map((item) => {
          const inputId = `${baseId}-${item.id}`;
          const badgeId = `${inputId}-badge`;
          return (
            <li key={item.id} className="flex items-start gap-2 text-sm text-zinc-200">
              <input
                id={inputId}
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-brand-teal"
                checked={chosen.includes(item.id)}
                disabled={disabled}
                aria-describedby={badgeId}
                onChange={(event) => onToggle(item.id, event.currentTarget.checked)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <label htmlFor={inputId}>{item.label}</label>
                <span className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                  {item.suggested ? (
                    <span data-testid="alina-function-suggested" className="inline-flex items-center gap-1 rounded-full bg-brand-teal/15 px-2 py-0.5 text-brand-teal">
                      <Sparkles aria-hidden="true" className="size-3" />
                      {ALINA_FUNCTION_SUGGESTED}
                    </span>
                  ) : null}
                  <span id={badgeId}>{alinaFunctionBadge(item)}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {!all && shown.length < items.length ? (
        <button type="button" className={`${quiet} self-start`} onClick={() => setAll(true)} disabled={disabled}>
          Visa alla ({items.length})
        </button>
      ) : null}
      <p id={noteId} className="text-xs text-zinc-400">
        {ALINA_FUNCTIONS_NOTE}
      </p>
    </div>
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
  return "De fria ändringarna är redan använda, så bygget startar inte av sig självt. Skissen öppnas i byggaren, där ni kan fortsätta.";
}

export const ALINA_BLUEPRINT_LINE =
  "Skissen bakom korten är en ritning, inte den färdiga sajten. Sajten byggs från grunden med era svar och de här delarna.";

/** Shown while some question is still open and a build will start: it can start all the same. */
export const ALINA_OPEN_LINE = "Svara i den ordning ni vill. Det ni lämnar tomt väljer jag, och ni kan bygga när ni är redo.";

function Handoff({
  companyName,
  answered,
  parts,
  styleLabel,
  lookLabel,
}: {
  companyName: string;
  answered: number;
  parts: string;
  styleLabel: string | undefined;
  /** The draft's look the visitor picked, when it is not the draft's own. */
  lookLabel: string | undefined;
}) {
  const steps = [
    answered > 0
      ? `${answered === 1 ? "Ert svar" : `Era ${answered === 2 ? "två" : "tre"} svar`} följer med till byggaren`
      : "Uppgifterna ur registret följer med till byggaren",
    parts ? `Sajten får ${parts}` : "Skissens färger och ton följer med som förlaga",
    // The build gets the chosen look's colours and its top as a described reference,
    // never the sketch's markup (`campaign-first-build.ts`, `draftLines`).
    ...(lookLabel ? [`Färgerna och toppen i utseendet ${lookLabel.toLocaleLowerCase("sv-SE")} följer med som förlaga`] : []),
    ...(styleLabel ? [`Stilen blir ${styleLabel.toLocaleLowerCase("sv-SE")}`] : []),
  ];
  return (
    <div
      data-testid="alina-handoff"
      className="fx-fade-in pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4"
    >
      <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-center text-zinc-100 shadow-2xl">
        <AlinaCubeMark size={72} />
        <div>
          <p className="text-xs font-medium tracking-wide text-brand-teal uppercase">Alina lämnar över till byggaren</p>
          <p className="mt-1 text-base font-semibold sm:text-lg">Första versionen av sajten för {companyName}</p>
        </div>
        <ol className="flex w-full flex-col gap-2 text-left text-sm">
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
        <p className="w-full border-t border-zinc-800 pt-3 text-left text-xs text-zinc-400">{ALINA_CLEAN_START_LINE}</p>
      </div>
    </div>
  );
}

export function AlinaCube({
  start,
  companyName,
  answers,
  remaining,
  building,
  error,
  onAnswer,
  onReopen,
  onBuild,
  onPeek,
  planToggles,
  onPlanToggle,
  style,
  onStyle,
  onePage = false,
  onOnePage,
  functions = [],
  onFunctionToggle,
  looks,
  returning = false,
  voice = false,
  onVoiceUnavailable,
  onVoiceOff,
  onQuestionsShown,
}: {
  start: AlinaStart;
  companyName: string;
  /** One answer per question at most, in any order. */
  answers: AlinaAnswerDraft[];
  /** Free changes left before the builder exists (the page's state call). */
  remaining: number;
  building: boolean;
  error?: string;
  onAnswer: (answer: AlinaAnswerDraft) => void;
  /** Take an answer back, so the question can be answered again. */
  onReopen: (questionId: AlinaQuestionId) => void;
  onBuild: () => void;
  onPeek: () => void;
  /** The visitor's changes to Alina's plan. The page keeps them, so a failed start loses nothing. */
  planToggles: AlinaPlanToggles;
  onPlanToggle: (id: string, selected: boolean) => void;
  /** The style chosen on the style side. Undefined: the draft's look leads. */
  style: AlinaStyleId | undefined;
  onStyle: (style: AlinaStyleId | undefined) => void;
  /** The plan's tick «Bara en sida, som utkastet». Unticked: the builder's Auto. */
  onePage?: boolean;
  onOnePage?: (onePage: boolean) => void;
  /** The functions ticked in the blueprint's function row (`alina-functions.ts`). None by default. */
  functions?: readonly string[];
  /** Without it the row is not shown. The page keeps the ticks, so a failed start loses nothing. */
  onFunctionToggle?: (id: string, chosen: boolean) => void;
  /** The draft's looks, for a themed draft (`draft-look.ts`). Shown on the style side. */
  looks?: AlinaDraftLooks;
  /** Shown again after «Titta på skissen först»: take focus, do not re-announce the log. */
  returning?: boolean;
  /**
   * Alina's scene says her lines aloud (H30 PR B): the page's state offered
   * voice and `/api/alina/config` answered on. A complement to the text.
   */
  voice?: boolean;
  /** The scene cannot speak (cap, talserver error): the page goes on in text. */
  onVoiceUnavailable?: () => void;
  /** The visitor chose «Stäng av rösten». Without it the button calls `onVoiceUnavailable`. */
  onVoiceOff?: () => void;
  /**
   * The questions now on screen, as positions from 1: every question when the
   * net lies open as a grid, the side in view when it is paged (a phone).
   */
  onQuestionsShown?: (positions: readonly number[]) => void;
}) {
  const { intro, questions } = start;
  const free = remaining >= 1;
  const answerFor = (id: AlinaQuestionId) => answers.find((item) => item.questionId === id);
  const open = questions.filter((question) => !answerFor(question.id));
  const current: AlinaQuestion | undefined = open[0];
  const done = !current;
  // Without a free change the builder only opens, so there is nothing to plan.
  const plan = useMemo(
    () => (free ? alinaChosenSections(start, answers, planToggles) : []),
    [free, start, answers, planToggles],
  );
  const chosenIds = plan.filter((section) => section.selected).map((section) => section.id);
  // The style is a wish for the build, so it is asked only when a build will start.
  const total = questions.length + (free ? 3 : 2);
  const alinaHeadingId = useId();
  const planHeadingId = useId();
  const currentRef = useRef<HTMLHeadingElement>(null);
  const buildRef = useRef<HTMLButtonElement>(null);
  const netRef = useRef<HTMLDivElement>(null);
  const answeredCount = useRef(returning ? -1 : answers.length);
  const answeredIds = useRef<AlinaQuestionId[]>(answers.map((item) => item.questionId));
  /** The side shown in the phone's sheet. */
  const [shown, setShown] = useState(0);

  // The net lies folded for one frame and then opens: the cube unfolds.
  const [unfolded, setUnfolded] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setUnfolded(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const folded = !unfolded || (building && free);

  // A live region only announces what is added after it exists. The log mounts
  // empty and gets the greeting on the next tick, so a screen reader reads it.
  // Back from a look at the draft the log is filled at once.
  const [announced, setAnnounced] = useState(returning);
  useEffect(() => {
    if (announced) return;
    const timer = window.setTimeout(() => setAnnounced(true), 0);
    return () => window.clearTimeout(timer);
  }, [announced]);

  function showSide(index: number) {
    const side = netRef.current?.children[index];
    if (side && typeof side.scrollIntoView === "function") {
      side.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
    setShown(index);
  }

  // Which questions the visitor has had on screen (the page's funnel log). The
  // net is a grid with every side in view from `sm`; below that it is the paged
  // sheet. The breakpoint decides, not the net's measured width: while the sides
  // unfold they stick out of the net and would look like a scrolling row.
  const questionCount = questions.length;
  useEffect(() => {
    if (!onQuestionsShown || !unfolded) return;
    const grid = typeof window.matchMedia === "function" ? window.matchMedia(NET_GRID_QUERY) : null;
    const report = () => {
      if (!grid || grid.matches) onQuestionsShown(Array.from({ length: questionCount }, (_, index) => index + 1));
      else if (shown >= 1 && shown <= questionCount) onQuestionsShown([shown]);
    };
    report();
    grid?.addEventListener("change", report);
    return () => grid?.removeEventListener("change", report);
  }, [onQuestionsShown, unfolded, shown, questionCount]);

  // Focus follows the answers, but is never taken at the first view. Back from a
  // look at the draft (`returning`, count starts at -1) it returns at once to
  // where things stand: the next open question, or the build button.
  useEffect(() => {
    if (answeredCount.current === answers.length) return;
    const fewer = answers.length < answeredCount.current;
    answeredCount.current = answers.length;
    const before = answeredIds.current;
    answeredIds.current = answers.map((item) => item.questionId);
    if (fewer) {
      // «Ändra svaret» is gone with the answer: focus goes to that side's
      // question, where the choices now are.
      const reopened = before.find((id) => !answeredIds.current.includes(id));
      if (reopened) {
        netRef.current?.querySelector<HTMLElement>(`[data-side="${reopened}"] h2`)?.focus({ preventScroll: true });
      }
      return;
    }
    (done ? buildRef.current : currentRef.current)?.focus({ preventScroll: true });
    const next = done ? total - 1 : 1 + questions.findIndex((question) => question.id === current?.id);
    showSide(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per answer, not per render
  }, [answers.length]);

  // The scene says the line for the first open question. Once an answer has been
  // given the greeting is over: a first question opened again is only asked again.
  const [greeted, setGreeted] = useState(answers.length > 0);
  if (!greeted && answers.length > 0) setGreeted(true);
  const prefix = alinaAnsweredPrefix(questions, answers);
  const spoken =
    greeted && prefix.length === 0 && questions[0]
      ? { id: `question:${questions[0].id}`, text: questions[0].prompt }
      : alinaCurrentVoiceLine(start, prefix, free);
  const reply = useMemo(() => ({ id: spoken.id, text: spoken.text, summary: false }), [spoken.id, spoken.text]);
  const answered = answers.filter((answer) => !answer.skipped).length;
  const styleLabel = ALINA_STYLES.find((item) => item.id === style)?.label;
  const lookLabel = looks && looks.current !== looks.own ? draftLookName(looks.current) : undefined;

  const ring = questions.length + (free ? 1 : 0);
  const ringPlace = (column: number): SidePlace => ({ kind: "ring", column, columns: ring });

  return (
    <aside
      aria-label={ALINA_PANEL_LABEL}
      data-testid="alina-start-panel"
      className="absolute inset-x-0 bottom-0 z-10 flex h-[min(34rem,80dvh,100%)] flex-col gap-2 rounded-t-2xl bg-zinc-950/75 p-3 backdrop-blur-[2px] sm:inset-0 sm:h-auto sm:items-center sm:overflow-y-auto sm:rounded-none sm:p-4 lg:justify-center"
    >
      <div
        ref={netRef}
        data-cube={folded ? "folded" : "open"}
        data-testid="alina-cube"
        onScroll={(event) => {
          const net = event.currentTarget;
          if (net.clientWidth > 0) setShown(Math.round(net.scrollLeft / net.clientWidth));
        }}
        className={`fx-cube-net flex min-h-0 w-full flex-1 snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain sm:grid sm:max-w-7xl sm:flex-none sm:grid-cols-2 sm:overflow-visible lg:max-h-208 lg:min-h-136 lg:flex-1 lg:grid-rows-[auto_minmax(0,1fr)_auto] ${
          RING_COLUMNS[ring] ?? "lg:grid-cols-4"
        }`}
      >
        <Side index={0} total={total} place={{ kind: "top" }} name="alina" title="Alina" labelledBy={alinaHeadingId}>
          <div className="flex shrink-0 items-center gap-3">
            {/* With voice her scene is the picture, so the portrait is small. */}
            <AlinaPortrait size={voice ? "sm" : "lg"} />
            <div className="min-w-0 leading-tight">
              <h2 id={alinaHeadingId} className="text-base font-semibold text-zinc-50">
                Alina
              </h2>
              <p className="text-xs text-zinc-400">Sajtmaskins sajtagent</p>
              {voice ? (
                <button
                  type="button"
                  // The button goes away with the scene, so focus moves to what applies now.
                  onClick={() => {
                    (onVoiceOff ?? onVoiceUnavailable)?.();
                    (done ? buildRef.current : currentRef.current)?.focus();
                  }}
                  className={`mt-1 rounded-full text-xs font-medium text-zinc-300 underline-offset-4 hover:text-white hover:underline ${tap} ${focus}`}
                >
                  Stäng av rösten
                </button>
              ) : null}
            </div>
          </div>
          {voice ? (
            // Back from the draft the current line is silent.
            <div className="w-full shrink-0 lg:w-56">
              <AlinaStage
                reply={reply}
                draft=""
                userTurn={spoken.id}
                maxHeight="min(9rem, 14dvh)"
                onUnavailable={onVoiceUnavailable}
                skipWelcome
                speakInitialReply={!returning}
              />
            </div>
          ) : null}
          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            className="flex min-w-0 flex-1 flex-col gap-2 lg:flex-row lg:items-start lg:gap-3"
          >
            {announced ? (
              <>
                <div className={`${bubble} flex flex-col gap-1 lg:flex-1`}>
                  {intro.lines.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                  {/* The scene says a part of these lines aloud, never anything else (`alina-voice-lines.ts`). */}
                  <p className="text-zinc-300">
                    {done
                      ? alinaClosingLine(free, answers.some((answer) => !answer.skipped))
                      : alinaQuestionCountText(questions.length, free, start.personal)}
                  </p>
                  {!done && free ? <p className="text-zinc-400">{ALINA_OPEN_LINE}</p> : null}
                  {building ? (
                    <p className="fx-shimmer-text">{free ? "Jag startar bygget nu …" : "Jag öppnar byggaren nu …"}</p>
                  ) : null}
                </div>
                {/* What she knows from the register, so the company sees what the site is made from. */}
                {intro.facts.length > 0 ? (
                  <dl
                    aria-label="Det här vet jag om er ur registret"
                    className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-2xl border border-zinc-800 px-3 py-2 text-xs lg:w-72"
                  >
                    {intro.facts.map((fact) => (
                      <div key={fact.label} className="contents">
                        <dt className="text-zinc-400">{fact.label}</dt>
                        <dd className="text-zinc-200">{fact.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </>
            ) : null}
          </div>
        </Side>

        {questions.map((question, index) => (
          <QuestionSide
            key={question.id}
            index={index + 1}
            total={total}
            place={ringPlace(index)}
            question={question}
            answer={answerFor(question.id)}
            disabled={building}
            current={question.id === current?.id && !building}
            headingRef={question.id === current?.id ? currentRef : undefined}
            onAnswer={onAnswer}
            onReopen={onReopen}
          />
        ))}

        {free ? (
          <StyleSide
            index={questions.length + 1}
            total={total}
            place={ringPlace(questions.length)}
            style={style}
            disabled={building}
            onStyle={onStyle}
            looks={looks}
          />
        ) : null}

        <Side
          index={total - 1}
          total={total}
          place={{ kind: "bottom" }}
          name="blueprint"
          title="Ritningen"
          labelledBy={planHeadingId}
          footer={
            <>
              <p className="text-xs text-zinc-400">{firstBuildText(remaining)}</p>
              {error ? (
                <p role="alert" className="text-sm text-red-300">
                  {error}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1">
                <button ref={buildRef} type="button" className={primary} onClick={onBuild} disabled={building}>
                  {/* No free change left: the build does not start by itself, so the button only opens. */}
                  {free
                    ? building ? "Startar bygget …" : "Bygg vår sajt"
                    : building ? "Öppnar byggaren …" : "Öppna i byggaren"}
                </button>
                {!building ? (
                  <button type="button" className={quiet} onClick={onPeek}>
                    Titta på skissen först
                  </button>
                ) : null}
              </div>
            </>
          }
        >
          <div className="flex shrink-0 flex-col gap-1.5 lg:w-80">
            <h2 id={planHeadingId} className="text-base font-semibold text-zinc-50">
              {free ? "Så byggs sajten" : "Skissen öppnas i byggaren"}
            </h2>
            {free ? <p className="text-sm text-zinc-300">{ALINA_BLUEPRINT_LINE}</p> : null}
          </div>
          {free ? (
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Blueprint sections={plan} disabled={building} onToggle={onPlanToggle} />
              {onOnePage ? <OnePageChoice checked={onePage} disabled={building} onChange={onOnePage} /> : null}
              <p className="text-xs text-zinc-400">{alinaPlanLine(alinaPlanSite(start), planAnswers(answers), chosenIds, onePage)}</p>
              {onFunctionToggle ? (
                <FunctionRow
                  items={alinaFunctionRow(alinaPlanSite(start), planAnswers(answers))}
                  chosen={functions}
                  disabled={building}
                  onToggle={onFunctionToggle}
                />
              ) : null}
            </div>
          ) : null}
        </Side>
      </div>

      {/* The phone shows one side at a time: where one is, and a way to the next. */}
      <nav aria-label="Kubens sidor" className="flex shrink-0 items-center justify-between gap-2 sm:hidden">
        <button
          type="button"
          className={`${secondary} inline-flex items-center gap-1 px-3`}
          disabled={shown <= 0}
          onClick={() => showSide(Math.max(0, shown - 1))}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Förra
        </button>
        <p className="text-xs text-zinc-400 tabular-nums">
          Sida {Math.min(shown + 1, total)} av {total}
        </p>
        <button
          type="button"
          className={`${secondary} inline-flex items-center gap-1 px-3`}
          disabled={shown >= total - 1}
          onClick={() => showSide(Math.min(total - 1, shown + 1))}
        >
          Nästa
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      </nav>

      {building && free ? (
        <Handoff
          companyName={companyName}
          answered={answered}
          parts={chosenIds.length > 0 ? alinaPlanLabels(alinaPlanSite(start), planAnswers(answers), chosenIds) : ""}
          styleLabel={styleLabel}
          lookLabel={lookLabel}
        />
      ) : null}
    </aside>
  );
}
