import {
  validateOpenClawApplyQuickEditAction,
  type OpenClawApplyQuickEditAction,
} from "./quick-edit-action";

import { parseOpenClawVideoProposal, type OpenClawVideoProposal } from "./video-proposal";
import { parseOpenClawImageProposal, type OpenClawImageProposal } from "./image-proposal";
import {
  AGENT_ORDER_CAPACITY_MESSAGE,
  AGENT_ORDER_CAPACITY_REASON,
  parseAgentBuildReferences,
  type AgentBuildOverflow,
  type AgentBuildReferences,
} from "./agent-build-order";
import { parseActionSourceImageUrls } from "./source-page";
import { parseProposeComponentsAction, type OpenClawProposeComponentsAction } from "./component-proposal";
import { parseSearchComponentsAction, type OpenClawSearchComponentsAction } from "./component-search";
import { parseSearchRegistriesAction, type OpenClawSearchRegistriesAction } from "./registry-directory-search";
import { isWebLookupActionType, parseWebLookupAction, type OpenClawWebLookupAction } from "./web-lookup";
import { parseViewComponentAction, type OpenClawViewComponentAction } from "./component-source";
import { normalizePageViewRoute, parsePageViewport, type PageViewport } from "./page-view";

const OPENCLAW_ACTION_OPEN_TAG = "<openclaw-action>";
const OPENCLAW_ACTION_CLOSE_TAG = "</openclaw-action>";
const OPENCLAW_TEXT_FIELD_SELECTOR = "[data-openclaw-text-target]";
const OPENCLAW_SEND_TARGET_SELECTOR = "[data-openclaw-send-target]";

type OpenClawTextFieldElement =
  | HTMLTextAreaElement
  | HTMLInputElement
  | HTMLElement;

export interface OpenClawTextFieldContext {
  target: string;
  label: string;
  kind: "textarea" | "input" | "contenteditable";
  placeholder: string;
  value: string;
  canWrite: boolean;
  multiline: boolean;
}

export interface OpenClawFillTextFieldAction {
  type: "fill_text_field";
  target: string;
  value: string;
  sourceImageUrls?: string[];
  label?: string;
  focus?: boolean;
  /**
   * Armed follow-up mandate only: when true AND a `followups` mandate is
   * active, the client fills the field and sends it (no manual approval).
   * Without a mandate the flag is ignored and the normal fill-but-never-send
   * behavior applies. The model is told about it in the armed-autonomy section
   * of the edit prompt; a direct build without a mandate uses `start_build`.
   */
  submit?: boolean;
}

/**
 * Fas 5: the assistant asks to start a repair of the active version. It carries
 * no files — the card dispatches the existing client autofix event
 * (`sajtmaskin:auto-fix`, manual), which runs the vetted repair flow and yields
 * a new version. The card runs by itself when the turn carries the agent's
 * action consent (`agent-action-consent.ts`), otherwise on the user's click.
 * OC never writes files directly.
 */
export interface OpenClawRequestRepairAction {
  type: "request_repair";
  label?: string;
  reason?: string;
}

/**
 * Armed autonomy only: OpenClaw confirms an arming handshake for a bounded
 * autonomy mandate (Mode A). The prompt describes it only with the
 * `armed_autonomy` power (`edit-system-prompt.ts`); the client gates the card
 * and the handshake wake on the same power (`OpenClawMessage.tsx`,
 * `useOpenClawChat.ts`). OC_DEBUG plays no part. Without the power it is ignored.
 */
export interface OpenClawStartBugHuntAction {
  type: "start_bug_hunt";
  mode?: "review_next" | "followups";
  count?: number;
  reason?: string;
}

/**
 * Direktbygg: Sajtagenten startar en byggtur i den gemensamma chatten utan
 * att gå via komposern. Körs genom builder-bryggan (`builder-bridge.ts`) —
 * samma inlindade `sendMessage` som Skicka-knappen — så pipeline, kreditgrind
 * och stale-base-skydd är oförändrade. Med befogenheten att agera direkt och
 * ett levande handlingsmedgivande för turen (`agent-action-consent.ts`) körs
 * den direkt; annars visas ett kort som användaren godkänner. Utanför buildern
 * (ingen brygga) degraderar den till ett fältförslag.
 */
