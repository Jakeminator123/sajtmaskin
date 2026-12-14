import { appendStreamWarning, splitTrailingStreamWarning } from "@/lib/builder/stream-warning";
import { extractAppRoutePathsFromFilePaths, normalizeRoutePath } from "../route-plan/path-utils";
import { formatSuggestedPagesForCustomer } from "../route-plan/page-suggestions";
import { swedishRouteName } from "../route-plan/swedish-route-names";
import type { PlannedRoute, SuggestedPage } from "../route-plan/route-plan-types";

/**
 * Deterministic end-of-turn summary for the builder chat.
 *
 * The codegen model answers in CodeProject format ("write code, not prose"),
 * so the assistant turn in the chat used to be nothing but a collapsed
 * "Genererat 53 filer" card. The site owner never got a plain-language
 * account of what was built or changed, and could not tell how a vague
 * request was interpreted (prod chat 28af0778: "snyggare bara" → 2 files
 * rewritten, no explanation).
 *
 * This module builds that account from facts the finalize pipeline already
 * knows — no extra LLM call, no cost, always present. It is appended to the
 * persisted assistant message and streamed as the last `content` chunk, so
 * `GenerationSummary` renders it as the prose bubble above the file card.
 * When repair rebuilds the files and drops the model's explanation, an
 * adequate raw explanation is recovered onto the message only — never back
 * into the file serialization.
 *
 * Copy rules (UX-granskningen 2026-11-11): Swedish, first person ("jag"),
 * a few short sentences that say what changed in the owner's words
 * (startsidan, sidan /meny, sajtens stil), never the user's whole request
 * quoted back. The receipt only knows that the version is SAVED: it never
 * says the change is visible — the preview may show it minutes later.
 * Honest about what was NOT applied (shrink guard, structural guard), about
 * a blocked preview, about what the automatic check found and could not fix,
 * and, on the first build, about invented business facts.
 * File names, automatic repairs and the unfixed findings go in a trailing
 * paragraph that starts with `TURN_SUMMARY_TECHNICAL_PREFIX`; the chat folds
 * it into the details drawer. Stored as plain text, so old messages render
 * as before.
 */

/**
 * Prefix of the trailing technical paragraph. The chat (`GenerationSurface`)
 * moves a paragraph that starts with it into "Visa detaljer".
 */
export const TURN_SUMMARY_TECHNICAL_PREFIX = "Tekniska detaljer:";

/**
 * First build only: the generator fills gaps in the brief with plausible
 * examples. Until the owner decides how to handle that, the receipt says so.
 */
const EXAMPLE_FACTS_NOTE =
  "Kontrollera uppgifter som öppettider, priser, kontaktuppgifter och omdömen: det du inte själv har angett är exempel som du behöver byta ut.";

/**
 * The card for the safe default (plan 2026-12-08 §5.6, D2): the turn could
 * not read what the customer asked for, so no function was added from the
 * text; only blocks the customer clicked count. The chat puts a «Välj block»
 * button under a receipt that carries one of these (`GenerationSurface`), so
 * the exact wording is shared.
 *
 * - `init` never says nothing was added, so it holds next to clicked Byggval.
 * - `followUp` says no new function was added: only when no block's files
 *   came into the site this turn.
 * - `followUpWithBlocks` when the receipt names an added block (a click).
 */
export const CAPABILITIES_NOT_ADDED_NOTE = {
  init: "Det här är grunden: lägg till funktioner under Byggblock, eller skriv vad du saknar.",
  followUp:
    "Jag kunde inte läsa ut allt du bad om, så nya funktioner lades inte till. Lägg till dem under Byggblock, eller skriv vad du saknar.",
  followUpWithBlocks:
    "Jag kunde inte läsa ut resten av det du bad om, så inga andra nya funktioner än de block du valde lades till. Lägg till fler under Byggblock, eller skriv vad du saknar.",
} as const;

export function hasCapabilitiesNotAddedNote(text: string): boolean {
  return Object.values(CAPABILITIES_NOT_ADDED_NOTE).some((note) => text.includes(note));
}

export type TurnSummaryFile = {
  path: string;
  content: string;
};

