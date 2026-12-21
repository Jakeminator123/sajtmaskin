import { z } from "zod/v4";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import {
  ALINA_FREE_TEXT_MAX,
  buildAlinaQuestions,
  type AlinaQuestion,
  type AlinaQuestionId,
} from "./alina-questions";
import { alinaPlanBuildHints, alinaPlanUntickedLabels, joinPlanLabels } from "./alina-plan";
import { ALINA_STYLE_ID_PATTERN, readAlinaStyle, type AlinaStyleId } from "./alina-style";
import { withoutContacts } from "./contact-details";
import { alinaPlanSiteFor } from "./draft-floor";
import { sketchEditsSchema } from "./sketch-edits";
import { DRAFT_LOOK_COUNT } from "./draft-look";
import type { QuickSite } from "./quick-site";

/**
 * Första byggprompten i direktlänksflödet (beslut D3, 2026-12-07).
 *
 * Prompten blir kundens eget första meddelande i chatten, så den är kort,
 * vanlig svenska utan interna ord. Företagsdata går bara in via allowlistan i
 * `alinaCompanyFacts`: aldrig org.nr, e-post, telefon, kontaktperson eller
 * adress. Fritext står citerad under en datarubrik, aldrig som instruktion.
 */

export const alinaAnswerInputSchema = z
  .object({
    questionId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    choiceId: z.string().regex(/^[a-z0-9-]{1,60}$/).optional(),
    text: z.string().trim().min(1).max(ALINA_FREE_TEXT_MAX).optional(),
    skipped: z.literal(true).optional(),
  })
  .strict()
  .refine((answer) => [answer.choiceId, answer.text, answer.skipped].filter((value) => value !== undefined).length === 1);

/**
 * `sections` is the visitor's choice in Alina's plan (`alina-plan.ts`) and
 * `style` the one on the cube's style side (`alina-style.ts`); the server keeps
 * only its own ids. `look` is the draft's look picked on the same side
 * (`draft-look.ts`); the server keeps it only for a themed draft and only when
 * it is not the draft's own. `onePage` comes only from older clients: the plan
 * had a tick for one page until one page became the first build's default
 * (ägarbeslut 2026-12-10). Only `true` is a choice; the server still builds it
 * as `pageCountHint` 1, which gives the same plan as the default.
 */
export const alinaStartInputSchema = z.object({
  answers: z.array(alinaAnswerInputSchema).max(3),
  sections: z.array(z.string().regex(/^[a-z-]{1,24}$/)).max(20).optional(),
  style: z.string().regex(ALINA_STYLE_ID_PATTERN).optional(),
  look: z.number().int().min(0).max(DRAFT_LOOK_COUNT - 1).optional(),
  edits: sketchEditsSchema.optional(),
  onePage: z.literal(true).optional(),
}).strict();

export type AlinaAnswerInput = z.infer<typeof alinaAnswerInputSchema>;

export type NormalizedAlinaAnswer = {
  questionId: AlinaQuestionId;
  position: 1 | 2 | 3;
  kind: "choice" | "text" | "skipped";
  choiceId?: string;
  label?: string;
  text?: string;
};

/** What the first message uses of the register: name, industry and place. */
export type AlinaCompanyFacts = {
  companyName: string;
  industryLabel: string | null;
  place: string | null;
};

const PROMPT_MAX = 2_000;
const PHOTO_CATEGORY: Record<string, string> = {
  cafe: "Kafé",
  barber: "Barbering & herrfrisering",
  wilderness: "Vildmarkshotell",
};

/**
 * Collapses whitespace and removes the quote marks the prompt uses around data.
 * Control characters (U+0000 included) become spaces and lone surrogates are
 * dropped: the text is stored as JSON in Postgres, which refuses both.
 */
export function cleanText(value: string): string {
  return value.replace(/\p{Cs}/gu, "").replace(/\p{Cc}/gu, " ").replace(/[«»]/g, "").replace(/\s+/g, " ").trim();
}