export interface OpenClawStartBuildAction {
  type: "start_build";
  prompt: string;
  sourceImageUrls?: string[];
  references?: AgentBuildReferences;
  label?: string;
  reason?: string;
}

/**
 * Ett `start_build` som är större än ett snabbt bygge tar: för lång ordertext
 * eller fler referenser än taken i `agent-build-order.ts`. Ingenting kapas och
 * inget bygge startar; Alina får verktygsfelet och lägger delarna i skissen.
 */
export interface OpenClawStartBuildRejection {
  type: "start_build_rejected";
  reason: typeof AGENT_ORDER_CAPACITY_REASON;
  overflow: AgentBuildOverflow | null;
  promptChars: number;
}

/**
 * Kodnavigering: agenten ber om innehållet i några av versionens filer innan
 * den svarar. Ren läsning — klienten hämtar filerna (ägarverifierat) och
 * skickar tillbaka dem som en intern `[Filinnehåll]`-tur (`read-files.ts`).
 */
export interface OpenClawReadFilesAction {
  type: "read_files";
  paths: string[];
  /**
   * H11: radintervall per sökväg (1-baserade, inklusive), så en stor fil kan
   * läsas klart över flera rundor. Saknas en sökväg här läses filen från början.
   */
  ranges?: Record<string, { startLine?: number; endLine?: number }>;
  reason?: string;
}

/**
 * H11: kodsökning. Ren läsning i samma ägarverifierade filer som `read_files`;
 * svaret är `sökväg:rad: utdrag` i en intern `[Filinnehåll]`-tur.
 */
export interface OpenClawSearchCodeAction {
  type: "search_code";
  query: string;
  paths?: string[];
  reason?: string;
}

/**
 * ALINABILD: Alina ber om en bild av en sida i kundens sajt (hela sidan).
 * Ren läsning — klienten låter `/api/inspector-capture` ta bilden och skickar
 * den som en intern `[Sidbild]`-tur (`page-view.ts`).
 */
export interface OpenClawViewPageAction {
  type: "view_page";
  route: string;
  viewport: PageViewport;
  reason?: string;
}

export type OpenClawAction =
  | OpenClawViewPageAction
  | OpenClawFillTextFieldAction
  | OpenClawRequestRepairAction
  | OpenClawStartBugHuntAction
  | OpenClawStartBuildAction
  | OpenClawReadFilesAction
  | OpenClawSearchCodeAction
  | OpenClawVideoProposal
  | OpenClawImageProposal
  | OpenClawApplyQuickEditAction
  | OpenClawProposeComponentsAction
  | OpenClawSearchComponentsAction
  | OpenClawSearchRegistriesAction
  | OpenClawViewComponentAction
  | OpenClawWebLookupAction;

export interface ParsedOpenClawMessage {
  visibleContent: string;
  action: OpenClawAction | null;
  /**
   * Ett action-block saknar sin stängningstagg. Kan vara satt SAMTIDIGT som
   * `action`: ett komplett första block följt av ett andra som fortfarande
   * strömmar in.
   */
  hasIncompleteAction: boolean;
  /**
   * Svensk orsak till att ett KOMPLETT action-block avvisades, annars null.
   * Sätts aldrig samtidigt som `action` — blocket klipps bort ur den synliga
   * texten oavsett, så utan den här strängen ser en avvisning ut som att
   * Sajtagenten struntade i förfrågan.
   */
  actionError: string | null;
  /** Satt när ett `start_build` avvisades för att beställningen var för stor. */
  actionRejection?: OpenClawStartBuildRejection;
}

/**
 * Verktygsfelet till Alina för hennes eget avvisade `start_build`. Läggs efter
 * hennes svar i historiken som modellen får (`useOpenClawChat.ts`), på samma
 * sätt som utfallet för en snabbändring. Tom sträng för allt annat.
 */
export function agentOrderCapacityModelNote(message: { role: string; content: string }): string {
  if (message.role !== "assistant") return "";
  const rejection = parseOpenClawMessage(message.content).actionRejection;
  if (!rejection) return "";
  return `\n\n[Utfall för åtgärd i den här turen] Verktygsfel ${rejection.reason}: ${AGENT_ORDER_CAPACITY_MESSAGE} Inget bygge startade.`;
}

