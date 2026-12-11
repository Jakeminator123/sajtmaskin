/**
 * Read-only LLM review after syntax validation (telemetry / quality signal).
 * Model comes from phaseRouting.verifier for the active tier (manifest).
 */
import { z } from "zod";
import { generateObject } from "ai";
import { workloadOpenAIServiceTierOption } from "@/lib/ai-models/workload-reasoning";
import { emailLiterals, normalizeTelephone, phoneLiterals } from "@/lib/builder/customer-contact-order";
import { parseCodeProject, type CodeFile } from "@/lib/gen/parser";
import { isNonTextContentFile, nonTextFileView } from "@/lib/gen/context/file-context-builder";
import { resolveHtmlInterfaceTag } from "@/lib/gen/autofix/rules/dom-builtin-jsx-fixer";
import { buildAnthropicProviderOptions, type ReasoningEffort, type ReasoningMode } from "@/lib/gen/engine";
import { getOpenAIModel, isAnthropicModel } from "@/lib/gen/models";
import { resolvePostGenerationVerifierConfig } from "@/lib/gen/verify/post-generation-config";
import { isBuildBreakingImportFindingId } from "@/lib/gen/preview/should-start-preview";
import { isTier3SdkModule } from "@/lib/integrations/tier3-sdk-deny";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import { resolveOwnEngineModelId, type CanonicalModelId } from "@/lib/models/catalog";
import {
  clampOpenAIReasoningEffort,
  resolveOpenAIReasoningEffort,
} from "@/lib/models/openai-capabilities";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { incVerifierBlocking, recordPhaseDuration } from "@/lib/observability/metrics";
import { isBusinessFactsModulePath } from "@/lib/projects/business-facts-module";
import { findVerifiedDemoFormLocations } from "./verified-demo-forms";

/** OpenAI structured-output strict mode requires no optional object keys — keep paths inside `detail`. */
const VerifierFindingsSchema = z.object({
  blocking: z.array(
    z.object({
      id: z.string(),
      detail: z.string(),
    }),
  ),
  quality: z.array(
    z.object({
      id: z.string(),
      detail: z.string(),
    }),
  ),
});

export type VerifierFindings = z.infer<typeof VerifierFindingsSchema>;

/**
 * Completion receipt for the LLM half of `runVerifierPass`.
 *
 * Deterministic scanners always run. The LLM review may be skipped (kill-switch,
 * no key, empty snippet) or fail (provider/timeout/invalid structured output).
 * Those outcomes must not be read as “LLM finished and found zero blockers”.
 */
export type VerifierLlmAvailability = "completed" | "unavailable" | "skipped";

export type VerifierPassResult = VerifierFindings & {
  llmAvailability: VerifierLlmAvailability;
};

/**
 * True when the LLM review produced a structured verdict we may treat as
 * authoritative. Legacy mocks that omit `llmAvailability` stay completed so
 * existing confirmation-rerun tests keep their “empty = clean” meaning.
 * Explicit `unavailable` / `skipped` is fail-closed.
 */
export function didVerifierLlmComplete(
  result: Pick<Partial<VerifierPassResult>, "llmAvailability">,
): boolean {
  return result.llmAvailability !== "unavailable" && result.llmAvailability !== "skipped";
}

/**
 * Receipt-only finding when the first-pass LLM review failed and deterministic
 * scanners produced nothing. Advisory in F2 (`isBuildBreakingFinding` stays
 * false) so a provider flake does not fail a renderable design preview; F3
 * still gates on any blocking finding. Not a defect the LLM fixer can repair.
 */
export const VERIFIER_LLM_UNAVAILABLE_FINDING_ID = "verifier-llm-unavailable";

export function verifierLlmUnavailableFinding(): { id: string; detail: string } {
  return {
    id: VERIFIER_LLM_UNAVAILABLE_FINDING_ID,
    detail:
      "LLM verifier did not complete (provider error, timeout, or invalid structured output). Deterministic scanners found no blockers; this is not a clean LLM review.",
  };
}

/**
 * First-pass gate owner. Provider/timeout/invalid structured output with an
 * empty deterministic list is not “LLM found zero blockers”. Kill-switch /
 * no-key / empty-snippet `skipped` stays empty so operators can disable the
 * LLM review without failing every version. Legacy mocks that omit
 * `llmAvailability` stay completed (empty = clean).
 */
export function applyFirstPassLlmAvailability(
  pass: Pick<Partial<VerifierPassResult>, "llmAvailability">,
  blocking: Array<{ id: string; detail: string }>,
): Array<{ id: string; detail: string }> {
  if (pass.llmAvailability === "unavailable" && blocking.length === 0) {
    return [verifierLlmUnavailableFinding()];
  }
  return blocking;
}

const EMPTY_VERIFIER_FINDINGS: VerifierFindings = {
  blocking: [],
  quality: [],
};

/**
 * Finding ids that we always want surfaced as `blocking` even if the model
 * placed them in `quality`. Keeps the contract stable when prompt drifts.
 */
const FORM_DELIVERY_FINDING_ID = "form-delivery-not-wired";
const FORM_DELIVERY_FINDING_SUFFIX = ": Form has no real delivery.";
const FORCE_BLOCKING_IDS = new Set<string>([
  "navigation-placeholder-actions",
  "footer-dead-links",
  FORM_DELIVERY_FINDING_ID,
]);

/**
 * Newsletter / member-status id classes the LLM may put in `blocking`
 * that are product-quality edge cases, not promotion blockers. Mapped by
 * id class — never by matching the detail text (SM-036).
 *
 * Anchored on the whole id so a substring cannot fail-open an unrelated
 * blocker (`payment-false-success`, `webhook-invalid-payload-runtime`).
 *
 * Prod chat `208c3d04` (2026-08-13):
 *   - `newsletter-invalid-payload-runtime` — null JSON body / `payload.email`
 *   - `newsletter-false-success` — already-unsubscribed / transactional member
 *     reported as a successful subscribe
 */
const ADVISORY_QUALITY_ID_RE =
  /^(?:newsletter-(?:null-payload|invalid-payload|false-success)(?:-runtime)?|(?:already-)?un(?:registered|subscribed)(?:-member)?)$/i;

/**
 * True when a quality-bucketed finding must be promoted to `blocking`.
 * Besides the product-quality FORCE_BLOCKING_IDS, the import name-resolution
 * class (`import-name-collision`, `build-*-import` — shared classifier with
 * `should-start-preview.ts`) is promoted too: F2 init has no server-verify
 * backstop, so a build-breaking finding the LLM mis-buckets as `quality`
 * would otherwise never reach `verifierBlockingFindings` and the F2 gate
 * (prod incident 2026-07-09 follow-up).
 */
function isForcedBlockingFindingId(id: string): boolean {
  if (FORCE_BLOCKING_IDS.has(id)) return true;
  return isBuildBreakingImportFindingId(id);
}

function isAdvisoryQualityFindingId(id: string): boolean {
  return ADVISORY_QUALITY_ID_RE.test(id);
}

/**
 * Severity owner for verifier findings. Prompt text can drift; this map is
 * the contract. FORCE_BLOCKING wins over advisory so a navigation/footer/
 * import-collision finding can never fail-open into quality.
 *
 * Unknown ids keep the LLM bucket — we do not lower severity generally.
 */