export type TurnSummaryInput = {
  generationMode: "init" | "followUp";
  /** 0 = user-triggered generation, 1+ = automatic repair pass. */
  repairPassIndex?: number;
  /**
   * The user's request for this turn. Not quoted back since 2026-11-11: the
   * chat already shows it right above, and a quote read as a promise that
   * everything in it was done.
   */
  userPrompt?: string | null;
  /** Full merged project after this turn. */
  files: ReadonlyArray<TurnSummaryFile>;
  /** Full project before this turn (follow-up only). */
  previousFiles?: ReadonlyArray<TurnSummaryFile> | null;
  /** Optional display names for saved page paths (init). */
  plannedRoutes?: ReadonlyArray<Pick<PlannedRoute, "path" | "name">> | null;
  /** First build: planned pages left for later (`RoutePlan.suggestedPages`). */
  suggestedPages?: ReadonlyArray<SuggestedPage> | null;
  /** Human labels of building blocks (dossiers) selected for this turn. */
  dossierLabels?: ReadonlyArray<string> | null;
  /** Deterministic autofix count (mechanical repairs such as missing imports). */
  autofixFixCount?: number;
  /** Files whose new content was rejected because it shrank too much. */
  rejectedShrinks?: ReadonlyArray<{ file: string }> | null;
  /** Files reverted by the element-preservation guard, with what each dropped. */
  rejectedStructural?: ReadonlyArray<RejectedStructuralFile> | null;
  unfulfilledStructuralEdits?: number;
  focusedIllustration?: ReturnType<typeof import("../context/focused-illustration").assessFocusedIllustration>;
  replacedContactFormRoute?: string;
  /** The turn's capabilities fell to the safe default (D2): say so once, never on a repair pass. */
  capabilitiesNotAdded?: boolean;
  /** Preview was blocked before boot (preflight). */
  previewBlocked?: boolean;
  /**
   * What the automatic check still reports after its fix loop. Without it
   * the receipt said "Klart" 13 versions in a row while header and footer
   * links stayed dead, and the owner asked for the same fix four times
   * (prod chat 92c84c88, 2026-11-26..30).
   *
   * The caller passes real findings only. Nothing is filtered here: finding
   * ids are free text chosen by the review model, so an id list cannot tell
   * noise from defects. Noise is kept out at the source instead — the review
   * is told what a design preview is allowed to leave unwired
   * (`buildVerifierSystemPrompt`).
   */
  unresolvedFindings?: ReadonlyArray<{ id: string; detail: string }> | null;
  /**
   * L4 PR G: a follow-up rewrote the site's effect list (`lib/site-effects.ts`)
   * and finalize put the base's back (`resolvePinnedFiles`). Without this the
   * customer who asked for a new or changed effect was told nothing.
   */
  siteEffectsKept?: boolean;
};

/** L4 PR G: what a follow-up says when its change to the effect list was put back. */
export const SITE_EFFECTS_KEPT_NOTE =
  "Effektlistan ändrades inte. Den följer den bekräftade skissen och ändras inte i en vanlig ändring.";

/** Lenient `files_json` reader: bad JSON or a non-array yields no files (→ no summary). */
export function parseTurnSummaryFiles(filesJson: string): TurnSummaryFile[] {
  try {
    const parsed: unknown = JSON.parse(filesJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const { path, content } = entry as { path?: unknown; content?: unknown };
      if (typeof path !== "string" || !path.trim()) return [];
      return [{ path, content: typeof content === "string" ? content : "" }];
    });
  } catch {
    return [];
  }
}

export type TurnSummaryChanges = {
  created: string[];
  modified: string[];
  unchangedCount: number;
};

/** Named files before falling back to "och N till". */
const NAMED_FILES_MAX = 4;
/** Named pages before falling back to "N sidor". */
const NAMED_PAGES_MAX = 3;
/**
 * Prose outside code fences shorter than this is treated as "no summary":
 * a stray word or a leftover heading is not an explanation.
 */
const MODEL_PROSE_MIN_CHARS = 40;

const HUMAN_LETTER_RE = /\p{L}/u;