export interface ApplyOpenClawTextFieldActionResult {
  ok: boolean;
  field: OpenClawTextFieldContext | null;
  error?: string;
}

export function collectOpenClawTextFieldContext(
  root: ParentNode | null | undefined = typeof document === "undefined" ? null : document,
): OpenClawTextFieldContext[] {
  if (!root) return [];
  const fields = root.querySelectorAll(OPENCLAW_TEXT_FIELD_SELECTOR);
  const items: OpenClawTextFieldContext[] = [];
  for (const field of fields) {
    if (!isTextFieldElement(field)) continue;
    if (!isVisible(field)) continue;
    const summary = summarizeTextField(field);
    if (summary) items.push(summary);
  }
  return items;
}

export function getOpenClawTextFieldContext(
  target: string,
  root: ParentNode | null | undefined = typeof document === "undefined" ? null : document,
): OpenClawTextFieldContext | null {
  if (!root) return null;
  const trimmedTarget = target.trim();
  if (!trimmedTarget) return null;
  const fields = root.querySelectorAll(OPENCLAW_TEXT_FIELD_SELECTOR);
  for (const field of fields) {
    if (!isTextFieldElement(field)) continue;
    const fieldTarget = field.getAttribute("data-openclaw-text-target")?.trim() ?? "";
    if (fieldTarget !== trimmedTarget) continue;
    const summary = summarizeTextField(field);
    if (summary) return summary;
  }
  return null;
}

export function applyOpenClawTextFieldAction(
  action: OpenClawFillTextFieldAction,
  root: ParentNode | null | undefined = typeof document === "undefined" ? null : document,
): ApplyOpenClawTextFieldActionResult {
  if (!root) {
    return { ok: false, field: null, error: "Ingen dokumentyta finns tillgänglig just nu." };
  }

  const field = findTextFieldElement(action.target, root);
  if (!field) {
    return { ok: false, field: null, error: "Jag hittar inte det fältet på sidan längre." };
  }

  const summary = summarizeTextField(field);
  if (!summary) {
    return { ok: false, field: null, error: "Fältet gick inte att läsa in." };
  }

  if (!summary.canWrite) {
    return { ok: false, field: summary, error: "Fältet är inte skrivbart just nu." };
  }

  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    setNativeFormValue(field, action.value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    if (action.focus !== false) field.focus();
    return {
      ok: true,
      field: {
        ...summary,
        value: action.value,
      },
    };
  }

  field.textContent = action.value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
  if (action.focus !== false) field.focus();

  return {
    ok: true,
    field: {
      ...summary,
      value: action.value,
    },
  };
}

/**
 * Klipp ut varje komplett action-block ur texten och behåll nyttolasten från
 * det FÖRSTA. Ett meddelande utlöser som mest en action — ingen
 * multi-action-pipeline. Om både `start_bug_hunt` och `fill_text_field` finns
 * vinner det första kompletta blocket (ofta bekräftelsen). En hunt-bekräftelse
 * utan fill väcks sedan en gång av klienten (`decideArmedHandshakeWake`), så
 * first-wins är avsiktligt: bekräftelsen är kosmetisk och får inte sluka en
 * separat fill-körning i samma tur.
 */
export function parseOpenClawMessage(
  content: string,
): ParsedOpenClawMessage {
  const rawContent = typeof content === "string" ? content : "";
  const lowerContent = rawContent.toLowerCase();

  const visibleParts: string[] = [];
  let actionPayload: string | null = null;
  let hasIncompleteAction = false;
  let cursor = 0;

  for (;;) {
    const openIndex = lowerContent.indexOf(OPENCLAW_ACTION_OPEN_TAG, cursor);
    if (openIndex === -1) {
      visibleParts.push(rawContent.slice(cursor));
      break;
    }
    visibleParts.push(rawContent.slice(cursor, openIndex));

    const afterOpenTag = openIndex + OPENCLAW_ACTION_OPEN_TAG.length;
    const closeIndex = lowerContent.indexOf(OPENCLAW_ACTION_CLOSE_TAG, afterOpenTag);
    if (closeIndex === -1) {
      // Blocket strömmar fortfarande in (eller är avhugget): allt efter
      // öppningstaggen hålls utanför den synliga texten.
      hasIncompleteAction = true;
      break;
    }
    if (actionPayload === null) {
      actionPayload = rawContent.slice(afterOpenTag, closeIndex).trim();
    }
    cursor = closeIndex + OPENCLAW_ACTION_CLOSE_TAG.length;
  }

  const visibleContent = visibleParts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();

  if (actionPayload === null) {
    return { visibleContent, action: null, hasIncompleteAction, actionError: null };
  }

  let action: OpenClawAction | null = null;
  let actionError: string | null = null;
  let actionRejection: OpenClawStartBuildRejection | undefined;
  try {
    const result = parseOpenClawAction(JSON.parse(actionPayload));
    action = result.action;
    actionError = result.error;
    actionRejection = result.rejection;
  } catch {
    actionError = "Actionblocket är inte giltig JSON.";
  }

  return { visibleContent, action, hasIncompleteAction, actionError, ...(actionRejection && { actionRejection }) };
}