export function applyVerifierSeverityMapping(findings: VerifierFindings): VerifierFindings {
  const blocking: VerifierFindings["blocking"] = [];
  const quality: VerifierFindings["quality"] = [];
  const seen = new Set<string>();
  const place = (
    finding: VerifierFindings["blocking"][number],
    current: "blocking" | "quality",
  ) => {
    const key = `${finding.id}\0${finding.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    const bucket = isForcedBlockingFindingId(finding.id)
      ? "blocking"
      : isAdvisoryQualityFindingId(finding.id)
        ? "quality"
        : current;
    (bucket === "blocking" ? blocking : quality).push(finding);
  };
  for (const finding of findings.blocking) place(finding, "blocking");
  for (const finding of findings.quality) place(finding, "quality");
  return { blocking, quality };
}

/**
 * Format verifier blocking findings as fixer-style "errors" for `runLlmFixer`.
 *
 * The verifier returns free-form `detail` strings (often containing the file
 * path inline). The fixer prompt expects errors that look like compiler
 * output — `<file>:<line>:<col> <message>`. We can't always extract a real
 * line/column from verifier output, so we synthesise `1:1` and prefix the
 * detail with a marker so the fixer treats it as a quality blocker rather
 * than a syntax error. The `id` is appended so downstream tooling can
 * still map back to the verifier finding catalogue.
 *
 * SAJ-61 c5: when the finding is `build-breaking-missing-imports` the
 * detail is a Markdown bullet list of `- <file>: uses X but does not
 * import Y`. Split each bullet into its own fixer error line so the LLM
 * sees one structured row per offending file instead of a wall of text.
 */
export function formatVerifierFindingsAsFixerErrors(
  findings: Pick<VerifierFindings, "blocking">,
): string[] {
  const lines: string[] = [];
  for (const f of findings.blocking) {
    const detail = f.detail.trim();
    if (!detail) continue;

    if (f.id === "build-breaking-missing-imports") {
      const bullets = detail
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("- "))
        .map((line) => line.replace(/^-\s+/, ""));
      if (bullets.length > 0) {
        for (const bullet of bullets) {
          const filePathMatch = bullet.match(/^([A-Za-z0-9_./@-]+\.\w{1,5})\s*[:\u2014\-]/);
          const prefix = filePathMatch ? `${filePathMatch[1]}:1:1 ` : "verifier:1:1 ";
          lines.push(`${prefix}[verifier:${f.id}] ${bullet}`);
        }
        continue;
      }
    }

    const looksLikePath = /^[A-Za-z0-9_./@-]+\.\w{1,5}:/.test(detail);
    const prefix = looksLikePath ? "" : "verifier:1:1 ";
    lines.push(`${prefix}[verifier:${f.id}] ${detail}`);
  }
  return lines;
}

/**
 * Extract the unique set of file paths referenced inside verifier blocking
 * findings. Used to seed `runLlmRepairGate({ requiredFiles })` so the LLM
 * fixer knows which files must come back complete in its output. Stays
 * conservative: relies on `<path>.<ext>` matching, never fabricates paths.
 */
export function extractFilePathsFromVerifierFindings(
  findings: Pick<VerifierFindings, "blocking">,
): string[] {
  const files = new Set<string>();
  // SAJ-61 review fix: a single shared `/g` RegExp leaks `lastIndex` across
  // iterations of `findings.blocking`, which can cause `re.exec(detail)` on
  // the second finding to start scanning from somewhere in the middle of
  // its string — silently dropping any path that appears before that
  // offset. Reset `lastIndex` per finding (or instantiate per-iteration);
  // we choose reset because the regex is small and reuse is cheap.
  const re = /(^|[^@A-Za-z0-9_./-])([@A-Za-z0-9_./-]+\.[A-Za-z]{1,5})\b/g;
  for (const f of findings.blocking) {
    const detail = f.detail ?? "";
    if (!detail) continue;
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(detail)) !== null) {
      const candidate = match[2];
      if (!candidate) continue;
      // Skip dotfiles and version-like tokens (e.g. "1.2.3"). We only
      // care about emitted source file references.
      if (/^\d/.test(candidate)) continue;
      if (!/\.(?:tsx?|jsx?|css|scss|json|mjs|cjs)$/i.test(candidate)) continue;
      files.add(candidate);
    }
  }
  return [...files];
}

/**
 * Promote known production-quality issues and build-breaking import findings
 * from `quality` to `blocking` so they cannot silently slip through when the
 * LLM mis-classifies them. Exported for direct unit testing (pure function).
 */
export function promoteForcedBlockingFindings(findings: VerifierFindings): VerifierFindings {
  if (findings.quality.length === 0) return findings;
  const promoted: typeof findings.blocking = [];
  const remainingQuality: typeof findings.quality = [];
  for (const item of findings.quality) {
    if (isForcedBlockingFindingId(item.id)) {
      promoted.push(item);
    } else {
      remainingQuality.push(item);
    }
  }
  if (promoted.length === 0) return findings;
  return {
    blocking: [...findings.blocking, ...promoted],
    quality: remainingQuality,
  };
}

const DETAIL_FILE_PATH_RE = /(^|[^@A-Za-z0-9_./-])([@A-Za-z0-9_./-]+\.(?:tsx?|jsx?))\b/g;
const DETAIL_HASH_HREF_RE = /\bhref\s*(?:=\s*\{?\s*)?(["'`])(#[-A-Za-z0-9_:]+)\1/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fileContainsId(content: string, id: string): boolean {
  const escaped = escapeRegExp(id);
  const idAttr = new RegExp(
    String.raw`\bid\s*=\s*(?:"${escaped}"|'${escaped}'|\{\s*(?:"${escaped}"|'${escaped}'|` +
      "`" +
      escaped +
      "`" +
      String.raw`)\s*\})`,
  );
  return idAttr.test(content);
}

function extractDetailFilePaths(detail: string): string[] {
  DETAIL_FILE_PATH_RE.lastIndex = 0;
  const files = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = DETAIL_FILE_PATH_RE.exec(detail)) !== null) {
    if (match[2]) files.add(match[2].replace(/\\/g, "/"));
  }
  return [...files];
}

function extractDetailHashHrefs(detail: string): string[] {
  DETAIL_HASH_HREF_RE.lastIndex = 0;
  const hashes = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = DETAIL_HASH_HREF_RE.exec(detail)) !== null) {
    if (match[2]) hashes.add(match[2]);
  }
  return [...hashes];
}

function isValidInPageHashNavigationFinding(
  detail: string,
  files: Array<Pick<CodeFile, "path" | "content">>,
): boolean {
  const hashHrefs = extractDetailHashHrefs(detail);
  if (hashHrefs.length === 0) return false;

  const mentionedFiles = extractDetailFilePaths(detail);
  if (mentionedFiles.length === 0) return false;

  const fileMap = new Map(files.map((file) => [file.path.replace(/\\/g, "/"), file.content ?? ""]));
  return hashHrefs.every((hash) => {
    const id = hash.slice(1);
    return mentionedFiles.some((path) => fileContainsId(fileMap.get(path) ?? "", id));
  });
}

const PLACEHOLDER_HREF_RE =
  /<(a|Link|Button)\b[^>]*\bhref\s*=\s*(?:""|''|"#"|'#'|\{\s*(?:""|"#"|''|'#')\s*\})/g;

export function checkNavigationPlaceholderActions(
  files: Array<Pick<CodeFile, "path" | "content">>,
  options: { maxFindings?: number } = {},
): VerifierFindings["blocking"] {
  const maxFindings = options.maxFindings ?? 8;
  const findings: VerifierFindings["blocking"] = [];
  for (const file of files) {
    if (findings.length >= maxFindings) break;
    if (!file.path || !file.content) continue;
    if (!/\.(t|j)sx$/i.test(file.path)) continue;
    PLACEHOLDER_HREF_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PLACEHOLDER_HREF_RE.exec(file.content)) !== null) {
      const rawHrefMatch = match[0].match(/href\s*=\s*(.*?)(?:\s|>|$)/);
      const rawHref = rawHrefMatch?.[1]?.replace(/[{}'"]/g, "").trim() ?? "#";
      if (rawHref.startsWith("#") && rawHref.length > 1) {
        const id = rawHref.slice(1);
        if (fileContainsId(file.content, id)) continue;
      }
      findings.push({
        id: "navigation-placeholder-actions",
        detail: `${file.path}: <${match[1]}> uses placeholder href ${rawHref || "(empty)"}. Provide a real route, in-page target with matching id, submit/action handler, or mark it demo-only.`,
      });
      if (findings.length >= maxFindings) break;
    }
  }
  return findings;
}

export const UNCONFIRMED_CONTACT_FACT_FINDING_ID = "unconfirmed-contact-fact";

// Visitor-facing source only. API routes and server actions hold sender
// addresses, configs and manifests hold package specifiers.
const CONTACT_SCAN_PATH_RE = /\.(?:[cm]?[jt]sx?|html?|mdx?)$/i;
const CONTACT_SCAN_SKIP_PATH_RE =
  /(?:^|\/)(?:app|pages)\/api\/|(?:^|\/)components\/ui\/|\.config\.[cm]?[jt]s$/i;