/** The first `max` UTF-16 units, without splitting a surrogate pair. */
function sliceUnits(value: string, max: number): string {
  const cut = value.slice(0, max);
  return cut.length < value.length && /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export function capText(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = sliceUnits(value, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = cleanText(value);
  return text ? capText(text, max) : null;
}

export function normalizeAlinaAnswers(site: QuickSite, answers: AlinaAnswerInput[]): NormalizedAlinaAnswer[] {
  const questions = new Map<string, AlinaQuestion>(buildAlinaQuestions(site).map((question) => [question.id, question]));
  const seen = new Set<string>();
  const normalized: NormalizedAlinaAnswer[] = [];
  for (const answer of answers) {
    const question = questions.get(answer.questionId);
    if (!question || seen.has(question.id)) continue;
    const base = { questionId: question.id, position: question.position };
    if (answer.skipped) {
      seen.add(question.id);
      normalized.push({ ...base, kind: "skipped" });
    } else if (answer.choiceId !== undefined) {
      const choice = question.choices.find((item) => item.id === answer.choiceId);
      if (!choice) continue;
      seen.add(question.id);
      normalized.push({ ...base, kind: "choice", choiceId: choice.id, label: cleanText(choice.label) });
    } else if (answer.text !== undefined) {
      const text = sliceUnits(cleanText(answer.text), ALINA_FREE_TEXT_MAX).trim();
      if (!text) continue;
      seen.add(question.id);
      normalized.push({ ...base, kind: "text", text });
    }
  }
  return normalized.sort((a, b) => a.position - b.position);
}

function readProfile(page: KostnadsfriPage): Record<string, unknown> {
  const extra = page.extra_data;
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return {};
  const profile = (extra as { profile?: unknown }).profile;
  return profile && typeof profile === "object" && !Array.isArray(profile) ? profile as Record<string, unknown> : {};
}

/**
 * ALLOWLIST ONLY: company name, industry label and place. Never org number,
 * e-mail, phone, contact name or address. The first message and the first
 * build's context (`campaign-first-build.ts`) both take the company's facts
 * from here; the context adds the registered activity text and the
 * registration year from the draft and the profile.
 */
export function alinaCompanyFacts(page: KostnadsfriPage, site: QuickSite): AlinaCompanyFacts {
  const profile = readProfile(page);
  const themed = "category" in site;
  const industryLabel = themed ? optionalText(site.category, 120) : PHOTO_CATEGORY[site.template] ?? null;
  const place = (themed ? optionalText(site.place, 80) : null) ??
    optionalText(profile.city, 80) ?? optionalText(profile.registeredOffice, 80);
  return {
    companyName: optionalText(site.companyName, 200) ?? cleanText(page.company_name),
    industryLabel,
    place,
  };
}

function answerValue(answer: NormalizedAlinaAnswer): string | null {
  // A choice's label can be one of the draft's offer titles, made from the register text (D3).
  if (answer.kind === "choice") return answer.label ? withoutContacts(answer.label) || null : null;
  if (answer.kind === "text") return answer.text ?? null;
  return null;
}

/**
 * The customer's first message in the builder chat, so it must read as if the
 * customer wrote it: short, plain Swedish, at most 2000 characters.
 *
 * The visible message stays short: the company's name, industry and place from
 * the allowlist, and the answers under their own heading as quoted data.
 * Skipped questions are omitted. The server adds the rest for the first build
 * itself (`campaign-first-build.ts`): the registered activity, the founding
 * year and what the draft looked like, never as part of the stored message.
 */
export function composeAlinaStartPrompt(input: {
  site: QuickSite;
  facts: AlinaCompanyFacts;
  answers: NormalizedAlinaAnswer[];
  /** The plan's ids as the server normalized them. Absent for a start without a plan. */
  sections?: string[];
  /** The style chosen on the cube. Absent when the draft's look leads. */
  style?: AlinaStyleId;
}): string {
  const { facts } = input;
  const labels = new Map(buildAlinaQuestions(input.site).map((question) => [question.id, question.promptLabel]));
  const who = [facts.industryLabel, facts.place && `i ${facts.place}`].filter(Boolean).join(" ");
  // The build starts from scratch: the sketch is a reference for the look, and the
  // register facts reach it through the server's own context, not through the sketch.
  const intro = `Gör en färdig första version av sajten för ${facts.companyName}` +
    `${who ? ` (${who})` : ""}. Använd skissen som förlaga.`;
  const wishes = input.answers
    .map((answer) => {
      const value = answerValue(answer);
      const label = labels.get(answer.questionId);
      return value && label ? `${label}: «${cleanText(value)}»` : null;
    })
    .filter((line): line is string => Boolean(line));
  // Each part's label stands in «», so a label with «och» or a comma in it
  // («Hitta hit och öppettider») reads as one part (review of #2291, R2).
  const quotedParts = (labels: string[]) => joinPlanLabels(labels.map((label) => `«${cleanText(label)}»`));
  const chosen = input.sections?.length
    ? alinaPlanBuildHints(input.site, input.answers, input.sections).map((section) => section.label)
    : [];
  if (chosen.length > 0) wishes.push(`Sajten ska ha: ${quotedParts(chosen)}`);
  // Pilot 1 fynd 1 (2026-12-14): an unticked part came back as a section and a
  // footer link. The cube's own deselections are named, by the labels the
  // visitor saw, with the plan as the cube showed it (the sketch's parts preselected).
  const removed = chosen.length > 0
    ? alinaPlanUntickedLabels(alinaPlanSiteFor(input.site), input.answers, input.sections ?? [])
    : [];
  if (removed.length > 0) {
    wishes.push(`Vi har valt bort: ${quotedParts(removed)}. Inga avsnitt, menypunkter eller länkar för dem.`);
  }
  // The label is the server's own, never the visitor's text.
  const style = readAlinaStyle(input.style);
  if (style) wishes.push(`Stil: ${style.label}`);
  const prompt = wishes.length ? [intro, ["Våra önskemål", ...wishes].join("\n")].join("\n\n") : intro;
  return prompt.length <= PROMPT_MAX ? prompt : capText(prompt, PROMPT_MAX);
}