/**
 * Same residual as the chat bubble: drop closed fences and thinking, then cut
 * at the earliest open fence or bare `lang file="…"` tail. Keep paragraphs.
 */
function stripGeneratedCodeResidue(body: string): string {
  let residual = body
    .replace(/```[^\n]*\n[\s\S]*?^```[ \t]*\r?$/gm, "")
    .replace(/<Thinking>[\s\S]*?<\/Thinking>/gi, "");
  const unclosedThinking = /<Thinking>/i.exec(residual);
  if (unclosedThinking) residual = residual.slice(0, unclosedThinking.index);

  const fenceMatch = /```[^\n]*(?:\n|$)/.exec(residual);
  const streamMatch = /(?:^|\n)[a-z0-9]+ file="[^"]+"[^\n]*(?:\n|$)/.exec(residual);
  const candidates: number[] = [];
  if (fenceMatch) candidates.push(fenceMatch.index);
  if (streamMatch) {
    candidates.push(streamMatch.index + (streamMatch[0].startsWith("\n") ? 1 : 0));
  }
  if (candidates.length > 0) residual = residual.slice(0, Math.min(...candidates));
  return residual.replace(/\n{3,}/g, "\n\n").trim();
}

function proseIsAdequate(prose: string): boolean {
  const collapsed = prose.replace(/\s+/g, " ").trim();
  return collapsed.length >= MODEL_PROSE_MIN_CHARS && HUMAN_LETTER_RE.test(collapsed);
}

/**
 * Explanation outside the files. `null` when nothing adequate remains, so a
 * code tail cannot suppress or replace the deterministic summary.
 */
export function extractUsefulModelProse(content: string): string | null {
  const { body } = splitTrailingStreamWarning(String(content ?? ""));
  const prose = stripGeneratedCodeResidue(body);
  return proseIsAdequate(prose) ? prose : null;
}

/**
 * `true` when the model already wrote a readable explanation outside the
 * code blocks. Then the deterministic summary stays out of the way.
 */
export function hasModelProseSummary(content: string): boolean {
  return extractUsefulModelProse(content) !== null;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function basename(path: string): string {
  const normalized = normalizePath(path);
  return normalized.split("/").pop() || normalized;
}

/** Files nobody would call "a change" in a chat summary. */
const HOUSEKEEPING_FILE_RE =
  /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock[b]?|next-env\.d\.ts|tsconfig\.json|next\.config\.[cm]?[jt]s|postcss\.config\.[cm]?js|eslint\.config\.[cm]?js|\.gitignore|env\.example|robots\.ts|sitemap\.ts)$/i;

export function summarizeVersionChanges(
  files: ReadonlyArray<TurnSummaryFile>,
  previousFiles: ReadonlyArray<TurnSummaryFile> | null | undefined,
): TurnSummaryChanges {
  const previous = new Map<string, string>();
  for (const file of previousFiles ?? []) {
    previous.set(normalizePath(file.path), file.content);
  }
  const created: string[] = [];
  const modified: string[] = [];
  let unchangedCount = 0;
  for (const file of files) {
    const path = normalizePath(file.path);
    if (!previous.has(path)) {
      created.push(path);
      continue;
    }
    if (previous.get(path) !== file.content) modified.push(path);
    else unchangedCount += 1;
  }
  return { created, modified, unchangedCount };
}

export type RejectedStructuralFile = {
  file: string;
  /** Empty when the file was reverted only because it imports, or is imported by, one that dropped something. */
  droppedElements?: ReadonlyArray<{ kind: string }>;
};

/**
 * The element-preservation guard's kinds (`structural-markup.ts`) in the
 * owner's words. An unknown kind still gets a plain phrase.
 */
const DROPPED_ELEMENT_WORDS: Readonly<Record<string, string>> = {
  form: "ett formulär",
  "svg-block": "en illustration",
  video: "en video",
  "video-component": "en video",
  audio: "ett ljudklipp",
  iframe: "en inbäddad del",
  object: "en inbäddad del",
  embed: "en inbäddad del",
  map: "en inbäddad del",
  canvas: "en animerad grafik",
  "r3f-canvas": "en 3D-scen",
  "rapier-physics": "en 3D-scen",
};

function guardReasonSentence(
  rejectedStructural: ReadonlyArray<RejectedStructuralFile>,
  hasShrinks: boolean,
): string {
  const removed = uniqueLabels(rejectedStructural.flatMap(({ droppedElements }) =>
    (droppedElements ?? []).map(({ kind }) => DROPPED_ELEMENT_WORDS[kind] ?? "en del av sidan")));
  const parts: string[] = [];
  if (removed.length > 0) parts.push(`tog bort ${joinSwedish(removed)}`);
  if (hasShrinks) parts.push("tog bort mycket av det befintliga innehållet");
  return parts.length > 0
    ? `Ändringsskyddet stoppade den eftersom den ${joinSwedish(parts)}, och jag kunde inte bekräfta att du bad om det.`
    : "Ändringsskyddet stoppade den för att skydda befintligt innehåll.";
}

/**
 * A follow-up whose every change the merge guards reverted: a guard fired and
 * the saved project is the previous one, file for file. The version is a copy
 * of its base, so nobody may call it done (night builds 1 and 27,
 * 2026-12-09). Returns the owner-facing reason, or `null` when anything was
 * saved, no guard fired, or there is no previous project to compare with.
 * Shared by the receipt and the `done` event so the two cannot disagree.
 *
 * The pin of the base's effect list (`siteEffectsKept`, L4 PR G) counts as a
 * guard: a follow-up whose only change was to `lib/site-effects.ts`, which
 * finalize put back, is a copy of its base too.
 */
export function describeRevertedChange(input: {
  files: ReadonlyArray<TurnSummaryFile>;
  previousFiles?: ReadonlyArray<TurnSummaryFile> | null;
  rejectedShrinks?: ReadonlyArray<{ file: string }> | null;
  rejectedStructural?: ReadonlyArray<RejectedStructuralFile> | null;
  siteEffectsKept?: boolean;
}): { reason: string } | null {
  const shrinks = input.rejectedShrinks ?? [];
  const structural = input.rejectedStructural ?? [];
  const guarded = shrinks.length > 0 || structural.length > 0;
  if (!guarded && !input.siteEffectsKept) return null;
  const previousFiles = input.previousFiles ?? [];
  if (previousFiles.length === 0 || input.files.length === 0) return null;
  const changes = summarizeVersionChanges(input.files, previousFiles);
  if (changes.created.length + changes.modified.length > 0) return null;
  // A dropped file is a change too, even though the receipt does not list it.
  const saved = new Set(input.files.map(({ path }) => normalizePath(path)));
  if (previousFiles.some(({ path }) => !saved.has(normalizePath(path)))) return null;
  const reasons = [
    ...(guarded ? [guardReasonSentence(structural, shrinks.length > 0)] : []),
    ...(input.siteEffectsKept ? [SITE_EFFECTS_KEPT_NOTE] : []),
  ];
  return { reason: reasons.join(" ") };
}

function listFiles(paths: ReadonlyArray<string>): string {
  const visible = paths.filter((path) => !HOUSEKEEPING_FILE_RE.test(path));
  const names = Array.from(new Set(visible.map(basename)));
  if (names.length === 0) return "";
  if (names.length <= NAMED_FILES_MAX) return joinSwedish(names);
  const head = names.slice(0, NAMED_FILES_MAX - 1).join(", ");
  return `${head} och ${names.length - (NAMED_FILES_MAX - 1)} till`;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

const PAGE_FILE_RE = /^app\/(?:(.+)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/;
const STYLE_FILE_RE = /(?:\.(?:css|scss|sass)|^tailwind\.config\.[cm]?[jt]s)$/;
const ROOT_LAYOUT_RE = /^app\/layout\.(?:tsx|jsx|ts|js)$/;

/**
 * The parts of the site a set of files touches, in the owner's words: pages
 * by route, the shared style, the root layout, and a count for the rest.
 * Derived from paths only — it never claims WHAT changed inside a file.
 */
function describeSiteAreas(paths: ReadonlyArray<string>, kind: "modified" | "created"): string[] {
  const pages: string[] = [];
  let style = false;
  let layout = false;
  const others = new Set<string>();
  for (const raw of paths) {
    const path = normalizePath(raw).replace(/^src\//, "");
    if (HOUSEKEEPING_FILE_RE.test(path)) continue;
    const page = PAGE_FILE_RE.exec(path);
    if (page) {
      const route = (page[1] ?? "")
        .split("/")
        .filter((segment) => segment && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"))
        .join("/");
      const label = route ? `sidan /${route}` : "startsidan";
      if (!pages.includes(label)) pages.push(label);
    } else if (STYLE_FILE_RE.test(path)) {
      style = true;
    } else if (ROOT_LAYOUT_RE.test(path)) {
      layout = true;
    } else {
      others.add(path);
    }
  }
  const areas: string[] =
    pages.length > NAMED_PAGES_MAX ? [countLabel(pages.length, "sida", "sidor")] : [...pages];
  if (style) areas.push("sajtens gemensamma stil");
  if (layout) areas.push("den gemensamma layouten");
  if (others.size > 0) {
    const n = others.size;
    if (kind === "created") areas.push(n === 1 ? "en ny del" : `${n} nya delar`);
    else if (areas.length === 0) areas.push(n === 1 ? "en del av sajten" : `${n} delar av sajten`);
    else areas.push(n === 1 ? "en annan del av sajten" : `${n} andra delar av sajten`);
  }
  return areas;
}

function smallFixesSentence(count: number): string {
  return `Jag rättade ${count === 1 ? "ett småfel" : `${count} småfel`} i koden automatiskt (sådant som saknade importer).`;
}

/** Findings spelled out in the technical paragraph before "Och N till". */
const NAMED_FINDINGS_MAX = 3;
/** A finding is free text from the check and can run to a paragraph. */
const FINDING_DETAIL_MAX_CHARS = 160;

/**
 * One line per finding. Whitespace is collapsed because a detail can span
 * several lines (bullet lists), and a blank line inside the technical
 * paragraph would push the rest of it out of the details drawer.
 */
function unresolvedFindingTexts(
  findings: ReadonlyArray<{ id: string; detail: string }> | null | undefined,
): string[] {
  return (findings ?? []).flatMap((finding) => {
    const text = String(finding?.detail ?? "").replace(/\s+/g, " ").trim();
    const fallback = String(finding?.id ?? "").trim();
    return text || fallback ? [text || fallback] : [];
  });
}

function unresolvedFindingsSentence(count: number): string {
  return `Min automatiska kontroll hittade ${count === 1 ? "en sak" : `${count} saker`} som jag inte lyckades rätta — säg till om du vill att jag försöker igen.`;
}

function clipFindingText(text: string): string {
  if (text.length > FINDING_DETAIL_MAX_CHARS) {
    return `${text.slice(0, FINDING_DETAIL_MAX_CHARS).trimEnd()}…`;
  }
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

function unresolvedFindingsDetail(texts: ReadonlyArray<string>): string {
  const named = texts.slice(0, NAMED_FINDINGS_MAX).map(clipFindingText);
  const rest = texts.length - named.length;
  const list =
    named.length === 1 ? named[0] : named.map((text, i) => `(${i + 1}) ${text}`).join(" ");
  return `Kvar att rätta: ${list}${rest > 0 ? ` Och ${rest} till.` : ""}`;
}

function uniqueLabels(labels: ReadonlyArray<string> | null | undefined): string[] {
  return Array.from(
    new Set((labels ?? []).map((label) => String(label ?? "").trim()).filter(Boolean)),
  );
}

function joinSwedish(items: ReadonlyArray<string>): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} och ${items[items.length - 1]}`;
}