/** Antingen en godkänd action, eller en svensk orsak till avvisningen. */
interface OpenClawActionParseResult {
  action: OpenClawAction | null;
  error: string | null;
  rejection?: OpenClawStartBuildRejection;
}

function parseOpenClawAction(value: unknown): OpenClawActionParseResult {
  if (!value || typeof value !== "object") {
    return { action: null, error: "Actionblocket är inte ett JSON-objekt." };
  }
  const type = (value as Record<string, unknown>).type;

  if (type === "fill_text_field") {
    const parsed = parseOpenClawFillTextFieldAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Fältförslaget saknar ett giltigt målfält eller text att fylla i." };
  }
  if (type === "request_repair") {
    const parsed = parseOpenClawRequestRepairAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Reparationsförslaget gick inte att tolka." };
  }
  if (type === "start_bug_hunt") {
    const parsed = parseOpenClawStartBugHuntAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Buggjaktsförslaget gick inte att tolka." };
  }
  if (type === "start_build") {
    const parsed = parseOpenClawStartBuildAction(value);
    if (parsed?.type === "start_build_rejected") {
      return { action: null, error: AGENT_ORDER_CAPACITY_MESSAGE, rejection: parsed };
    }
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Byggförslaget saknar en prompt att skicka." };
  }
  if (type === "read_files") {
    const parsed = parseOpenClawReadFilesAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Läsförfrågan saknar giltiga filsökvägar." };
  }
  if (type === "view_page") {
    const candidate = value as Record<string, unknown>;
    const route = normalizePageViewRoute(candidate.route);
    const viewport = parsePageViewport(candidate.viewport);
    const reason = typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : "";
    return route && viewport
      ? { action: { type: "view_page", route, viewport, ...(reason ? { reason } : {}) }, error: null }
      : { action: null, error: "Sidbilden saknar en giltig sida i sajten (till exempel /om-oss) eller vy (desktop eller mobile)." };
  }
  if (type === "search_code") {
    const parsed = parseOpenClawSearchCodeAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Kodsökningen saknar ett sökord (2–120 tecken på en rad)." };
  }
  if (type === "propose_video_generation") {
    const parsed = parseOpenClawVideoProposal(value as Record<string, unknown>);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Videoförslaget saknar en giltig beskrivning." };
  }
  if (type === "propose_image_generation") {
    const parsed = parseOpenClawImageProposal(value as Record<string, unknown>);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Bildförslaget saknar en giltig beskrivning." };
  }
  if (type === "propose_components") {
    // Förslag är ren visning: inget skrivs förrän kunden väljer ett alternativ.
    const parsed = parseProposeComponentsAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Komponentförslaget saknar en beskrivning av vad kunden behöver." };
  }
  if (type === "search_components") {
    // Ren läsning: klienten söker i förslagskatalogen och svarar med en intern tur.
    const parsed = parseSearchComponentsAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Registersökningen saknar sökfraser." };
  }
  if (type === "search_registries") {
    // Ren läsning: servern söker i shadcn-katalogen över register och svaret kommer som en intern tur.
    const parsed = parseSearchRegistriesAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Katalogsökningen saknar sökfraser." };
  }
  if (type === "view_component") {
    // Ren läsning (B4): servern läser blockets källa och svarar med en intern tur.
    const parsed = parseViewComponentAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: "Källäsningen saknar ett giltigt register-id." };
  }
  if (isWebLookupActionType(type)) {
    // Ren läsning (B1/B5): servern gör uppslaget och svaret kommer som en intern tur.
    const parsed = parseWebLookupAction(value);
    return parsed
      ? { action: parsed, error: null }
      : { action: null, error: type === "check_domain"
          ? "Domänkollen saknar ett giltigt domännamn."
          : type === "read_source_page"
            ? "Sidläsningen saknar en giltig webbadress."
            : "Webbsökningen saknar en sökfras (2–200 tecken på en rad)." };
  }
  if (type === "apply_quick_edit") {
    // Validera i stället för att parsa: förfiltret har redan tydliga svenska
    // fel (skyddad sökväg, för många ops, okänd op-typ …) som ska visas ordagrant.
    const validation = validateOpenClawApplyQuickEditAction(value);
    return validation.ok
      ? { action: validation.action, error: null }
      : { action: null, error: validation.error };
  }

  return {
    action: null,
    error:
      typeof type === "string" && type.trim()
        ? `Okänd action-typ "${type.trim().slice(0, 60)}".`
        : "Actionblocket saknar en action-typ.",
  };
}

