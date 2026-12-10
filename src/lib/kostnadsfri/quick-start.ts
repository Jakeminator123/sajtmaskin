/**
 * Engångsstarten från Alinas frågor på förslagssidan till byggarens första
 * uppföljning. Adressen bär bara ett opakt id; prompten finns på servern och
 * lämnas ut en gång, till det inloggade kampanjkontot som äger projektet.
 *
 * Client-safe: no Node imports (the builder bundles this file).
 */
import type { ModelTier } from "@/lib/validations/chat-schemas";
import type { AlinaBuildGuide } from "./alina-build-guide";
import { normalizeAlinaFunctions, type AlinaFunctionId } from "./alina-functions";
import type { AlinaQuestionId } from "./alina-questions";
import type { NormalizedAlinaAnswer } from "./alina-start-prompt";
import { readAlinaStyle, type AlinaStyleId } from "./alina-style";
import { readDraftLook, type DraftLookId } from "./draft-look";

export const QUICK_START_PARAM = "quickStart";
export const QUICK_START_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `release` hands a consumed start back when the builder's send did not get going. */
export type QuickStartConsumeRequest = { id: string; projectId: string; chatId: string; action?: "release" };
export type QuickStartConsumeResponse =
  | {
      status: "started";
      prompt: string;
      /** The new-build default, Mellan (`DEFAULT_MODEL_ID`, owner decision 2026-12-10). */
      modelTier: ModelTier;
      baseVersionId: string;
      /** Alina's advice while the build runs (`alina-build-guide.ts`). Shown, never sent anywhere. */
      guide?: AlinaBuildGuide;
    }
  | { status: "capped"; reason: "daily_cap" | "disabled"; message: string }
  | { status: "unavailable"; reason: "not_found" | "consumed" | "moved_on" | "no_free_build"; message: string };
export type QuickStartReleaseResponse =
  | { status: "released" }
  | { status: "unavailable"; reason: "not_found" | "moved_on"; message: string };

export type QuickStartRecord = {
  version: 1;
  id: string;
  projectId: string;
  chatId: string;
  initialVersionId: string;
  answers: NormalizedAlinaAnswer[];
  /** The sections chosen in Alina's plan (`alina-plan.ts`), as the server normalized them. */
  sections?: string[];
  /** The style chosen on the cube (`alina-style.ts`). Absent when the draft's look leads. */
  style?: AlinaStyleId;
  /** The draft's look chosen on the cube (`draft-look.ts`). Absent: the draft's own look. */
  look?: DraftLookId;
  /** The plan's tick «Bara en sida, som utkastet». Absent: the builder's Auto. */
  onePage?: true;
  /** The functions ticked in the blueprint's function row (`alina-functions.ts`). Absent: none. */
  functions?: AlinaFunctionId[];
  /** Referrer form `kostnadsfri-klick/<variant>/<mailId>`. */
  correlation?: string;
  createdAt: number;
  consumedAt: number | null;
  /** The first consume. Kept when a start is handed back, so `byggstart` is written once. */
  firstConsumedAt?: number;
};

const CHOICE_ID = /^[a-z0-9-]{1,60}$/;
const SECTION_ID = /^[a-z-]{1,24}$/;
const TEXT_MAX = 400;

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function isQuestionId(value: unknown): value is AlinaQuestionId {
  return value === "focus" || value === "action" || value === "edge";
}

function readAnswer(value: unknown): NormalizedAlinaAnswer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const answer = value as Partial<NormalizedAlinaAnswer>;
  const questionId = answer.questionId;
  if (!isQuestionId(questionId)) return null;
  // The position is where the question stood in the list the visitor saw
  // (`buildAlinaQuestions` renumbers after dropping a question), so it is not
  // tied to the question id. The record check keeps positions ascending.
  if (answer.position !== 1 && answer.position !== 2 && answer.position !== 3) return null;
  if (answer.kind === "skipped") return { questionId, position: answer.position, kind: "skipped" };
  if (answer.kind === "choice" && typeof answer.choiceId === "string" && CHOICE_ID.test(answer.choiceId) &&
      isText(answer.label, 200)) {
    return { questionId, position: answer.position, kind: "choice", choiceId: answer.choiceId, label: answer.label };
  }
  if (answer.kind === "text" && isText(answer.text, TEXT_MAX)) {
    return { questionId, position: answer.position, kind: "text", text: answer.text };
  }
  return null;
}

/** Validates `extra_data.quickStart`. A malformed record counts as missing. */
export function readQuickStartRecord(extra: unknown): QuickStartRecord | null {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return null;
  const record = (extra as { quickStart?: Partial<QuickStartRecord> }).quickStart;
  if (!record || typeof record !== "object" || record.version !== 1 ||
      typeof record.id !== "string" || !QUICK_START_ID_PATTERN.test(record.id) ||
      !isText(record.projectId, 64) || !isText(record.chatId, 64) || !isText(record.initialVersionId, 64) ||
      !Array.isArray(record.answers) || record.answers.length > 3 ||
      typeof record.createdAt !== "number" || !Number.isSafeInteger(record.createdAt) ||
      !(record.consumedAt === null || (typeof record.consumedAt === "number" && Number.isSafeInteger(record.consumedAt))) ||
      (record.firstConsumedAt !== undefined &&
        (typeof record.firstConsumedAt !== "number" || !Number.isSafeInteger(record.firstConsumedAt))) ||
      (record.correlation !== undefined && !isText(record.correlation, 120)) ||
      (record.sections !== undefined && (!Array.isArray(record.sections) || record.sections.length > 20 ||
        record.sections.some((id) => typeof id !== "string" || !SECTION_ID.test(id)))) ||
      (record.style !== undefined && !readAlinaStyle(record.style)) ||
      (record.look !== undefined && readDraftLook(record.look) === undefined) ||
      (record.onePage !== undefined && record.onePage !== true) ||
      (record.functions !== undefined && (!Array.isArray(record.functions) || record.functions.length > 20))) return null;
  // Only the cube's own ids: one the list no longer has is dropped, the rest of the start stands.
  const functions = normalizeAlinaFunctions(record.functions);
  const answers = record.answers.map(readAnswer);
  if (answers.some((answer) => answer === null)) return null;
  // Each question once, in the order shown: strictly ascending positions.
  const read = answers as NormalizedAlinaAnswer[];
  if (read.some((answer, index) => index > 0 && (answer.position <= read[index - 1].position ||
      read.slice(0, index).some((earlier) => earlier.questionId === answer.questionId)))) return null;
  return {
    version: 1,
    id: record.id,
    projectId: record.projectId,
    chatId: record.chatId,
    initialVersionId: record.initialVersionId,
    answers: read,
    ...(record.sections !== undefined ? { sections: record.sections } : {}),
    ...(record.style !== undefined ? { style: record.style } : {}),
    ...(record.look !== undefined ? { look: record.look } : {}),
    ...(record.onePage === true ? { onePage: true as const } : {}),
    ...(functions.length > 0 ? { functions } : {}),
    ...(record.correlation !== undefined ? { correlation: record.correlation } : {}),
    createdAt: record.createdAt,
    consumedAt: record.consumedAt,
    ...(record.firstConsumedAt !== undefined ? { firstConsumedAt: record.firstConsumedAt } : {}),
  };
}