const SERVER_ONLY_SOURCE_RE = /^\s*["']use server["']|\bimport\s+["']server-only["']/m;
// `logo@2x.png` matches the address shape; an image name is not a mailbox.
const FILE_EXTENSION_TLD_RE =
  /^(?:png|jpe?g|webp|gif|svg|avif|ico|[cm]?[jt]sx?|css|json|html?|mdx?|txt|pdf|mp4|webm)$/i;

function contactEmails(text: string): string[] {
  return emailLiterals(text).filter((address) => {
    const tld = address.slice(address.lastIndexOf(".") + 1);
    return /^[a-z]{2,24}$/.test(tld) && !FILE_EXTENSION_TLD_RE.test(tld);
  });
}

// Text that is never a published contact detail: SVG geometry
// (`viewBox="0 0 1440 320"` reads as the number 001440320), a form field's
// example value (`placeholder="070-123 45 67"`, `placeholder="namn@exempel.se"`)
// and colours with alpha (`#00000000`).
const NON_CONTACT_ATTRIBUTE_RE =
  /(?<![\w-])(?:viewBox|d|points|transform|gradientTransform|patternTransform|values|keyTimes|keySplines|stroke-?dasharray|placeholder)\s*[=:]\s*\{?\s*(["'`])(?:(?!\1)[\s\S])*\1/gi;
const HEX_COLOUR_RE = /#[0-9a-f]{3,8}(?![0-9a-z])/gi;
// "V-07 (2026-11-11)" is a label and a date, not a number to dial.
const ISO_DATE_RE = /(?:19|20)\d{2}-[01]\d-[0-3]\d/;
// Two lone zeros open a coordinate list ("the viewBox, e.g. 0 0 120 40").
const COORDINATE_LIST_RE = /^0\s+0(?:\s|$)/;

function withoutNonContactText(text: string): string {
  return text.replace(NON_CONTACT_ATTRIBUTE_RE, " ").replace(HEX_COLOUR_RE, " ");
}

// A dialable number starts with a trunk 0 or a country code. Dotted values are
// clock ranges ("08.00-17.00"); dates and prices start with other digits.
function contactPhones(text: string): string[] {
  return phoneLiterals(text).filter(
    (value) =>
      !value.includes(".") &&
      !ISO_DATE_RE.test(value) &&
      !COORDINATE_LIST_RE.test(value) &&
      /^(?:\+|0)/.test(normalizeTelephone(value)),
  );
}

function canonicalPhone(value: string): string {
  return normalizeTelephone(value).replace(/^(?:\+|00)46/, "0");
}

// Owner decision 2026-11-20 (config/prompt-core/04-coding-direction.md): a
// sample value labelled visibly next to it is allowed, e.g. «Exempel på
// kontaktuppgifter – byt till era egna» on the line above. Markup and code
// comments between the label and the value are not visible, so they are not
// counted. The window reaches the values right below a one-line label, not the
// next section. A domain, an identifier or a longer word is not a label
// (`info@exempel.se`, `example.com`, `exampleLinks`, «exempelvis»).
const EXAMPLE_LABEL_RE =
  /(?<![\p{L}\d@./-])(?:(?:exempel|example)(?![\p{L}\d_]|\.[\p{L}\d])|t\.\s?ex\.|ex\.|e\.\s?g\.)/giu;
const EXAMPLE_LABEL_WINDOW = 80;
// `/* … */` (also `{/* … */}` in JSX) and a `//` comment that ends before the
// value. A comment still open at the value holds the value itself and is kept.
// `https://` in visible text is not a comment. A string or template literal is
// matched first and kept, so a `/*` inside one (`"/tjanster/*"`) cannot pair
// with the next JSX comment and remove the visible label between them (H18).
const CLOSED_CODE_COMMENT_RE =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*\n/g;

function labelledAsExample(content: string, value: string): boolean {
  const haystack = content.toLowerCase();
  const needle = value.toLowerCase();
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + 1)) {
    const visibleBefore = content
      .slice(Math.max(0, index - 1000), index)
      .replace(/<[^<>]*>/g, " ")
      .replace(/<[^<>]*$/, " ")
      .replace(CLOSED_CODE_COMMENT_RE, (match) => (/^["'`]/.test(match) ? match : " "))
      .replace(/\s+/g, " ");
    for (const label of visibleBefore.matchAll(EXAMPLE_LABEL_RE)) {
      if (label.index >= visibleBefore.length - EXAMPLE_LABEL_WINDOW) return true;
    }
  }
  return false;
}

/**
 * H09: e-mail addresses and phone numbers in generated visitor-facing files
 * that no confirmed source supplied. Confirmed sources are the caller's texts
 * (the customer's own wording) plus the business-facts module, which publish
 * rewrites from Företagsuppgifter. A previous generated version is not a
 * source: a value the model invented once stays reported. Placeholder
 * addresses such as `hello@example.com` are reported the same way unless the
 * customer wrote them. A value with a visible example label right before one
 * of its occurrences in the file is allowed and not reported.
 *
 * Advisory (quality): prompt rules remain the guard against invented contact
 * details; the finalize verifier step keeps these findings in its persisted
 * step telemetry without adding a blocking gate. Street addresses are not
 * detected.
 */
export function checkUnconfirmedContactFacts(
  files: Array<Pick<CodeFile, "path" | "content">>,
  confirmedSources: readonly string[],
  options: { maxFindings?: number } = {},
): VerifierFindings["quality"] {
  const maxFindings = options.maxFindings ?? 8;
  const sources = [
    ...confirmedSources,
    ...files.filter((file) => isBusinessFactsModulePath(file.path)).map((file) => file.content ?? ""),
  ];
  const confirmedEmails = new Set(sources.flatMap(contactEmails));
  const confirmedPhones = new Set(sources.flatMap(contactPhones).map(canonicalPhone));
  const findings: VerifierFindings["quality"] = [];
  for (const file of files) {
    if (findings.length >= maxFindings) break;
    const path = (file.path ?? "").replace(/\\/g, "/");
    const source = file.content ?? "";
    if (!source || !CONTACT_SCAN_PATH_RE.test(path) || CONTACT_SCAN_SKIP_PATH_RE.test(path)) continue;
    if (isBusinessFactsModulePath(path) || SERVER_ONLY_SOURCE_RE.test(source)) continue;
    const content = withoutNonContactText(source);
    const unconfirmedPhones = new Map<string, string>();
    const labelledPhones = new Set<string>();
    for (const phone of contactPhones(content)) {
      const key = canonicalPhone(phone);
      if (confirmedPhones.has(key)) continue;
      if (labelledAsExample(content, phone)) labelledPhones.add(key);
      else if (!unconfirmedPhones.has(key)) unconfirmedPhones.set(key, phone);
    }
    const unconfirmed = [
      ...contactEmails(content).filter((email) => !confirmedEmails.has(email) && !labelledAsExample(content, email)),
      ...[...unconfirmedPhones].filter(([key]) => !labelledPhones.has(key)).map(([, phone]) => phone),
    ];
    if (unconfirmed.length === 0) continue;
    findings.push({
      id: UNCONFIRMED_CONTACT_FACT_FINDING_ID,
      detail: `${path}: contact detail ${unconfirmed.slice(0, 4).map((value) => JSON.stringify(value)).join(", ")} is not in the customer's order or the confirmed business facts.`,
    });
  }
  return findings;
}

const CONTACT_INTEGRATION_RE =
  /fetch\(\s*["'`]\/api\/contact(?:["'`]|\/|\?)|action\s*=\s*["'`]\/api\/contact|data-integration-endpoint\s*=\s*["'`]\/api\/contact/;
// Path tokens like `contact-form.tsx` must not count — only the finding prose.
const CONTACT_SUBMIT_FINDING_RE =
  /\b(?:submit|type=["']submit["']|form(?:ular(?:et)?)?\s+action|\/api\/contact|skicka(?:\s+meddelande)?)\b/i;
const CONTACT_FORM_IDENTITY_RE =
  /\/api\/contact|\bcontact form\b|\bkontaktformulär\w*\b|\bkontaktform(?:en|uläret)?\b/i;

function fileHasContactIntegration(content: string): boolean {
  return CONTACT_INTEGRATION_RE.test(content);
}

function countHtmlForms(content: string): number {
  return content.match(/<form\b/gi)?.length ?? 0;
}

function stripDetailFilePaths(detail: string): string {
  DETAIL_FILE_PATH_RE.lastIndex = 0;
  return detail.replace(DETAIL_FILE_PATH_RE, "$1");
}

function isIntegratedContactFormNavigationFinding(
  detail: string,
  files: Array<Pick<CodeFile, "path" | "content">>,
): boolean {
  const prose = stripDetailFilePaths(detail);
  if (!CONTACT_SUBMIT_FINDING_RE.test(prose)) return false;
  const mentionedFiles = extractDetailFilePaths(detail);
  if (mentionedFiles.length === 0) {
    return /\/api\/contact/.test(prose) && files.some((file) => fileHasContactIntegration(file.content ?? ""));
  }
  const fileMap = new Map(files.map((file) => [file.path.replace(/\\/g, "/"), file.content ?? ""]));
  return mentionedFiles.some((path) => {
    const content = fileMap.get(path) ?? "";
    if (!fileHasContactIntegration(content)) return false;
    // A working /api/contact form must not silence another form's submit
    // in the same file. Multi-form files need an explicit contact identity.
    if (countHtmlForms(content) > 1 && !CONTACT_FORM_IDENTITY_RE.test(prose)) {
      return false;
    }
    return true;
  });
}

export function suppressValidInPageAnchorNavigationFindings(
  findings: VerifierFindings,
  files: Array<Pick<CodeFile, "path" | "content">>,
): VerifierFindings {
  const shouldKeep = (finding: { id: string; detail: string }) => {
    if (finding.id !== "navigation-placeholder-actions") return true;
    if (isValidInPageHashNavigationFinding(finding.detail, files)) return false;
    if (isIntegratedContactFormNavigationFinding(finding.detail, files)) return false;
    return true;
  };

  return {
    blocking: findings.blocking.filter(shouldKeep),
    quality: findings.quality.filter(shouldKeep),
  };
}

// Quoted module specifier inside a verifier detail: `resend`, "stripe",
// '@supabase/supabase-js'. The verifier writes prose, so the specifier is the
// only machine-checkable token we can trust here.
const DETAIL_QUOTED_SPECIFIER_RE = /[`'"]([@\w][\w@./-]*)[`'"]/g;

// Conventional default-export constructor names for tier-3 SDKs, for the
// details that name the symbol but not the module ("has no `Resend` import").
// Deliberately tiny and unambiguous — each entry is re-checked against the
// deny-list at match time, so removing a module from the deny-list also
// disarms its symbol here.
const TIER3_SDK_SYMBOL_MODULES: ReadonlyMap<string, string> = new Map([
  ["Resend", "resend"],
  ["Stripe", "stripe"],
  ["OpenAI", "openai"],
  ["Anthropic", "@anthropic-ai/sdk"],
]);

/**
 * A quoted token that plausibly names an npm module rather than a file, a
 * local alias or an identifier. Package names are lowercase, so this also
 * keeps PascalCase symbols (`Resend`) out of the module buckets — those are
 * resolved through `TIER3_SDK_SYMBOL_MODULES` instead.
 */
function looksLikeModuleSpecifier(token: string): boolean {
  if (/\.(t|j)sx?$|\.json$/i.test(token)) return false;
  if (token.startsWith("./") || token.startsWith("../") || token.startsWith("@/")) {
    return false;
  }
  return /^[a-z@][\w@./-]*$/.test(token);
}

/**
 * True when the finding is EXCLUSIVELY about tier-3 SDK imports. A detail that
 * also names a non-tier-3 module ("NextResponse from `next/server` and z from
 * `zod` are missing, plus `resend`") must NOT be suppressed — dropping it
 * wholesale would lose the legitimate `zod`/`next/server` error along with the
 * policy-expected one.
 */
function isTier3OnlyImportFinding(detail: string): boolean {
  DETAIL_QUOTED_SPECIFIER_RE.lastIndex = 0;
  let sawTier3 = false;
  let sawOtherModule = false;
  let match: RegExpExecArray | null;
  while ((match = DETAIL_QUOTED_SPECIFIER_RE.exec(detail)) !== null) {
    const token = match[1];
    const mappedFromSymbol = TIER3_SDK_SYMBOL_MODULES.get(token);
    if (mappedFromSymbol && isTier3SdkModule(mappedFromSymbol)) {
      sawTier3 = true;
      continue;
    }
    if (!looksLikeModuleSpecifier(token)) continue;
    if (isTier3SdkModule(token)) sawTier3 = true;
    else sawOtherModule = true;
  }
  return sawTier3 && !sawOtherModule;
}

/**
 * F2 strips tier-3 SDK imports on purpose (`tier3-sdk-guard-fixer`), and the
 * deterministic import repair refuses to add them back in F2. The verifier
 * does not know that, so it reads the result as a bug and reports "uses
 * `new Resend(apiKey)` but has no `Resend` import" as a Blocker — which then
 * burns an LLM repair call that cannot succeed, because re-adding the import
 * is exactly what the policy forbids.
 *
 * Prod (2026-07-22 → 07-29) shows this loop repeating on essentially every F2
 * site with a contact form: same file, same finding, `still-failing` from the
 * verifier fixer each time.
 *
 * So in F2 a missing tier-3 SDK import is the expected end state, not a
 * defect: drop those findings. F3 is where the SDK is actually installed and
 * a missing import IS a real error, so nothing is suppressed there.
 */
export function suppressTier3StrippedImportFindings(
  findings: VerifierFindings,
  options: { stage?: string | null } = {},
): VerifierFindings {
  if (options.stage === "integrations") return findings;

  const shouldKeep = (finding: { id: string; detail: string }) => {
    const mentionsImport = /import/i.test(finding.id) || /import/i.test(finding.detail);
    if (!mentionsImport) return true;
    return !isTier3OnlyImportFinding(finding.detail);
  };

  return {
    blocking: findings.blocking.filter(shouldKeep),
    quality: findings.quality.filter(shouldKeep),
  };
}

type JsonValue = null | string | number | boolean | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue | undefined };
type ProviderOptionsRecord = Record<string, JsonObject>;

/**
 * Honor the phase manifest when thinking is off. The Responses API defaults an
 * omitted `reasoningEffort` to medium and silently re-enables hidden
 * reasoning — same trap as llm-fixer.ts. Never send `reasoningSummary` here
 * (verifier has no thinking stream).
 */
export function resolveVerifierProviderOptions(params: {
  modelId: string;
  thinking: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningMode?: ReasoningMode;
}): ProviderOptionsRecord | undefined {
  const modelId = resolveOwnEngineModelId(params.modelId);
  const { thinking, reasoningEffort, reasoningMode } = params;
  if (isAnthropicModel(modelId)) {
    return buildAnthropicProviderOptions({ modelId, thinking, effort: reasoningEffort ?? "low" });
  }
  // Fast per the manifest (owner decision 2026-12-10): the verifier runs before the version is saved.
  const serviceTier = workloadOpenAIServiceTierOption("post_generation_verifier");
  if (thinking) {
    return {
      openai: {
        reasoningEffort: clampOpenAIReasoningEffort(modelId, reasoningEffort ?? "low"),
        ...(reasoningMode ? { reasoningMode } : {}),
        ...serviceTier,
      },
    };
  }
  const effort = resolveOpenAIReasoningEffort(modelId, reasoningEffort);
  const openai = { ...(effort ? { reasoningEffort: effort } : {}), ...serviceTier };
  return Object.keys(openai).length > 0 ? { openai } : undefined;
}

export function isVerifierPassEnabled(): boolean {
  const v = process.env.SAJTMASKIN_VERIFIER_PASS?.trim().toLowerCase();
  if (v === "0" || v === "false" || v === "off") return false;
  return true;
}

function buildVerifierPromptSnippetFromFiles(files: CodeFile[], charsPerFile: number): string {
  const parts: string[] = [];
  for (const f of files) {
    if (!f.path || f.content == null) continue;
    // FOTO F1: a binary file is one line, never its bytes, whoever called.
    const c = isNonTextContentFile(f)
      ? nonTextFileView(f)
      : f.content.length > charsPerFile
        ? `${f.content.slice(0, charsPerFile)}\n…[truncated]`
        : f.content;
    parts.push(`--- FILE: ${f.path} ---\n${c}`);
  }
  return parts.join("\n\n");
}

// Built at runtime so this module's source does not literally contain the
// substring `motion-reduce:hidden`. That keeps the deterministic snapshot
// checks (`file-contains` / `file-not-contains`) stable across the gen
// pipeline even when string-based hooks scan source files for the bug
// pattern itself.
const MOTION_REDUCE_HIDDEN = `motion-reduce` + `:hidden`;
const CANVAS_WITH_CLASSNAME_RE =
  /<Canvas\b[^>]*className\s*=\s*(?:"[^"]*"|'[^']*'|`[^`]*`|\{[^}]*\})/g;
const R3F_IMPORT_RE =
  /from\s+["']@react-three\/fiber["']|import\s*\(\s*["']@react-three\/fiber["']\s*\)/;
const JSX_CANVAS_RE = /<Canvas\b/;
// R3F usage signals for split-out scene children that don't own `<Canvas>` or
// the import themselves: R3F intrinsic primitives (`<mesh>`, `<group>`, …),
// lowercase `*Geometry`/`*Material`/`*Light` intrinsics (`<boxGeometry>`,
// `<meshStandardMaterial>`, `<ambientLight>`), and the R3F render hooks.
const R3F_INTRINSIC_RE =
  /<(?:mesh|instancedMesh|group|points|primitive|scene)\b|<[a-z][A-Za-z]*(?:Geometry|Material|Light)\b|\b(?:useFrame|useThree|useLoader)\b/;
const USE_CLIENT_RE = /^\s*["']use client["']\s*;?/m;
const ELEMENT_WITH_CLASSNAME_RE =
  /<[A-Za-z][A-Za-z0-9]*\b[^>]*className\s*=\s*(?:"[^"]*"|'[^']*'|`[^`]*`)/g;

/**
 * Strip JS/TS line and block comments plus string literals so downstream
 * regex scans don't trip on capitalised words that appear inside text,
 * error messages or type comments. Conservative: keeps whitespace and
 * newlines so line-based regex still works on the scrubbed source.
 */
function stripCommentsAndStrings(source: string): string {
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    // Line comment
    if (ch === "/" && next === "/") {
      const eol = source.indexOf("\n", i + 2);
      const end = eol === -1 ? len : eol;
      out += " ".repeat(end - i);
      i = end;
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? len : close + 2;
      // Preserve newlines so error line numbers still roughly line up.
      for (let j = i; j < end; j++) out += source[j] === "\n" ? "\n" : " ";
      i = end;
      continue;
    }
    // Double/single quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len) {
        const c = source[i];
        if (c === "\\" && i + 1 < len) {
          out += "  ";
          i += 2;
          continue;
        }
        if (c === quote) {
          out += quote;
          i++;
          break;
        }
        out += c === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    // Template literal (no nested expression tracking — we just blank the
    // contents; good enough to avoid false positives from code samples
    // quoted in template strings).
    if (ch === "`") {
      out += "`";
      i++;
      while (i < len) {
        const c = source[i];
        if (c === "\\" && i + 1 < len) {
          out += "  ";
          i += 2;
          continue;
        }
        if (c === "`") {
          out += "`";
          i++;
          break;
        }
        out += c === "\n" ? "\n" : " ";
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Deterministic check for undefined capitalised JSX component references.
 *
 * Catches the "model invented a component name" failure mode — e.g.
 * `<Cuboid />` (drei/rapier confusion), `<Lucide />`, `<Box3d />` etc. —
 * where the generated `.tsx` uses a symbol that is neither imported nor
 * locally declared. TypeScript + ESLint will also catch it, but those
 * run on the preview-host verify lane AFTER streaming; this runs in-app
 * so the repair-loop can surface a precise, file+symbol-scoped finding
 * to the fixer BEFORE the next verify round.
 *
 * Conservative by design: we skip files with dynamic patterns the simple
 * scanner cannot interpret (re-exports, `React.lazy`, `createElement`)
 * so false positives stay at zero. The cost of missing a real undefined
 * symbol is bounded — tsc/eslint still catches it on the verify lane.
 */
/**
 * Build the `detail` string for an undefined-JSX-symbol finding. Three cases,
 * most-specific first, so the fixer gets a precise, non-misleading instruction:
 *
 *  1. DOM-interface tag (`<HTMLFormElement/>`): deterministic — name the exact
 *     lowercase HTML tag and explicitly forbid pulling in a library/component.
 *     (This class is also fixed deterministically by `dom-builtin-jsx-fixer`
 *     before the LLM; the precise hint is the belt-and-suspenders fallback.)
 *  2. File genuinely uses R3F/`<Canvas>`: keep the react-three primitive hint.
 *  3. Otherwise: neutral "import or replace" — NO react-three hint (it used to
 *     be emitted unconditionally and misled the fixer, prod chat 8bf59f13).
 */
export function buildUndefinedJsxDetail(path: string, name: string, fileUsesR3F: boolean): string {
  const htmlTag = resolveHtmlInterfaceTag(name);
  if (htmlTag) {
    return `${path}: \`<${name} />\` is a DOM interface type, not a JSX component. Replace it with the lowercase HTML tag \`<${htmlTag}>\` and keep the same props/children. Do NOT import a library or introduce a new component to satisfy \`${name}\`.`;
  }
  const base = `${path}: \`<${name} />\` is used but \`${name}\` is neither imported nor declared in this file. Either import it from the correct package or replace it with a supported element.`;
  if (fileUsesR3F) {
    return `${base} (If the model meant a React Three Fiber primitive, use lowercase \`<mesh>\` + \`<boxGeometry>\`, or import \`Box\` from \`@react-three/drei\`.)`;
  }
  return base;
}

/**
 * Parse the file + symbol out of an `undefined-jsx-symbol` finding whose
 * detail uses the base "is used but neither imported nor declared" wording
 * from {@link buildUndefinedJsxDetail}. Returns `null` for every other
 * finding shape — including the DOM-interface variant, which is owned by the
 * deterministic `dom-builtin-jsx-fixer` and must NOT be routed to an import
 * fixer. Consumed by the finalize verifier-phase to translate these findings
 * into `Cannot find name 'X'` diagnostics for the deterministic import
 * repair, so trivially-known imports (Link, Button, …) never need the LLM.
 */
const UNDEFINED_JSX_DETAIL_RE =
  /^(.+?): `<([A-Za-z_$][\w$]*) \/>` is used but `\2` is neither imported nor declared in this file\./;

export function parseUndefinedJsxSymbolFinding(finding: {
  id: string;
  detail: string;
}): { file: string; symbol: string } | null {
  if (finding.id !== "undefined-jsx-symbol") return null;
  const match = finding.detail.match(UNDEFINED_JSX_DETAIL_RE);
  if (!match) return null;
  return { file: match[1].trim(), symbol: match[2] };
}

/** LLM finding ids for the missing-import class (`missing-imports-runtime`, `missing-resend-import`, …). */
const MISSING_IMPORT_CLASS_ID_RE = /^missing-[a-z0-9-]*imports?(?:-[a-z0-9-]+)?$/i;
/** Deterministic/build-lane ids for the same class (`build-breaking-missing-imports`, …). */
const BUILD_IMPORT_CLASS_ID_RE = /^build-[a-z-]*imports?$/i;

/**
 * True for verifier findings that claim a symbol is used without an import.
 * `import-name-collision` is deliberately excluded — a collision is not an
 * absence, so it must not be routed to the known-import catalog.
 */
export function isMissingImportClassFindingId(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  if (normalized === "undefined-jsx-symbol") return true;
  if (normalized === "import-name-collision") return false;
  return MISSING_IMPORT_CLASS_ID_RE.test(normalized) || BUILD_IMPORT_CLASS_ID_RE.test(normalized);
}

// Directory segments may include a Next route-group/intercept `(name)/`
// AFTER a normal segment (`app/(marketing)/page.tsx`). `()` is NOT added to
// the general class: `(see app/page.tsx)` must keep extracting `app/page.tsx`,
// and a prefix-`(` must not swallow `marketing)/page.tsx`.
const IMPORT_REPAIR_FILE_RE =
  /(?:^|[\s`"'(\[-])((?:[A-Za-z0-9_.@\[\]-]+\/(?:\([^\/)]*\)[A-Za-z0-9_.@\[\]-]*\/)*)*[A-Za-z0-9_.\[\]-]+\.(?:tsx|ts|jsx|js|mjs|cjs))(?=$|[\s`"'):\],])/;

const IMPORT_REPAIR_SYMBOL_STOP_WORDS = new Set([
  "it",
  "its",
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "them",
  "from",
  "for",
  "and",
  "nor",
  "or",
  "of",
  "in",
  "is",
  "are",
  "was",
  "any",
  "anything",
  "something",
  "one",
]);

const IMPORT_REPAIR_SYMBOL_RES: readonly RegExp[] = [
  /\buses\s+[`<]{0,2}([A-Za-z_$][\w$]*)/gi,
  /\b(?:import|imports|imported|importing)\s+[`<]{0,2}([A-Za-z_$][\w$]*)/gi,
  /`<?([A-Za-z_$][\w$]*)\s*\/?>?`\s+is\s+(?:used|referenced|missing|undefined|neither|not|never)/gi,
];

/**
 * Translate a verifier finding into `{ file, symbol }` refs the deterministic
 * import repair can consume as synthetic `Cannot find name 'X'` diagnostics.
 *
 * Covers `undefined-jsx-symbol` (canonical wording only — the DOM-interface
 * variant stays with `dom-builtin-jsx-fixer`) and LLM/build missing-import
 * ids (`missing-imports-runtime`, `build-breaking-missing-imports`, …).
 * Returns `[]` when the finding is not an import-absence claim or cannot
 * be parsed — the residue still reaches the LLM gate.
 */
export function parseImportRepairRefsFromFinding(finding: {
  id: string;
  detail: string;
}): Array<{ file: string; symbol: string }> {
  if (finding.id === "undefined-jsx-symbol") {
    const parsed = parseUndefinedJsxSymbolFinding(finding);
    return parsed ? [parsed] : [];
  }
  if (!isMissingImportClassFindingId(finding.id)) return [];

  const bulletLines = finding.detail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "));
  const segments = bulletLines.length > 0 ? bulletLines : [finding.detail];
  const refs: Array<{ file: string; symbol: string }> = [];
  for (const segment of segments) {
    const fileMatch = segment.match(IMPORT_REPAIR_FILE_RE);
    if (!fileMatch?.[1]) continue;
    const file = fileMatch[1];
    const symbols = new Set<string>();
    for (const pattern of IMPORT_REPAIR_SYMBOL_RES) {
      pattern.lastIndex = 0;
      for (const match of segment.matchAll(pattern)) {
        const symbol = match[1];
        if (!symbol) continue;
        if (IMPORT_REPAIR_SYMBOL_STOP_WORDS.has(symbol.toLowerCase())) continue;
        symbols.add(symbol);
      }
    }
    for (const symbol of symbols) refs.push({ file, symbol });
  }
  return refs;
}

export function checkUndefinedJsxSymbols(
  files: Array<Pick<CodeFile, "path" | "content">>,
  options: { maxFindings?: number } = {},
): VerifierFindings["blocking"] {
  const maxFindings = options.maxFindings ?? 12;
  const findings: VerifierFindings["blocking"] = [];

  for (const f of files) {
    if (findings.length >= maxFindings) break;
    if (!f.path || !f.content) continue;
    if (!/\.(t|j)sx$/i.test(f.path)) continue;

    // Bail on patterns that introduce components dynamically — we'd rather
    // miss than false-positive. SAJ-33 (2026-04-22 audit): tidigare skippades
    // hela filen så fort den innehöll bokstäverna `lazy(` (t.ex. en egen
    // util `lazyRetry(...)` eller `db.users.lazy(...)`), vilket dolde
    // verkliga undefined-JSX-symboler. Begränsa bailouten till `lazy(` som
    // rimligen är React.lazy — antingen namespace-anropat eller importerat
    // från "react" / "react-dom".
    if (/\bcreateElement\s*\(/.test(f.content)) continue;
    if (/\bReact\.lazy\s*\(/.test(f.content)) continue;
    const lazyImportedFromReact =
      /import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*['"]react['"]/.test(f.content) ||
      /import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*['"]react-dom['"]/.test(f.content);
    if (lazyImportedFromReact && /\blazy\s*\(/.test(f.content)) continue;

    const scrubbed = stripCommentsAndStrings(f.content);
    const declared = collectDeclaredIdentifiers(scrubbed);
    const paramAliasScopes = collectParamAliasScopes(scrubbed);
    const seen = new Set<string>();
    // The React Three Fiber hint is only relevant for files that actually use
    // R3F. Appending it to every undefined-symbol finding misled the fixer into
    // "repairing" a plain `<HTMLFormElement/>` by pulling in a Three.js canvas
    // (prod chat 8bf59f13, 2026-07-01). Gate it on real R3F use — including
    // split-out mesh-only scene children where the PARENT owns `<Canvas>`/the
    // import, so those still get the R3F hint (Codex #338 P2): detect R3F
    // intrinsics (`<mesh>`, `<group>`, `*Geometry/*Material/*Light`) + hooks.
    const fileUsesR3F =
      R3F_IMPORT_RE.test(f.content) ||
      JSX_CANVAS_RE.test(f.content) ||
      R3F_INTRINSIC_RE.test(f.content);

    // The negative lookbehind guards against TypeScript generic type
    // arguments: `FormEvent<HTMLFormElement>`, `Promise<Response>`,
    // `ChangeEvent<HTMLInputElement>` all have `<` preceded by an identifier
    // character and are NOT JSX. Prod incident 2026-07-03 (chat cc10e7de,
    // v1/v5/v8): the un-guarded scan flagged the type argument in a perfectly
    // valid `handleSubmit(event: FormEvent<HTMLFormElement>)` as
    // `undefined-jsx-symbol` — a finding no fixer can resolve (there is
    // nothing to fix), so the version failed verification three times. Real
    // JSX tags are only ever preceded by whitespace, `(`, `{`, `;`, `=`, `>`,
    // `,`, `!`, `&`, `|`, `?`, `:`, `[` or line start — same tradeoff as the
    // sibling regex in `dom-builtin-jsx-fixer.ts` (keyword-abutting JSX like
    // `return<Foo/>` is not matched; formatted LLM output never emits that).
    const JSX_OPENING_TAG = /(?<![A-Za-z0-9_$.])<([A-Z][A-Za-z0-9_$]*)(?:\.[A-Za-z0-9_$]+)*[\s/>]/g;
    let match: RegExpExecArray | null;
    while ((match = JSX_OPENING_TAG.exec(scrubbed)) !== null) {
      const name = match[1];
      if (!name || seen.has(name)) continue;
      if (ALWAYS_IN_SCOPE.has(name) || declared.has(name)) {
        seen.add(name);
        continue;
      }
      // Param-destructure aliases (`{ icon: Icon }`) are function-scoped.
      // Do not mark `seen` on an in-scope hit — a later `<Icon />` in a
      // sibling function is a real ReferenceError and must still be flagged.
      if (isBoundByParamAlias(paramAliasScopes, match.index, name)) continue;
      seen.add(name);
      findings.push({
        id: "undefined-jsx-symbol",
        detail: buildUndefinedJsxDetail(f.path, name, fileUsesR3F),
      });
      if (findings.length >= maxFindings) break;
    }
  }

  return findings;
}

/**
 * Identifiers that are always considered in-scope for JSX even when not
 * explicitly imported in the file. `React` is the classic case (old JSX
 * transform, or namespaced access like `<React.Suspense>`). `Fragment`
 * is included because some toolchains auto-inject it.
 */
const ALWAYS_IN_SCOPE = new Set<string>(["React", "Fragment"]);

/**
 * Bindings introduced by `{ A, B: C, ...rest = Default }`. Nested object/array
 * parts are skipped — we'd rather miss a nested alias than invent names —
 * but top-level siblings beside them (`icon: Icon` next to `nested: { x }`)
 * are still registered.
 */
function addObjectDestructureBindings(body: string | undefined, declared: Set<string>): void {
  if (!body) return;
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  for (const part of parts) {
    if (part.includes("{") || part.includes("[")) continue;
    let trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("...")) trimmed = trimmed.slice(3).trim();
    const eq = trimmed.indexOf("=");
    if (eq !== -1) trimmed = trimmed.slice(0, eq).trim();
    const alias = trimmed.split(/\s*:\s*/).pop();
    const id = alias?.trim();
    if (id && /^[A-Za-z_$][\w$]*$/.test(id)) declared.add(id);
  }
}

type ParamAliasScope = {
  aliases: Set<string>;
  start: number;
  end: number;
};

/**
 * Quote-aware balanced close for `{` / `(` / `[`. Copied in spirit from
 * `extractArrayBody` (`src/lib/gen/scaffolds/sync-nav-from-route-plan.ts`)
 * and `findBalancedRange`
 * (`src/lib/gen/stream/finalize-preflight/home-route-analysis.ts`): depth
 * count, skip quoted spans, return null on mismatch/EOF so callers can
 * fail closed.
 */
function findBalancedClose(source: string, openIndex: number): number | null {
  const open = source[openIndex];
  const close = open === "{" ? "}" : open === "(" ? ")" : open === "[" ? "]" : null;
  if (!close) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return null;
}

function skipWhitespace(source: string, i: number): number {
  while (i < source.length && /\s/.test(source[i]!)) i += 1;
  return i;
}

/**
 * Skip optional `: Type` after a parameter list. Stops at a depth-0 `{`
 * (function body) or `=>` (arrow) without consuming it. Returns null if
 * the type never terminates — fail closed.
 */
function skipOptionalTypeAnnotation(source: string, from: number): number | null {
  let i = skipWhitespace(source, from);
  if (source[i] !== ":") return i;
  i = skipWhitespace(source, i + 1);
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: string | null = null;
  let started = false;
  while (i < source.length) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
      if (started && (ch === "{" || (ch === "=" && source[i + 1] === ">"))) {
        return i;
      }
    }
    if (ch === "<") angle += 1;
    else if (ch === ">" && angle > 0) angle -= 1;
    else if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "{") brace += 1;
    else if (ch === "}" && brace > 0) brace -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    if (!/\s/.test(ch)) started = true;
    i += 1;
  }
  return null;
}

/**
 * Arrow without a brace body (`=> <Icon />`, `=> (<div/>)`): span is the
 * expression until the next top-level delimiter (`;`, `,`, unmatched close)
 * or, failing that, the rest of the enclosing expression through EOF —
 * never the whole file from index 0.
 */
function scanExpressionEnd(source: string, start: number): number {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") {
      if (paren === 0) return i - 1;
      paren -= 1;
    } else if (ch === "{") brace += 1;
    else if (ch === "}") {
      if (brace === 0) return i - 1;
      brace -= 1;
    } else if (ch === "[") bracket += 1;
    else if (ch === "]") {
      if (bracket === 0) return i - 1;
      bracket -= 1;
    } else if ((ch === ";" || ch === ",") && paren === 0 && brace === 0 && bracket === 0) {
      return i - 1;
    }
  }
  return source.length - 1;
}

function scopeFromParamObjectHead(
  source: string,
  matchIndex: number,
  matchText: string,
  kind: "function" | "arrow",
): ParamAliasScope | null {
  const openBrace = matchIndex + matchText.length - 1;
  if (source[openBrace] !== "{") return null;
  const destructClose = findBalancedClose(source, openBrace);
  if (destructClose === null) return null;
  const aliases = new Set<string>();
  addObjectDestructureBindings(source.slice(openBrace + 1, destructClose), aliases);
  if (aliases.size === 0) return null;

  const parenOpen = matchIndex + matchText.lastIndexOf("(");
  if (source[parenOpen] !== "(") return null;
  const paramClose = findBalancedClose(source, parenOpen);
  if (paramClose === null) return null;

  const afterParams = skipOptionalTypeAnnotation(source, paramClose + 1);
  if (afterParams === null) return null;

  if (kind === "function") {
    if (source[afterParams] !== "{") return null;
    const bodyClose = findBalancedClose(source, afterParams);
    if (bodyClose === null) return null;
    return { aliases, start: afterParams, end: bodyClose };
  }

  if (source[afterParams] !== "=" || source[afterParams + 1] !== ">") return null;
  const bodyStart = skipWhitespace(source, afterParams + 2);
  if (bodyStart >= source.length) return null;
  const head = source[bodyStart];
  if (head === "{" || head === "(") {
    const close = findBalancedClose(source, bodyStart);
    if (close === null) return null;
    return { aliases, start: bodyStart, end: close };
  }
  const exprEnd = scanExpressionEnd(source, bodyStart);
  if (exprEnd < bodyStart) return null;
  return { aliases, start: bodyStart, end: exprEnd };
}

function collectParamAliasScopes(scrubbedSource: string): ParamAliasScope[] {
  const scopes: ParamAliasScope[] = [];

  const FN_PARAM_OBJECT_DESTRUCT_RE =
    /\b(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*(?:<[^<>]*>)?\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = FN_PARAM_OBJECT_DESTRUCT_RE.exec(scrubbedSource)) !== null) {
    const scope = scopeFromParamObjectHead(scrubbedSource, m.index, m[0], "function");
    if (scope) scopes.push(scope);
  }

  const ARROW_PARAM_OBJECT_DESTRUCT_RE = /\(\s*\{/g;
  while ((m = ARROW_PARAM_OBJECT_DESTRUCT_RE.exec(scrubbedSource)) !== null) {
    const scope = scopeFromParamObjectHead(scrubbedSource, m.index, m[0], "arrow");
    if (scope) scopes.push(scope);
  }

  return scopes;
}

function isBoundByParamAlias(scopes: ParamAliasScope[], index: number, name: string): boolean {
  for (const scope of scopes) {
    if (index >= scope.start && index <= scope.end && scope.aliases.has(name)) return true;
  }
  return false;
}

function collectDeclaredIdentifiers(scrubbedSource: string): Set<string> {
  const declared = new Set<string>();

  // Named imports: `import { A, B as C, D } from "..."` (supports multi-line).
  const NAMED_IMPORT_RE =
    /import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([\s\S]*?)\}\s*from\s+['"][^'"]+['"]/g;
  let m: RegExpExecArray | null;
  while ((m = NAMED_IMPORT_RE.exec(scrubbedSource)) !== null) {
    const body = m[1];
    if (!body) continue;
    for (const part of body.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const alias = trimmed.split(/\s+as\s+/).pop();
      const id = alias?.trim().replace(/^type\s+/, "");
      if (id && /^[A-Za-z_$][\w$]*$/.test(id)) declared.add(id);
    }
  }

  // Default / namespace / side-effect-only imports.
  const DEFAULT_IMPORT_RE =
    /import\s+([A-Za-z_$][\w$]*)(?:\s*,\s*(?:\{[\s\S]*?\}|\*\s+as\s+[A-Za-z_$][\w$]*))?\s+from\s+['"][^'"]+['"]/g;
  while ((m = DEFAULT_IMPORT_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }
  const NAMESPACE_IMPORT_RE = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]+['"]/g;
  while ((m = NAMESPACE_IMPORT_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }

  // Top-level-ish declarations: function, class, const/let/var NAME.
  const FN_DECL_RE =
    /\b(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g;
  while ((m = FN_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }
  const CLASS_DECL_RE = /\b(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = CLASS_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }
  const VAR_DECL_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[=:]/g;
  while ((m = VAR_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }

  // Object-destructured consts: `const { A, B: C } = obj;`
  // File-wide by design (pre-existing). Parameter-destructure aliases are
  // NOT registered here — they are function-scoped via collectParamAliasScopes.
  const OBJECT_DESTRUCT_RE = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=/g;
  while ((m = OBJECT_DESTRUCT_RE.exec(scrubbedSource)) !== null) {
    addObjectDestructureBindings(m[1], declared);
  }

  // Array-destructured consts: `const [A, B = Default, ...rest] = tuple;`
  // Handles the `const [Component, setComponent] = useState(Initial)` pattern
  // plus holes (`const [, Second]`), defaults, and rest elements. Nested
  // destructuring (`const [{ x }, [y]] = …`) is skipped — conservative.
  const ARRAY_DESTRUCT_RE = /\b(?:const|let|var)\s*\[([^\]]+)\]\s*=/g;
  while ((m = ARRAY_DESTRUCT_RE.exec(scrubbedSource)) !== null) {
    const body = m[1];
    if (!body) continue;
    for (const part of body.split(",")) {
      let trimmed = part.trim();
      if (!trimmed) continue; // hole, e.g. `const [, second] = …`
      if (trimmed.startsWith("...")) trimmed = trimmed.slice(3).trim();
      const eq = trimmed.indexOf("=");
      if (eq !== -1) trimmed = trimmed.slice(0, eq).trim();
      // Skip nested object/array patterns — conservative.
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) continue;
      if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) declared.add(trimmed);
    }
  }

  // Type-only symbols also count — someone could JSX-reference a type
  // in error; we want to still treat it as "defined" to avoid noise.
  const TYPE_DECL_RE = /\btype\s+([A-Za-z_$][\w$]*)\s*=/g;
  while ((m = TYPE_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }
  const INTERFACE_DECL_RE = /\binterface\s+([A-Za-z_$][\w$]*)/g;
  while ((m = INTERFACE_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }
  const ENUM_DECL_RE = /\benum\s+([A-Za-z_$][\w$]*)/g;
  while ((m = ENUM_DECL_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) declared.add(m[1]);
  }

  // SAJ-33 (2026-04-22 audit): TS generic type parameters (`function f<T>`,
  // `class Foo<T, U>`, `interface Bar<T extends X>`, `type Baz<T> = …`, and
  // arrow generics `<T,>(x) => …`) look like JSX opening tags to the coarse
  // `JSX_OPENING_TAG` regex. Register the declared type-parameter names here
  // so legitimate .tsx code with generics does not get flagged with
  // `undefined-jsx-symbol: T` and block the quality gate.
  const addGenericParams = (paramList: string) => {
    for (const part of paramList.split(",")) {
      const head = part
        .trim()
        .replace(/^readonly\s+/, "")
        .match(/^([A-Za-z_$][\w$]*)/);
      if (head && head[1]) declared.add(head[1]);
    }
  };
  const FN_GENERIC_RE = /\bfunction\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*<([^<>]+)>/g;
  while ((m = FN_GENERIC_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) addGenericParams(m[1]);
  }
  const CLASS_IFACE_GENERIC_RE = /\b(?:class|interface)\s+[A-Za-z_$][\w$]*\s*<([^<>]+)>/g;
  while ((m = CLASS_IFACE_GENERIC_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) addGenericParams(m[1]);
  }
  const TYPE_GENERIC_RE = /\btype\s+[A-Za-z_$][\w$]*\s*<([^<>]+)>\s*=/g;
  while ((m = TYPE_GENERIC_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) addGenericParams(m[1]);
  }
  // Arrow-generic context: `<T,>(` or `<T extends X>(` — trailing `(` is
  // required so ordinary JSX `<Foo>` never matches. Also covers the common
  // `const useThing = <T,>(…) => …` and method-generic shapes.
  const ARROW_GENERIC_RE =
    /<\s*([A-Z][\w$]*(?:\s+extends\s+[^,<>]+)?(?:\s*=\s*[^,<>]+)?(?:\s*,\s*(?:[A-Z][\w$]*)(?:\s+extends\s+[^,<>]+)?(?:\s*=\s*[^,<>]+)?)*\s*,?\s*)>\s*\(/g;
  while ((m = ARROW_GENERIC_RE.exec(scrubbedSource)) !== null) {
    if (m[1]) addGenericParams(m[1]);
  }

  return declared;
}

/**
 * Deterministic check for the "motion-reduce trap": when a `<Canvas>` (or a
 * fixed full-screen overlay wrapping one) hides itself entirely under
 * `prefers-reduced-motion` instead of swapping to a static fallback. We
 * accept the pattern when the same element also carries a `motion-safe:`
 * counterpart class — that signals the author opted into the dual-state
 * pattern rather than an accidental hide-everything blunder.
 */
export function checkMotionReduceTrap(
  files: Array<Pick<CodeFile, "path" | "content">>,
): VerifierFindings["blocking"] {
  const findings: VerifierFindings["blocking"] = [];
  for (const f of files) {
    if (!f.path || !f.content) continue;
    if (!/\.(t|j)sx$/i.test(f.path)) continue;
    if (!f.content.includes(MOTION_REDUCE_HIDDEN)) continue;

    for (const match of f.content.match(CANVAS_WITH_CLASSNAME_RE) ?? []) {
      if (match.includes(MOTION_REDUCE_HIDDEN) && !match.includes("motion-safe:")) {
        findings.push({
          id: "motion-reduce-canvas-trap",
          detail: `${f.path}: motion-reduce trap — \`<Canvas>\` uses \`${MOTION_REDUCE_HIDDEN}\` without a \`motion-safe:\`-prefixed fallback, so the entire 3D layer becomes \`display:none\` when the user prefers reduced motion.`,
        });
      }
    }

    for (const match of f.content.match(ELEMENT_WITH_CLASSNAME_RE) ?? []) {
      if (
        match.includes("fixed inset-0") &&
        match.includes("pointer-events-none") &&
        match.includes(MOTION_REDUCE_HIDDEN) &&
        !match.includes("motion-safe:")
      ) {
        findings.push({
          id: "motion-reduce-overlay-trap",
          detail: `${f.path}: motion-reduce trap — fixed full-screen overlay uses \`${MOTION_REDUCE_HIDDEN}\` without a \`motion-safe:\`-prefixed fallback, hiding the entire animated background under reduced-motion.`,
        });
      }
    }
  }
  return findings;
}

/**
 * Deterministic check for the silent `useReducedMotion` stub. The autofix
 * pipeline historically fell back on `(..._args: unknown[]) => ({})` when
 * the cross-file checker couldn't find a hook implementation. Because `{}`
 * is truthy in JS, every consumer of the hook (`reduceMotion ? ... : ...`)
 * short-circuits to the reduced-motion branch and animations silently
 * disable, which Jake hit when the fiber-modem decoration appeared frozen.
 *
 * Block any in-project `useReducedMotion` whose body is the literal
 * `return {}` or `return null` shape. Real implementations either:
 *   - return a boolean derived from `matchMedia(...)` (canonical baseline)
 *   - re-export `useReducedMotion` from `framer-motion`
 *
 * Stays narrow: only matches function bodies that consist of exactly the
 * stub shape so legitimate hooks with conditional branches are not flagged.
 */
export function checkUseReducedMotionStub(
  files: Array<Pick<CodeFile, "path" | "content">>,
): VerifierFindings["blocking"] {
  const findings: VerifierFindings["blocking"] = [];
  // `export function useReducedMotion(...) { return {}; }` — match either an
  // empty-object or null return body, optionally with the `_args: unknown[]`
  // rest signature the cross-file stub used to emit.
  const STUB_SHAPE_RE =
    /export\s+function\s+useReducedMotion\s*\([^)]*\)\s*(?::\s*[^{]+)?\s*\{\s*return\s+(?:\{\s*\}|null)\s*;?\s*\}/;
  for (const f of files) {
    if (!f.path || !f.content) continue;
    if (!/\.(t|j)sx?$/i.test(f.path)) continue;
    if (!/\buseReducedMotion\b/.test(f.content)) continue;
    if (!STUB_SHAPE_RE.test(f.content)) continue;
    findings.push({
      id: "use-reduced-motion-stub",
      detail: `${f.path}: \`useReducedMotion\` returns an empty object/null. JS treats \`{}\` as truthy so every motion component reading this hook silently freezes. Replace with the canonical \`hooks/use-reduced-motion.ts\` baseline (matchMedia subscription returning a boolean).`,
    });
  }
  return findings;
}

/**
 * R3F `<Canvas>` is a browser-only runtime boundary. In Next App Router, any
 * file that imports/renders it must be a client component; typecheck can pass
 * while runtime preview fails with server-component/client-hook errors.
 */
export function checkR3FClientBoundary(
  files: Array<Pick<CodeFile, "path" | "content">>,
): VerifierFindings["blocking"] {
  const findings: VerifierFindings["blocking"] = [];
  for (const f of files) {
    if (!f.path || !f.content) continue;
    if (!/\.(t|j)sx$/i.test(f.path)) continue;
    const hasR3FCanvas = R3F_IMPORT_RE.test(f.content) || JSX_CANVAS_RE.test(f.content);
    if (!hasR3FCanvas || USE_CLIENT_RE.test(f.content)) continue;
    findings.push({
      id: "r3f-client-boundary",
      detail: `${f.path}: React Three Fiber \`<Canvas>\` appears in a file without \`"use client"\`; this can pass typecheck but fail at runtime in Next App Router.`,
    });
  }
  return findings;
}

/**
 * Design-stage clause of the verifier contract.
 *
 * In F2 the generator is told, as a hard contract, to build demo submit flows:
 * a form marked `data-demo-only` whose submit only shows a confirmation
 * (`renderF2ContractBlock`). The verifier was not told, so it reported exactly
 * that as a dead CTA — on every design-stage turn of prod chat 92c84c88, under
 * shifting ids (`navigation-placeholder-actions`, `meeting-request-demo-only`).
 * Each report spent a fixer call on something the contract forbids fixing and
 * kept the version marked as having unresolved findings.
 *
 * The exemption is deliberately narrow: only a flow that is LABELLED as a demo.
 * Everything a visitor would experience as broken stays reportable.
 */
const VERIFIER_DESIGN_STAGE_CLAUSE = `
Stage: DESIGN PREVIEW. Forms, sign-in and payment flows are demos by contract in this stage; real delivery is built in a later integration stage. The exemptions below take precedence over the blocking rules that follow. Do NOT report (neither blocking nor quality):
- Missing external delivery for a form marked \`data-demo-only\` on itself or an enclosing wrapper, when its submit really displays local confirmation. If the handler calls a toast, verify that its Toaster is mounted on that route. A marker or a toast call alone does not exempt a broken submit.
- A submit, sign-in or pay control whose visible label or confirmation text says it is a demo or preview, and whose handler only shows a confirmation instead of sending anything.
- A button or link whose only action is to open such a demo flow.
Still report in this stage: links whose target does not exist, buttons or links with no handler or destination at all, controls rendered without a label, missing required props, undefined imports.
`;

/**
 * System prompt for the read-only review. `fidelity3` is the integration
 * stage, where a submit that delivers nothing IS a defect; every other value
 * (including a missing build spec) is the design stage, matching
 * `renderF2ContractBlock` and `suppressTier3StrippedImportFindings`.
 */
export function buildVerifierSystemPrompt(stage?: string | null): string {
  const designStageClause = stage === "integrations" ? "" : VERIFIER_DESIGN_STAGE_CLAUSE;
  return `You are a read-only QA reviewer for a generated Next.js site (CodeProject).
Return structured findings only. Do not output code fixes.
- blocking: issues that likely break build, types, imports, or critical runtime (wrong paths, missing exports, obvious TS errors). Put file paths inside detail when relevant.
- quality: important but non-blocking (a11y gaps, fragile interaction patterns).

NOT blocking (do not flag these as blocking even if they look like placeholder navigation):
- Hash anchor links (href="#some-id") when there is a matching id="some-id" element in the same page route. These are valid in-page navigation, especially on game/interactive routes.
- "Skip to content"-style accessibility anchors.
- A package listed in package.json \`dependencies\` OR \`devDependencies\` is present. Do not report missing \`next\`, \`react\`, \`react-dom\`, or \`tailwindcss\` when they appear in either object. \`tailwindcss\` lives in \`devDependencies\` in this project's baseline.
${designStageClause}
The following production-quality issues MUST be reported as blocking (not quality), because they break the user-facing contract of a marketing/SaaS site even when the build succeeds:
- CTA / primary buttons or links that have no real destination (no \`href\`, \`href="#"\`, empty \`href\`, or no \`onClick\`). Use the id "navigation-placeholder-actions" and list the file + element labels in detail.
- Footer links pointing to \`href="#"\` or empty href. Use the id "footer-dead-links" and list the file in detail.
- A form that confirms submission but has no real delivery when real delivery is required. Use the id "${FORM_DELIVERY_FINDING_ID}" and one finding per form with detail exactly "path:line:column${FORM_DELIVERY_FINDING_SUFFIX}" (1-based position of the opening tag). A broken handler, missing confirmation, or dead submit control is a separate finding and must not use that id.
Detail format discipline:
- detail: max 2 sentences. Cite file path and element label or selector only. No advice/suggestions preamble. No reasoning prose. Bad: "I would suggest reviewing the navigation because the CTA seems weak". Good: "components/hero.tsx Button label='Boka demo'".
Use those exact ids so downstream tooling can recognise them.`;
}

export async function runVerifierPass(
  codeProjectContent: string,
  opts: {
    resolvedTier: CanonicalModelId;
    abortSignal?: AbortSignal;
    /** Lifecycle stage of the build; see {@link buildVerifierSystemPrompt}. */
    stage?: string | null;
    protectedContacts?: readonly string[];
    /**
     * The customer's own texts, whose e-mail addresses and phone numbers count
     * as confirmed. Never generated output. Omitted: the advisory
     * `unconfirmed-contact-fact` scan does not run (H09).
     */
    confirmedContactSources?: readonly string[];
  },
): Promise<VerifierPassResult> {
  const verifierStartedAt = Date.now();
  const recordOnExit = (
    findings: VerifierFindings,
    llmAvailability: VerifierLlmAvailability,
  ): VerifierPassResult => {
    try {
      recordPhaseDuration("verifier", Date.now() - verifierStartedAt);
      // Per-finding counter so the audit §3.1 question ("how often do
      // FORCE_BLOCKING_IDS actually fire?") becomes a queryable metric.
      // Only counts blocking findings — quality is advisory anyway.
      for (const f of findings.blocking) incVerifierBlocking(f.id);
    } catch {
      // Telemetry must never break verification.
    }
    return { ...findings, llmAvailability };
  };

  if (!isVerifierPassEnabled()) {
    return recordOnExit(EMPTY_VERIFIER_FINDINGS, "skipped");
  }

  const { files } = parseCodeProject(codeProjectContent);
  const motionTraps = checkMotionReduceTrap(files);
  const useReducedMotionStub = checkUseReducedMotionStub(files);
  const r3fClientBoundary = checkR3FClientBoundary(files);
  const undefinedJsx = checkUndefinedJsxSymbols(files);
  const navigationPlaceholders = checkNavigationPlaceholderActions(files);
  const deterministic: VerifierFindings = {
    blocking: [
      ...motionTraps,
      ...useReducedMotionStub,
      ...r3fClientBoundary,
      ...undefinedJsx,
      ...navigationPlaceholders,
    ],
    quality: opts.confirmedContactSources
      ? checkUnconfirmedContactFacts(files, opts.confirmedContactSources)
      : [],
  };

  const hasKey = Boolean(
    process.env.OPENAI_API_KEY?.trim() || process.env.ANTHROPIC_API_KEY?.trim(),
  );
  if (!hasKey) {
    return recordOnExit(deterministic, "skipped");
  }

  const cfg = resolvePostGenerationVerifierConfig();
  const modelId = resolveOwnEngineModelId(resolvePhaseModel(opts.resolvedTier, "verifier").modelId);
  const thinkingConfig = resolvePhaseThinking(opts.resolvedTier, "verifier");

  const snippet = buildVerifierPromptSnippetFromFiles(files, cfg.snippetCharsPerFile);
  if (!snippet.trim()) {
    return recordOnExit(deterministic, "skipped");
  }

  const system = buildVerifierSystemPrompt(opts.stage);
  const demoFormLocations = opts.stage === "integrations" ? [] : findVerifiedDemoFormLocations(files);
  const expectedDemoDetails = new Set(
    demoFormLocations.map((location) => `${location}${FORM_DELIVERY_FINDING_SUFFIX}`),
  );

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), cfg.timeoutMs);
  // Forward an external abortSignal (e.g. verifier-phase rerun timeout) into
  // the same controller so the caller can actually cancel the verifier call,
  // not just the wrapper.
  const externalAbort = opts.abortSignal;
  const onExternalAbort = () => controller.abort();
  if (externalAbort) {
    if (externalAbort.aborted) {
      controller.abort();
    } else {
      externalAbort.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const providerOptions = resolveVerifierProviderOptions({
    modelId,
    thinking: thinkingConfig.thinking,
    reasoningEffort: thinkingConfig.reasoningEffort,
    reasoningMode: thinkingConfig.reasoningMode,
  });

  const llmCallStartedAt = Date.now();
  // Ett API-anrop = EN rad: efterbehandlingen nedan kan kasta efter att den
  // lyckade raden skrivits, och catch-vägen skulle då logga samma anrop igen.
  let usageRecorded = false;
  try {
    const result = await generateObject({
      model: getOpenAIModel(modelId),
      schema: VerifierFindingsSchema,
      system,
      prompt: [
        "Review this generated project (snippets may be truncated):",
        ...(opts.protectedContacts?.length ? [
          "These exact email addresses and telephone numbers were requested by the customer. Keep the requested public contact details. Do not flag or ask to replace a listed value solely because its domain or number looks fictional, reserved, or like an example.",
          JSON.stringify(opts.protectedContacts),
          "Still report a missing contact, dead link, or link whose destination differs from the intended displayed value. For tel: targets compare the dialed number, allowing formatting differences such as spaces, hyphens, and parentheses. The protection only applies to the listed values; report accidental placeholders and other unrelated incorrect customer facts as usual.",
        ] : []),
        ...(demoFormLocations.length > 0
          ? [`Verified local demo confirmation at ${demoFormLocations.join(", ")}.`]
          : []),
        snippet,
      ].join("\n\n"),
      maxOutputTokens: cfg.maxOutputTokens,
      abortSignal: controller.signal,
      // Bound retries — verifier is read-only and skipped on failure, so wasting
      // 8+ seconds re-attempting non-transient errors (e.g. insufficient_quota,
      // rate_limit_exceeded, context_length_exceeded — see SAJ-5/B2) is pure
      // latency cost. AI SDK default is 2; cap at 1 and rely on the catch
      // block to short-circuit on the next call.
      maxRetries: 1,
      ...(providerOptions ? { providerOptions } : {}),
    });
    recordLlmUsage({
      phase: "verifier",
      model: modelId,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      durationMs: Date.now() - llmCallStartedAt,
    });
    usageRecorded = true;
    const promoted = suppressValidInPageAnchorNavigationFindings(
      applyVerifierSeverityMapping(result.object),
      files,
    );
    const shouldKeep = (finding: { id: string; detail: string }) =>
      finding.id !== FORM_DELIVERY_FINDING_ID || !expectedDemoDetails.has(finding.detail);
    return recordOnExit(
      {
        blocking: [...deterministic.blocking, ...promoted.blocking.filter(shouldKeep)],
        quality: [...deterministic.quality, ...promoted.quality.filter(shouldKeep)],
      },
      "completed",
    );
  } catch (err) {
    // Ett misslyckat verifier-anrop har ändå kostat tokens. AI SDK:s
    // NoObjectGeneratedError bär `usage` när modellen svarade men svaret inte
    // gick att tolka mot schemat; andra fel saknar siffror och sparas som ett
    // misslyckat anrop så luckan går att förklara.
    const errorObject =
      err && typeof err === "object" ? (err as { usage?: unknown; name?: unknown }) : null;
    if (!usageRecorded) {
      recordLlmUsage({
        phase: "verifier",
        model: modelId,
        usage: errorObject?.usage,
        durationMs: Date.now() - llmCallStartedAt,
        ok: false,
        errorCode: typeof errorObject?.name === "string" ? errorObject.name : "verifier_failed",
      });
    }
    if (isNonRetryableProviderError(err)) {
      console.warn(
        "[verifier-pass] Non-retryable provider error, skipping:",
        summariseProviderError(err),
      );
    } else {
      console.warn("[verifier-pass] Non-fatal error, skipping:", err);
    }
    // Fail-closed receipt: deterministic scanners may still be empty, but that
    // is not “LLM finished and found zero blockers”.
    return recordOnExit(deterministic, "unavailable");
  } finally {
    clearTimeout(timeoutId);
    if (externalAbort) {
      externalAbort.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Classify provider errors that are NOT worth retrying — quota, auth,
 * context-length etc. The verifier already retries once on transient errors;
 * this helper just gives a clearer log line and signals to future callers
 * (via NON_RETRYABLE_PROVIDER_CODES) which conditions should be treated as
 * permanent within a single generation.
 */
const NON_RETRYABLE_PROVIDER_CODES = new Set([
  "insufficient_quota",
  "rate_limit_exceeded",
  "context_length_exceeded",
  "invalid_api_key",
  "permission_denied",
]);

function isNonRetryableProviderError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    status?: number;
    statusCode?: number;
    code?: string;
    data?: { error?: { code?: string } };
  };
  const status =
    typeof e.status === "number"
      ? e.status
      : typeof e.statusCode === "number"
        ? e.statusCode
        : undefined;
  const code = typeof e.code === "string" ? e.code : e.data?.error?.code;
  if (status && [401, 402, 403].includes(status)) return true;
  if (status === 429 && code && NON_RETRYABLE_PROVIDER_CODES.has(code)) return true;
  if (code && NON_RETRYABLE_PROVIDER_CODES.has(code)) return true;
  return false;
}

function summariseProviderError(err: unknown): string {
  if (!err || typeof err !== "object") return String(err);
  const e = err as { status?: number; code?: string; message?: string };
  const parts = [e.code, e.status ? `status=${e.status}` : null, e.message].filter(Boolean);
  return parts.join(" | ");
}