function parseOpenClawStartBugHuntAction(
  value: unknown,
): OpenClawStartBugHuntAction | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "start_bug_hunt") return null;
  const mode =
    candidate.mode === "review_next" || candidate.mode === "followups"
      ? candidate.mode
      : undefined;
  const count =
    typeof candidate.count === "number" && Number.isFinite(candidate.count)
      ? Math.trunc(candidate.count)
      : undefined;
  const reason =
    typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : undefined;
  return { type: "start_bug_hunt", mode, count, reason: reason || undefined };
}

const READ_FILES_MAX_PATHS_PARSED = 12;
const READ_FILES_PATH_MAX_CHARS = 200;

function isSafeRelativePath(path: string): boolean {
  if (!path) return false;
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  return !path.split("/").some((segment) => segment === "..");
}

const READ_FILES_MAX_LINE = 1_000_000;

function parseActionPath(entry: unknown): string | null {
  if (typeof entry !== "string") return null;
  const path = entry.replace(/\\/g, "/").trim().replace(/^(\.\/)+/, "").slice(0, READ_FILES_PATH_MAX_CHARS);
  return isSafeRelativePath(path) ? path : null;
}

function parseLineNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= READ_FILES_MAX_LINE
    ? value
    : undefined;
}

/** Radintervall ur ett objekt; ett slut före starten ignoreras. */
function parseLineRange(source: Record<string, unknown>): { startLine?: number; endLine?: number } | null {
  const startLine = parseLineNumber(source.startLine);
  let endLine = parseLineNumber(source.endLine);
  if (endLine !== undefined && endLine < (startLine ?? 1)) endLine = undefined;
  if (startLine === undefined && endLine === undefined) return null;
  return { ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) };
}

/**
 * `paths` tar sökvägar eller `{path,startLine,endLine}` (H11). Med en enda
 * sökväg godtas också `startLine`/`endLine` direkt i blocket, eftersom
 * fortsättningsmarkören säger «läs vidare med startLine N».
 */
function parseOpenClawReadFilesAction(value: unknown): OpenClawReadFilesAction | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "read_files") return null;
  if (!Array.isArray(candidate.paths)) return null;
  const paths: string[] = [];
  const ranges: Record<string, { startLine?: number; endLine?: number }> = {};
  for (const entry of candidate.paths) {
    const isObject = Boolean(entry) && typeof entry === "object";
    const path = parseActionPath(isObject ? (entry as Record<string, unknown>).path : entry);
    if (!path || paths.includes(path)) continue;
    paths.push(path);
    const range = isObject ? parseLineRange(entry as Record<string, unknown>) : null;
    if (range) ranges[path] = range;
    if (paths.length >= READ_FILES_MAX_PATHS_PARSED) break;
  }
  if (paths.length === 0) return null;
  const topLevelRange = paths.length === 1 && !ranges[paths[0]] ? parseLineRange(candidate) : null;
  if (topLevelRange) ranges[paths[0]] = topLevelRange;
  const reason =
    typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : "";
  return {
    type: "read_files",
    paths,
    ...(Object.keys(ranges).length > 0 ? { ranges } : {}),
    reason: reason || undefined,
  };
}

