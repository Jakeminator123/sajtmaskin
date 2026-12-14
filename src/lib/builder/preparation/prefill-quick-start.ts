/**
 * The mail customer's prefill (leverans 5, PR O): a first draft of the build
 * basis made from what the company already answered and chose on the proposal
 * page (`/q/<token>`, `QuickStartRecord`). The server saves it once, as
 * `by: "prefill"` with `baseRevision: null`
 * (`src/lib/db/services/build-preparation-prefill.ts`), so the customer sees
 * the choices in the preparation, can change them and confirms as anyone else.
 *
 * Only what the company answered or chose is carried, nothing is guessed:
 * - Alina's answers become `requirements.goals`, each under its question's own
 *   label («Lyft fram först: …»). A skipped question, or a question the draft
 *   no longer asks, is left out. A choice's label goes through
 *   `withoutContacts`, as in the mail's start prompt.
 * - The chosen sections become `requirements.include`, by the plan's label, in
 *   the plan's order. An id the plan does not know is left out.
 * - The sections the cube preselected and the company unticked become
 *   `requirements.exclude`, by the plan's label: the explicit deselections, as
 *   in the mail's start prompt (`alinaPlanUntickedLabels`, pilot 1 fynd 1).
 *   A section never preselected is no deselection.
 * - The cube's style is the builder's own `choices.style` (same ids). An
 *   unknown style is left out.
 * - An older client's «one page» tick is `choices.pageCount` 1.
 * - The draft's look (`look`) is a layout of the mail draft, not a builder
 *   theme: it has no field in the basis and is not carried.
 * - The register's address is only a suggestion (`factSuggestions`,
 *   `status: "unconfirmed"`), never a confirmed fact (B9).
 * - A sketch is carried only when the sketch's own `parseSketch` accepts it.
 *   The mail's HTML draft is not such a sketch, so today none is carried.
 * - The order text is one line from the campaign's allowlisted facts (name,
 *   industry, place: `alinaCompanyFacts`), the same facts the mail's start
 *   prompt already sends. Never an address, phone, e-mail or org number.
 *
 * A record without any answered field gives `null`: no draft is written, and
 * the customer starts from an empty basis like every other.
 *
 * Pure and deterministic: the same record gives the same basis and digest, so
 * two tabs that prefill at once write one draft.
 */
