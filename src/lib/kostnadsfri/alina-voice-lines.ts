import { alinaSpeechParts } from "@/lib/avatar/alina-speech-parts";
import {
  ALINA_CLOSING_LINES,
  alinaClosingLine,
  alinaQuestionCountText,
  type AlinaStart,
} from "./alina-questions";

/**
 * What Alina says aloud on the campaign mail's page (H30 PR B): a subset of
 * the text the panel shows, never anything else.
 *
 * - `opening`, once when the scene is ready at the first view: the greeting
 *   line, the first sentence of the question count and the first question.
 *   Without questions: the greeting and the closing line that applies.
 * - `question:<id>` for every later question when it becomes current.
 * - `closing` when the questions are done: the closing line shown.
 *
 * Not said: «Jag startar bygget nu …», errors, `AlinaReturning`, `AlinaWaiting`.
 * The speech route rebuilds the page's start and accepts only these lines
 * (`isAlinaVoiceScriptPart`), so an anonymous visitor cannot send free text.
 *
 * Client-safe: no server imports.
 */

export type AlinaVoiceLine = { id: string; text: string };

function firstSentence(text: string): string {
  return /^[^.!?]*[.!?]/u.exec(text)?.[0] ?? text;
}

export function alinaOpeningLine(start: AlinaStart, free: boolean): string {
  const greeting = start.intro.lines[0] ?? "";
  const first = start.questions[0];
  if (!first) return `${greeting} ${alinaClosingLine(free, false)}`;
  const count = firstSentence(alinaQuestionCountText(start.questions.length, free, start.personal));
  return `${greeting} ${count} ${first.prompt}`;
}

/** The line that applies now, for the answers given so far. */
export function alinaCurrentVoiceLine(
  start: AlinaStart,
  answers: ReadonlyArray<{ skipped?: true }>,
  free: boolean,
): AlinaVoiceLine {
  if (answers.length === 0) return { id: "opening", text: alinaOpeningLine(start, free) };
  const current = start.questions[answers.length];
  if (current) return { id: `question:${current.id}`, text: current.prompt };
  return { id: "closing", text: alinaClosingLine(free, answers.some((answer) => !answer.skipped)) };
}

/** Every line the page may say: the opening with and without a free change, the questions and the closings. */
export function alinaVoiceScript(start: AlinaStart): string[] {
  return [
    alinaOpeningLine(start, true),
    alinaOpeningLine(start, false),
    ...start.questions.map((question) => question.prompt),
    ...Object.values(ALINA_CLOSING_LINES),
  ];
}

/** Whether `text` is exactly one of the scene's speech requests for a line of the page's script. */
export function isAlinaVoiceScriptPart(start: AlinaStart, text: string): boolean {
  return alinaVoiceScript(start).some((line) => alinaSpeechParts(line).includes(text));
}