const SEARCH_CODE_QUERY_MIN_CHARS = 2;
const SEARCH_CODE_QUERY_MAX_CHARS = 120;

function parseOpenClawSearchCodeAction(value: unknown): OpenClawSearchCodeAction | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "search_code") return null;
  const query = typeof candidate.query === "string" ? candidate.query.trim() : "";
  if (query.length < SEARCH_CODE_QUERY_MIN_CHARS || query.length > SEARCH_CODE_QUERY_MAX_CHARS ||
      /[\r\n]/.test(query)) return null;
  const paths: string[] = [];
  if (Array.isArray(candidate.paths)) {
    for (const entry of candidate.paths) {
      const path = parseActionPath(entry);
      if (!path || paths.includes(path)) continue;
      paths.push(path);
      if (paths.length >= READ_FILES_MAX_PATHS_PARSED) break;
    }
  }
  const reason =
    typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : "";
  return {
    type: "search_code",
    query,
    ...(paths.length > 0 ? { paths } : {}),
    reason: reason || undefined,
  };
}

export const START_BUILD_PROMPT_MAX_CHARS = 6_000;

/** Ett för stort `start_build` avvisas i sin helhet, aldrig kapat. */
function parseOpenClawStartBuildAction(
  value: unknown,
): OpenClawStartBuildAction | OpenClawStartBuildRejection | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "start_build") return null;
  const prompt = typeof candidate.prompt === "string" ? candidate.prompt.trim() : "";
  if (!prompt) return null;
  const { references, overflow } = parseAgentBuildReferences(candidate.references);
  if (overflow || prompt.length > START_BUILD_PROMPT_MAX_CHARS) {
    return { type: "start_build_rejected", reason: AGENT_ORDER_CAPACITY_REASON, overflow, promptChars: prompt.length };
  }
  const sourceImageUrls = parseActionSourceImageUrls(candidate.sourceImageUrls);
  const label =
    typeof candidate.label === "string" ? candidate.label.trim().slice(0, 160) : "";
  const reason =
    typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : "";
  return {
    type: "start_build",
    prompt,
    ...(sourceImageUrls && { sourceImageUrls }),
    ...(references && { references }),
    label: label || undefined,
    reason: reason || undefined,
  };
}

function parseOpenClawRequestRepairAction(
  value: unknown,
): OpenClawRequestRepairAction | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "request_repair") return null;
  const label =
    typeof candidate.label === "string" ? candidate.label.trim().slice(0, 160) : "";
  const reason =
    typeof candidate.reason === "string" ? candidate.reason.trim().slice(0, 400) : "";
  return {
    type: "request_repair",
    label: label || undefined,
    reason: reason || undefined,
  };
}

function parseOpenClawFillTextFieldAction(
  value: unknown,
): OpenClawFillTextFieldAction | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "fill_text_field") return null;

  const target =
    typeof candidate.target === "string" ? candidate.target.trim().slice(0, 160) : "";
  const textValue =
    typeof candidate.value === "string" ? candidate.value.slice(0, 6_000) : "";
  const label =
    typeof candidate.label === "string" ? candidate.label.trim().slice(0, 160) : "";

  if (!target || !textValue.trim()) return null;
  const sourceImageUrls = parseActionSourceImageUrls(candidate.sourceImageUrls);

  return {
    type: "fill_text_field",
    target,
    value: textValue,
    ...(sourceImageUrls && { sourceImageUrls }),
    label: label || undefined,
    focus: candidate.focus !== false,
    submit: candidate.submit === true,
  };
}

function findTextFieldElement(
  target: string,
  root: ParentNode,
): OpenClawTextFieldElement | null {
  const trimmedTarget = target.trim();
  if (!trimmedTarget) return null;
  const fields = root.querySelectorAll(OPENCLAW_TEXT_FIELD_SELECTOR);
  for (const field of fields) {
    if (!isTextFieldElement(field)) continue;
    const fieldTarget = field.getAttribute("data-openclaw-text-target")?.trim() ?? "";
    if (fieldTarget === trimmedTarget) {
      return field;
    }
  }
  return null;
}