import { createHash } from "node:crypto";
import { DEFAULT_INIT_BUILD_CHOICES, type InitBuildChoices } from "@/lib/builder/init-build-choices";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import { alinaPlanUntickedLabels, buildAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { capText, cleanText, type AlinaCompanyFacts } from "@/lib/kostnadsfri/alina-start-prompt";
import { readAlinaStyle } from "@/lib/kostnadsfri/alina-style";
import { withoutContacts } from "@/lib/kostnadsfri/contact-details";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import type { QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import type { QuickSite } from "@/lib/kostnadsfri/quick-site";
import { addressSchema } from "@/lib/projects/business-facts-schema";
import { preparationBasisSchema } from "./schema";
import type { PreparationBasisV1, PreparationRegisterAddressSuggestion } from "./types";

/** Same ceiling as the basis schema's requirement text (`schema.ts`). */
const REQUIREMENT_TEXT_MAX_CHARS = 500;

export type QuickStartPrefillInput = {
  /** The stored start: the company's answers, sections, style and look. */
  record: QuickStartRecord;
  /** The draft the start was made on: the questions' and the plan's labels come from it. */
  site: QuickSite;
  /** The campaign's allowlisted facts (`alinaCompanyFacts`), or `null`: then the order text is empty. */
  company: AlinaCompanyFacts | null;
  /** The register's address as read for the analysis, or anything else: only a valid address is suggested. */
  registerAddress?: unknown;
  /** A library sketch, if the start ever carries one. Only what `parseSketch` accepts. */
  sketch?: unknown;
};

/**
 * The prefill's save id: derived from the start, so a second tab, a reload or
 * a retry sends the same id and the service answers with the same revision 1
 * (`savePreparationDraft`). The start's own id never leaves the server.
 */
export function quickStartPrefillSaveId(quickStartId: string): string {
  const hex = createHash("sha256").update(JSON.stringify(["preparation-prefill", quickStartId])).digest("hex");
  // RFC 9562 form: version 5 nibble, variant bits 10.
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function requirementLine(label: string, value: string): string | null {
  const text = cleanText(value);
  return text ? capText(`${label}: ${text}`, REQUIREMENT_TEXT_MAX_CHARS) : null;
}

/** The answers under their questions' labels, in the order shown; skipped and unknown questions left out. */
function answerGoals(record: QuickStartRecord, site: QuickSite): string[] {
  const labels = new Map(buildAlinaQuestions(site).map((question) => [question.id, question.promptLabel]));
  return record.answers.flatMap((answer) => {
    const label = labels.get(answer.questionId);
    if (!label) return [];
    const value = answer.kind === "choice"
      ? (answer.label ? withoutContacts(answer.label) : "")
      : answer.kind === "text" ? answer.text ?? "" : "";
    const line = value ? requirementLine(label, value) : null;
    return line ? [line] : [];
  });
}

/** The chosen sections by the plan's label, in the plan's order; ids the plan does not know left out. */
function sectionIncludes(record: QuickStartRecord, site: QuickSite): string[] {
  if (!record.sections?.length) return [];
  const chosen = new Set(record.sections);
  return buildAlinaPlan(alinaPlanSiteFor(site), record.answers)
    .filter((section) => chosen.has(section.id))
    .flatMap((section) => {
      const label = cleanText(section.label);
      return label ? [label] : [];
    });
}

/** The cube's preselected sections the company unticked, by the plan's label. */
function sectionExcludes(record: QuickStartRecord, site: QuickSite): string[] {
  if (!record.sections?.length) return [];
  return alinaPlanUntickedLabels(alinaPlanSiteFor(site), record.answers, record.sections)
    .flatMap((label) => {
      const text = cleanText(label);
      return text ? [text] : [];
    });
}

function addressSuggestion(value: unknown): PreparationRegisterAddressSuggestion | null {
  const parsed = addressSchema.safeParse(value);
  if (!parsed.success) return null;
  return { ...parsed.data, source: "register", status: "unconfirmed" };
}

function orderText(company: AlinaCompanyFacts | null): string {
  if (!company?.companyName) return "";
  const who = [company.industryLabel, company.place && `i ${company.place}`].filter(Boolean).join(" ");
  return `Gör en första version av sajten för ${company.companyName}${who ? ` (${who})` : ""}.`;
}

/**
 * The first draft from a mail customer's start, or `null` when the start holds
 * no answered field. See the file's comment for what is carried.
 */
export function basisFromQuickStart(input: QuickStartPrefillInput): PreparationBasisV1 | null {
  const { record, site } = input;
  const goals = answerGoals(record, site);
  const include = sectionIncludes(record, site);
  const exclude = sectionExcludes(record, site);
  const style = readAlinaStyle(record.style)?.id;
  const sketch = input.sketch === undefined || input.sketch === null ? null : parseSketch(input.sketch);
  const choices: InitBuildChoices = {
    ...DEFAULT_INIT_BUILD_CHOICES,
    ...(style && { style }),
    ...(record.onePage && { pageCount: 1 }),
  };
  const answered = goals.length > 0 || include.length > 0 || Boolean(style) || Boolean(record.onePage) || Boolean(sketch);
  if (!answered) return null;
  const parsed = preparationBasisSchema.safeParse({
    version: 1,
    entry: "mail-quickstart",
    prompt: orderText(input.company),
    choices,
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals, tone: null, include, exclude },
    suggestions: [],
    factSuggestions: { registerAddress: addressSuggestion(input.registerAddress) },
    sketch,
  } satisfies PreparationBasisV1);
  return parsed.success ? parsed.data : null;
}