function formatSummary(sentences: string[], technical: string[]): string {
  const body = sentences.join(" ");
  return technical.length > 0
    ? `${body}\n\n${TURN_SUMMARY_TECHNICAL_PREFIX} ${technical.join(" ")}`
    : body;
}

/**
 * Build the fallback and the outcome-only suffix used when the model already
 * explained the change. Both carry the same merge and verifier results.
 */
export function buildTurnSummaryReceipt(input: TurnSummaryInput): {
  fallbackSummary: string | null;
  outcomeSummary: string | null;
} {
  const {
    generationMode,
    repairPassIndex = 0,
    files,
    previousFiles,
    plannedRoutes,
    suggestedPages,
    dossierLabels,
    autofixFixCount = 0,
    rejectedShrinks,
    rejectedStructural,
    unfulfilledStructuralEdits = 0,
    focusedIllustration,
    replacedContactFormRoute,
    capabilitiesNotAdded = false,
    previewBlocked = false,
    unresolvedFindings,
    siteEffectsKept = false,
  } = input;

  if (!files || files.length === 0) return { fallbackSummary: null, outcomeSummary: null };

  const changes = summarizeVersionChanges(files, previousFiles);
  const sentences: string[] = [];
  const technical: string[] = [];
  const outcomeSentences: string[] = [];
  const outcomeTechnical: string[] = [];
  const addOutcome = (sentence: string) => {
    sentences.push(sentence);
    outcomeSentences.push(sentence);
  };
  const dossiers = uniqueLabels(dossierLabels);
  const dossierPhrase =
    dossiers.length === 1 ? `byggblocket ${dossiers[0]}` : `byggblocken ${joinSwedish(dossiers)}`;
  const isRepair = repairPassIndex > 0;
  const isInit = !isRepair && (generationMode === "init" || !previousFiles || previousFiles.length === 0);
  const rejectedFiles = [...(rejectedShrinks ?? []), ...(rejectedStructural ?? [])];
  const incompleteEdit = rejectedFiles.length > 0 || unfulfilledStructuralEdits > 0 ||
    Boolean(focusedIllustration && focusedIllustration !== "updated");
  // The guards reverted everything: say why in the owner's words and keep the
  // file names for the details drawer.
  const reverted = isRepair || isInit
    ? null
    : describeRevertedChange({ files, previousFiles, rejectedShrinks, rejectedStructural, siteEffectsKept });
  let nothingChanged = false;

  if (isRepair) {
    sentences.push("Jag har gjort en automatisk rättning av den senaste versionen.");
    const touched = listFiles([...changes.created, ...changes.modified]);
    if (touched) technical.push(`Rättade filer: ${touched}.`);
  } else if (isInit) {
    const plannedNames = new Map((plannedRoutes ?? []).map(({ path, name }) =>
      [normalizeRoutePath(path), swedishRouteName(name.trim())]));
    const pageFiles = files.map(({ path }) => normalizePath(path))
      .filter((path) => PAGE_FILE_RE.test(path.replace(/^src\//, "")));
    const routePaths = extractAppRoutePathsFromFilePaths(pageFiles);
    const routes = routePaths
      .map((path) => plannedNames.get(path) || (path === "/" ? "Startsida" : path));
    const authored = files.filter((file) => !HOUSEKEEPING_FILE_RE.test(normalizePath(file.path)));
    sentences.push("Klart — jag har byggt en första version av sajten och sparat den.");
    if (routes.length > 0) {
      sentences.push(
        `Sajten har ${countLabel(routes.length, "sida", "sidor")}: ${joinSwedish(routes)}.`,
      );
    }
    if (dossiers.length > 0) sentences.push(`Den använder ${dossierPhrase}.`);
    // Ägarbeslut 2026-12-10: also after the model's own prose, so the customer
    // always sees which pages can be built next.
    // A page guessed from keywords keeps the route plan's English name; the
    // customer reads it in Swedish, like the page list above.
    const suggestions = formatSuggestedPagesForCustomer(
      suggestedPages
        ?.filter(({ path }) => !routePaths.includes(normalizeRoutePath(path)))
        .map((page) => ({ ...page, name: swedishRouteName(page.name) })),
    );
    if (suggestions) {
      addOutcome(suggestions.sentence);
      technical.push(suggestions.details);
      outcomeTechnical.push(suggestions.details);
    }
    sentences.push(EXAMPLE_FACTS_NOTE);
    // Hela projektet, inte bara filerna i svaret: kortet räknar «N filer i
    // svaret», och de två siffrorna får inte läsas som samma sak (V-12).
    technical.push(`Projektet har nu ${countLabel(authored.length, "fil", "filer")} totalt.`);
  } else {
    const touchedCount = changes.created.length + changes.modified.length;
    const modifiedAreas = describeSiteAreas(changes.modified, "modified");
    const createdAreas = describeSiteAreas(changes.created, "created");
    if (touchedCount === 0) {
      nothingChanged = true;
      // «Sajten är kvar» only when the saved project is the base file for file
      // (`describeRevertedChange` also rules out a dropped file).
      if (reverted) addOutcome(`Jag kunde inte genomföra ändringen. Sajten är kvar som förut. ${reverted.reason}`);
      else if (incompleteEdit) addOutcome("Jag kunde inte genomföra ändringen. Filerna är kvar som förut.");
      else sentences.push("Klart — inga filer behövde ändras, så sajten är densamma som förut.");
    } else {
      if (incompleteEdit) addOutcome("Jag sparade de delar av ändringen som kunde genomföras.");
      else sentences.push("Klart — jag har sparat en ny version av sajten.");
      const parts: string[] = [];
      if (modifiedAreas.length > 0) parts.push(`ändrade ${joinSwedish(modifiedAreas)}`);
      if (createdAreas.length > 0) parts.push(`lade till ${joinSwedish(createdAreas)}`);
      sentences.push(
        replacedContactFormRoute
          ? `Jag ersatte kontaktformuläret på ${replacedContactFormRoute === "/" ? "startsidan" : replacedContactFormRoute} med klickbara länkar för telefon och mejl.`
          : parts.length > 0
          ? `Jag ${parts.join(", och ")}.`
          : "Ändringarna rörde bara tekniska inställningar.",
      );
    }
    if (dossiers.length > 0) sentences.push(`Jag lade till ${dossierPhrase}.`);
    const modified = listFiles(changes.modified);
    const created = listFiles(changes.created);
    if (modified) technical.push(`Ändrade filer: ${modified}.`);
    if (created) technical.push(`Nya filer: ${created}.`);
  }

  const skipped = uniqueLabels(rejectedFiles.map(({ file }) => basename(file)));
  if (skipped.length > 0 && reverted) {
    const detail = `Återställda filer: ${joinSwedish(skipped)}.`;
    technical.push(detail);
    outcomeTechnical.push(detail);
  } else if (skipped.length > 0) {
    addOutcome(
      `Jag utelämnade ändringarna i ${joinSwedish(skipped)} för att skydda befintligt innehåll och filer som hör ihop.`,
    );
  }
  if (unfulfilledStructuralEdits > 0) {
    addOutcome(unfulfilledStructuralEdits === 1
      ? "En beställd borttagning, ersättning eller flytt återstår att rätta."
      : `${unfulfilledStructuralEdits} beställda borttagningar, ersättningar eller flyttar återstår att rätta.`);
  }
  // A reverted change already gives the note as its reason.
  if (siteEffectsKept && !isRepair && !isInit && !reverted) addOutcome(SITE_EFFECTS_KEPT_NOTE);
  if (focusedIllustration === "unchanged") {
    addOutcome("Den markerade illustrationen är kvar som den var.");
  } else if (focusedIllustration === "unverified") {
    addOutcome("Jag kunde inte bekräfta den beställda ändringen av den markerade illustrationen.");
  } else if (focusedIllustration === "interaction_unverified") {
    addOutcome("Den markerade illustrationen ändrades i de sparade filerna. Interaktionen är ännu obekräftad.");
  }

  // D2: an outcome, so it stays next to the model's own explanation too. The
  // safe default still adds clicked blocks; a follow-up whose receipt names an
  // added block must not say that nothing was added (F1 on #2163).
  if (capabilitiesNotAdded && !isRepair) {
    addOutcome(isInit
      ? CAPABILITIES_NOT_ADDED_NOTE.init
      : dossiers.length > 0
        ? CAPABILITIES_NOT_ADDED_NOTE.followUpWithBlocks
        : CAPABILITIES_NOT_ADDED_NOTE.followUp);
  }

  // Repairs to a reverted change were thrown away with it.
  if (autofixFixCount > 0 && !reverted) technical.push(smallFixesSentence(autofixFixCount));

  // After "what I kept" (which qualifies what changed) and before the preview
  // sentence, so the receipt still ends on the next step. Only on a turn the
  // owner asked for: the invitation to try again answers their request, and
  // an automatic repair pass keeps its one-line receipt.
  const unresolved = isRepair ? [] : unresolvedFindingTexts(unresolvedFindings);
  if (unresolved.length > 0) {
    addOutcome(unresolvedFindingsSentence(unresolved.length));
    const detail = unresolvedFindingsDetail(unresolved);
    technical.push(detail);
    outcomeTechnical.push(detail);
  }

  // The receipt knows the version is saved, not that the preview shows it.
  if (previewBlocked) {
    addOutcome(
      "Förhandsvisningen kunde inte startas för den här versionen — jag behöver rätta koden först.",
    );
  } else if (isInit) {
    sentences.push(
      "Förhandsvisningen startar och kan ta en stund. Säg sedan vad du vill ändra — färger, texter, en ny sektion eller något helt annat.",
    );
  } else if (isRepair) {
    sentences.push("Förhandsvisningen byter till den rättade versionen när den är redo.");
  } else if (!nothingChanged) {
    sentences.push(
      "Förhandsvisningen byter till den nya versionen när den är redo, vilket kan ta en stund. Vill du ändra något mer?",
    );
  } else if (reverted) {
    addOutcome("Säg till om du vill att jag försöker på ett annat sätt.");
  }

  return {
    fallbackSummary: formatSummary(sentences, technical),
    outcomeSummary: outcomeSentences.length > 0 ? formatSummary(outcomeSentences, outcomeTechnical) : null,
  };
}

export function buildTurnSummary(input: TurnSummaryInput): string | null {
  return buildTurnSummaryReceipt(input).fallbackSummary;
}

/**
 * Append the summary to the model output so the persisted assistant message
 * carries it. Separated by a blank line: `GenerationSummary`'s parser treats
 * anything outside code fences as prose, and code parsers ignore trailing
 * text, so the files are unaffected.
 */
export function appendTurnSummary(content: string, summary: string | null): string {
  if (!summary) return content;
  const base = String(content ?? "").replace(/\s+$/, "");
  return base ? `${base}\n\n${summary}\n` : `${summary}\n`;
}

function joinExplanationAndFiles(explanation: string, files: string): string {
  const prose = explanation.replace(/\s+$/, "");
  const code = files.replace(/^\s+/, "");
  if (!prose) return files;
  if (!code) return prose;
  if (code === prose || code.startsWith(`${prose}\n`)) return code;
  return `${prose}\n\n${code}`;
}

function attachStreamWarningOnce(body: string, warning: string | null): string {
  if (!warning) return body;
  const normalized = body.replace(/\s+$/, "");
  if (normalized === warning || normalized.endsWith(`\n${warning}`)) return normalized;
  const message = warning.replace(/^Varning:\s*/u, "");
  return appendStreamWarning(normalized, message);
}

/**
 * Keep the explanation (final prose, recovered raw prose, or fallback) apart
 * from the rebuilt files. Append runtime outcomes even when there is prose.
 * Attach a trailing stream warning once.
 */
export function composePersistedAssistantContent(input: {
  rawContent: string;
  rebuiltContent: string;
  fallbackSummary: string | null;
  outcomeSummary?: string | null;
  useModelProse?: boolean;
}): { content: string; turnSummary: string | null } {
  const raw = splitTrailingStreamWarning(String(input.rawContent ?? ""));
  const rebuilt = splitTrailingStreamWarning(String(input.rebuiltContent ?? ""));
  const finalProse = input.useModelProse === false ? null : extractUsefulModelProse(rebuilt.body);
  const recoveredProse = finalProse || input.useModelProse === false ? null : extractUsefulModelProse(raw.body);
  const turnSummary = finalProse || recoveredProse ? input.outcomeSummary ?? null : input.fallbackSummary;

  let body = rebuilt.body;
  if (!finalProse && recoveredProse) body = joinExplanationAndFiles(recoveredProse, rebuilt.body);
  body = appendTurnSummary(body, turnSummary);

  return {
    content: attachStreamWarningOnce(body, rebuilt.warning ?? raw.warning),
    turnSummary,
  };
}