function summarizeTextField(
  field: OpenClawTextFieldElement,
): OpenClawTextFieldContext | null {
  const target = field.getAttribute("data-openclaw-text-target")?.trim() ?? "";
  if (!target) return null;
  const placeholder = readTextFieldPlaceholder(field);
  const value = readTextFieldValue(field);
  const label =
    field.getAttribute("data-openclaw-text-label")?.trim() ||
    field.getAttribute("aria-label")?.trim() ||
    placeholder ||
    target;

  return {
    target,
    label,
    kind: field instanceof HTMLTextAreaElement
      ? "textarea"
      : field instanceof HTMLInputElement
        ? "input"
        : "contenteditable",
    placeholder,
    value,
    canWrite: isWritable(field),
    multiline:
      field instanceof HTMLTextAreaElement ||
      field.getAttribute("contenteditable") === "true",
  };
}

function readTextFieldPlaceholder(field: OpenClawTextFieldElement): string {
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    return field.placeholder.trim().slice(0, 280);
  }
  return "";
}

function readTextFieldValue(field: OpenClawTextFieldElement): string {
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    return field.value.slice(0, 1_200);
  }
  return (field.textContent ?? "").slice(0, 1_200);
}

function isWritable(field: OpenClawTextFieldElement): boolean {
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    return !field.disabled && !field.readOnly;
  }
  return field.getAttribute("contenteditable") === "true";
}

function isVisible(field: OpenClawTextFieldElement): boolean {
  if (field.hidden) return false;
  if (typeof window === "undefined") return true;
  const style = window.getComputedStyle(field);
  if (style.display === "none") return false;
  if (style.visibility === "hidden") return false;
  return true;
}

function isTextFieldElement(element: Element): element is OpenClawTextFieldElement {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    return true;
  }
  return element instanceof HTMLElement && element.getAttribute("contenteditable") === "true";
}

function setNativeFormValue(
  element: HTMLTextAreaElement | HTMLInputElement,
  value: string,
) {
  const prototype = Object.getPrototypeOf(element) as
    | HTMLTextAreaElement
    | HTMLInputElement;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(element, value);
    return;
  }
  element.value = value;
}

// ===========================================================================
// Debug-mode armed send (Mode A)
// ===========================================================================

export interface TriggerOpenClawSendResult {
  ok: boolean;
  /** "not_ready" means the button exists but is still disabled (caller retries). */
  reason?: "not_found" | "not_ready" | "no_document";
  error?: string;
}

function findOpenClawSendButton(
  target: string,
  root: ParentNode,
): HTMLButtonElement | null {
  const trimmed = target.trim();
  if (!trimmed) return null;
  const buttons = root.querySelectorAll(OPENCLAW_SEND_TARGET_SELECTOR);
  for (const button of buttons) {
    if (!(button instanceof HTMLButtonElement)) continue;
    const buttonTarget = button.getAttribute("data-openclaw-send-target")?.trim() ?? "";
    if (buttonTarget === trimmed) return button;
  }
  return null;
}

/**
 * Whether the builder send button for `target` is present and currently
 * clickable. Used by the armed auto-send loop to wait for React to enable the
 * button after the field was filled (the button's `disabled` is derived from
 * the trimmed input value + busy state).
 */
export function isOpenClawSendReady(
  target: string,
  root: ParentNode | null | undefined = typeof document === "undefined" ? null : document,
): boolean {
  if (!root) return false;
  const button = findOpenClawSendButton(target, root);
  return Boolean(button && !button.disabled);
}

/**
 * Click the real builder send button for `target`. Only clicks when the button
 * is enabled — never force-submits a disabled/busy composer. Pure DOM + guarded
 * so it can be unit-tested against a jsdom button and never throws.
 */
export function triggerOpenClawSend(
  target: string,
  root: ParentNode | null | undefined = typeof document === "undefined" ? null : document,
): TriggerOpenClawSendResult {
  if (!root) {
    return { ok: false, reason: "no_document", error: "Ingen dokumentyta tillgänglig." };
  }
  const button = findOpenClawSendButton(target, root);
  if (!button) {
    return { ok: false, reason: "not_found", error: "Hittar inte send-knappen." };
  }
  if (button.disabled) {
    return { ok: false, reason: "not_ready", error: "Send-knappen är inte klar än." };
  }
  button.click();
  return { ok: true };
}
