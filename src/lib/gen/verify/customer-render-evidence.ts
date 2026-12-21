import { createHash } from "node:crypto";
import { load } from "cheerio";
import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import {
  emailLiterals, normalizeTelephone, orderedPhoneLiterals, phoneLiterals, readCustomerContactOrder,
} from "@/lib/builder/customer-contact-order";
import { acceptedRegistryChoiceSchema, type AcceptedRegistryChoice } from "@/lib/openclaw/registry-choice";
import { readVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import { digestRegistryContent } from "@/lib/sajtmaskin-registry/customer-section";
import { FOCUS_POINT_MARKER, stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import { readFocusedIllustration } from "@/lib/gen/context/focused-illustration";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { MarketDataSource } from "./market-data-order";
import { assessCustomerMotion, createCustomerMotionPlan, mentionsCustomerMotionTarget, type CustomerMotionEvidence, type CustomerMotionPlan } from "./customer-motion-contract";
import { readRequestedMotionLibrary, type CustomerMotionLibraryEvidence } from "./customer-motion-library";
import type { SketchBuildReceiptV1 } from "./sketch-receipt";
import type {
  SketchRenderFunctionResult, SketchRenderOutcome, SketchRenderPartResult, SketchRenderReceiptV1,
} from "./sketch-render-receipt";

export type CustomerRenderCheck = {
  /** Named by the order. The browser also verifies affected routes from earlier evidence. */
  routes: string[];
  weekdays?: number[];
} & (
  | { kind: "preserved_opening_hours"; value?: never; replaces?: never; context?: never; requireMailto?: never }
  | {
      kind: "opening_hours" | "price" | "preserved_price" | "preserved_lead_time" |
        "preserved_contact" | "requested_contact" | "requested_text" | "requested_h1" | "accepted_registry_section";
      value: string;
      replaces?: string[];
      context?: string;
      requireMailto?: boolean;
      registryContentDigests?: string[];
    }
);

type CustomerOpeningHours = { value: string; weekdays?: number[] };

export type CustomerControlResult = "svg_curve" | "readable_status" | "svg_curve_and_status";
type CustomerControlOutcome = "changed" | "no_change" | "unobserved";
export type CustomerRenderControlEvidence = {
  route: string;
  pointer: CustomerControlOutcome;
  keyboardReducedMotion: CustomerControlOutcome;
};
type CustomerControlObservation = CustomerRenderControlEvidence & { label?: string };
export type CustomerRenderStatus = "passed" | "mismatch" | "unverified";
export type CustomerRenderBehavior = {
  kind: "motion" | "control" | "framer_motion" | "live_market_data" |
    "illustration_text" | "illustration_replacement" | "illustration_interaction";
  route: string | null;
  status: CustomerRenderStatus;
};

export type FocusedIllustrationRenderTarget = {
  anchor?: string;
  selector?: string;
  text: string;
  previousText?: string;
};

type FocusedIllustrationRenderPlan = {
  route: string | null;
  target?: FocusedIllustrationRenderTarget;
  replacement: boolean;
  interaction: boolean;
};

export type CustomerRenderPlan = {
  marketData?: MarketDataSource;
  checks: CustomerRenderCheck[];
  unsupported: boolean;
  knownRoutes?: readonly string[];
  motion?: CustomerMotionPlan;
  motionRouteUnverified?: boolean;
  motionLibrary?: "required" | "if_installed";
  controlRoute?: string;
  controlRouteUnverified?: boolean;
  controlOtherModesRequested?: boolean;
  controlOptionsUnverified?: boolean;
  controlLabels?: readonly string[];
  controlResult?: CustomerControlResult;
  focusedIllustration?: FocusedIllustrationRenderPlan;
};

export type CustomerRenderObservation = {
  route: string;
  viewport: "desktop" | "mobile";
  /** Indices into this run's plan. Customer text never leaves the browser evidence. */
  present: boolean[];
  openingHours: boolean;
  observedHours?: CustomerOpeningHours[];
  priceMatches?: number[];
  unobservedHoursChecks?: number[];
  unobservedContactChecks?: number[];
  unobservedFactChecks?: number[];
  illustration?: { requestedPresent: boolean; previousPresent: boolean };
};

export type CustomerRenderReceipt = {
  status: CustomerRenderStatus;
  checks: Array<{
    kind: CustomerRenderCheck["kind"];
    route: string;
    viewport: CustomerRenderObservation["viewport"];
    status: "present" | "missing" | "unobserved";
  }>;
  beforeRevision: string | null;
  motion?: CustomerMotionEvidence;
  control?: CustomerRenderControlEvidence;
  behaviors?: CustomerRenderBehavior[];
  routesWithOpeningHours: Array<Pick<CustomerRenderObservation, "route" | "viewport" | "observedHours">>;
};

type AcceptedRegistryRenderTarget = Pick<AcceptedRegistryChoice, "itemId" | "route"> & { contentDigests?: string[] };

/** A null target means the installation needs verification but its binding is stale or invalid. */
export function readAcceptedRegistryRenderTarget(input: {
  uiParts: unknown;
  versionId: string;
  filesRevision: string;
  planRevision: string | undefined;
  filesJson?: string;
}): AcceptedRegistryRenderTarget | null | undefined {
  const parts = readVersionRegistrySourceParts(input.uiParts, input.versionId);
  if (!parts.length) return undefined;
  if (!input.planRevision || parts.length !== 1) return null;
  const [part] = parts;
  if (part.origin !== "sajtmaskin" || part.kind !== "ui-recipe" ||
      (part.resultPlanRevision ?? part.planRevision) !== input.planRevision || part.filesRevision !== input.filesRevision) return null;
  const choice = acceptedRegistryChoiceSchema.safeParse({
    itemId: part.id, versionId: part.baseVersionId, filesRevision: part.baseFilesRevision,
    planRevision: part.planRevision, route: part.route, section: part.section, sourceRevision: part.sourceRevision,
  });
  if (!choice.success) return null;
  const { itemId, route } = choice.data;
  const contentDigests = part.contentDigests;
  if (!Array.isArray(contentDigests) || !contentDigests.length ||
      !contentDigests.every((hash): hash is string => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))) {
    // Historic menu receipts carry only the visitor-visible dish marker.
    return contentDigests === undefined && choice.data.section === "Meny" ? { itemId, route } : null;
  }
  const files = input.filesJson && parseStoredCodeFilesJson(input.filesJson);
  if (!files || typeof part.resultFile !== "string") return null;
  const byPath = new Map(files.map(({ path, content }) => [path, content]));
  const matchesDigest = (path: string, expected: unknown) => {
    const content = byPath.get(path);
    return content !== undefined && createHash("sha256").update(content).digest("hex") === expected;
  };
  const installed = part.installedFileDigests;
  if (!matchesDigest(part.resultFile, part.resultFileDigest) || !installed || typeof installed !== "object" ||
      Array.isArray(installed) || !Object.keys(installed).length ||
      !Object.entries(installed).every(([path, digest]) => matchesDigest(path, digest))) return null;
  return { itemId, route, contentDigests };
}

const HOURS = /(?<![\d:.])([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s*[-–—−]\s*([01]?\d|2[0-3])(?:[:.]([0-5]\d))?(?!\d|[:.]\d)/g;
const PRICE_UPDATE = /\bfrån\s+([\d .]+)\s*kr\s+till\s+([\d .]+)\s*kr\b/gi;
const PRICE = /(?<!\d)(\d+(?:[. ]\d{3})*)\s*kr\b/gi;
const HOURS_INTENT = /öppettid|opening hours|business hours/i;
const PRESERVED_HOURS = /(?:(?<![\p{L}\d])(?:behåll|bevara|lämna|rör inte|ändra inte|keep|retain|preserve|leave|do not change|don['’]t change)\b|oförändra|unchanged)/iu;
const HOURS_REFERENCE = /\b(?:tiderna|samma tider|the (?:same )?hours)\b/i;
const MAX_OBSERVED_OPENING_HOURS = 32;
const PRESERVE = /(?:\b(?:behåll|bevara|låt|rör inte|ändra inte|keep|retain|preserve|leave|do not change)\b|oförändra|unchanged)/i;
const TEXT_CHANGE = /ändra|uppdatera|byt|ersätt|lägg till|skriv|change|update|replace|add|write/i;
const CONTACT = /kontakt|e-?post|mejl|mail|contact/i;

function namedRoutes(prompt: string): string[] {
  return Array.from(new Set(Array.from(
    prompt.matchAll(/(?:^|[\s("'`])((?:\/[\p{L}\d][\p{L}\d/_-]*|\/)(?=[\s,."'`):;!?]|$))/gu),
    ([, path]) => path.replace(/\/$/, "") || "/",
  ))).slice(0, 7);
}

const HOME_ROUTE_QUALIFIER = /\b(?:på|on|at)\s+(?:startsidan|(?:the\s+)?home\s?page)\b/gi;
const CONTACT_ROUTE_QUALIFIER = /(?:^|\b(?:på|i|on|at|in)\s+)(?:kontaktsidan|(?:the\s+)?contact\s?page)\b/gi;
const HOME_PAGE_NAME = /^(?:startsidan|(?:the\s+)?home\s?page)$/i;
const CONTACT_PAGE_NAME = /^(?:kontaktsidan|(?:the\s+)?contact\s?page)$/i;
const PAGE_ROUTE_TOKEN = /startsidan|kontaktsidan|(?:the\s+)?(?:home\s?page|contact\s?page)|["'\x60]?(?:\/[\p{L}\d][\p{L}\d/_-]*|\/)["'\x60]?/u.source;
// Keep both page names attached to the same instruction in a page list.
const PAIRED_ROUTE_QUALIFIER = new RegExp(
  "(?:^|\\b(?:på|on|at)\\s+)(?:(?:både|bägge|both)\\s+)?(" + PAGE_ROUTE_TOKEN + ")" +
  "\\s+(?:och|and)\\s+(" + PAGE_ROUTE_TOKEN + ")(?=[\\s,.!?:;)]|$)", "giu",
);

function resolvedContactRoute(knownRoutes: readonly string[] | undefined): string | undefined {
  const candidates = knownRoutes?.filter((route) => /^\/(?:kontakt(?:-oss)?|contact(?:-us)?)$/i.test(route)) ?? [];
  return candidates.length === 1 ? candidates[0] : undefined;
}

function namedFactRouteScope(text: string, contactRoute: string | undefined) {
  const pageNames = Array.from(text.matchAll(PAIRED_ROUTE_QUALIFIER)).flatMap((match) => [match[1], match[2]]);
  const includesHome = text.search(HOME_ROUTE_QUALIFIER) >= 0 || /\bstartsidans\b/i.test(text) ||
    pageNames.some((name) => HOME_PAGE_NAME.test(name));
  const includesContact = text.trim().search(CONTACT_ROUTE_QUALIFIER) >= 0 ||
    pageNames.some((name) => CONTACT_PAGE_NAME.test(name));
  return {
    routes: Array.from(new Set([
      ...(includesHome ? ["/"] : []),
      ...namedRoutes(text),
      ...(includesContact && contactRoute ? [contactRoute] : []),
    ])),
    unresolvedContactPage: includesContact && !contactRoute,
  };
}

function withoutPriceRouteQualifiers(text: string): string {
  // Routing clauses constrain the evidence's path, not the visible service
  // name or the syntax connecting a previous price to its replacement.
  return text.replace(PAIRED_ROUTE_QUALIFIER, " ").replace(HOME_ROUTE_QUALIFIER, " ").replace(CONTACT_ROUTE_QUALIFIER, " ")
    .replace(/(?:^|\s+)(?:(?:på|i|on|at)\s+)?(?:\(\s*)?\/[\p{L}\d][\p{L}\d/_-]*(?=$|[\s,."'):;!?])\)?/giu, " ")
    .replace(/\s+(?:på|i|on|at)\s+\/(?=$|[\s,."'):;!?])/gi, " ");
}

function normalizedTime(match: RegExpMatchArray): string {
  return [match[1].padStart(2, "0"), match[2] ?? "00", match[3].padStart(2, "0"), match[4] ?? "00"].join(":");
}

const WEEKDAY = /(?<![\p{L}\d])(?:måndag(?:ar)?|mån|mondays?|mon|tisdag(?:ar)?|tis|tuesdays?|tues?|onsdag(?:ar)?|ons|wednesdays?|wed|torsdag(?:ar)?|tors?|thursdays?|thurs?|thu|fredag(?:ar)?|fre|fridays?|fri|lördag(?:ar)?|lör|saturdays?|sat|söndag(?:ar)?|sön|sundays?|sun|vardag(?:ar)?|weekdays?|helg(?:er)?|weekends?|alla dagar|every day)(?![\p{L}\d])/giu;

function weekdayNumbers(label: string): number[] {
  const name = label.toLowerCase();
  if (/^(?:mån|mon)/.test(name)) return [0];
  if (/^(?:tis|tue)/.test(name)) return [1];
  if (/^(?:ons|wed)/.test(name)) return [2];
  if (/^(?:tor|thu)/.test(name)) return [3];
  if (/^(?:fre|fri)/.test(name)) return [4];
  if (/^(?:lör|sat)/.test(name)) return [5];
  if (/^(?:sön|sun)/.test(name)) return [6];
  if (/^(?:var|weekday)/.test(name)) return [0, 1, 2, 3, 4];
  if (/^(?:hel|weekend)/.test(name)) return [5, 6];
  return [0, 1, 2, 3, 4, 5, 6];
}

function weekdayGroups(text: string): Array<{ start: number; end: number; weekdays: number[] }> {
  const groups: Array<{ start: number; end: number; weekdays: number[] }> = [];
  for (const match of text.matchAll(WEEKDAY)) {
    const weekdays = weekdayNumbers(match[0]);
    const end = match.index + match[0].length;
    const previous = groups.at(-1);
    const connector = previous ? text.slice(previous.end, match.index) : "";
    if (previous && weekdays.length === 1 && previous.weekdays.length === 1 &&
        /^(?:\.)?\s*(?:[-–—−]|till|to)\s*$/i.test(connector)) {
      const first = previous.weekdays[0];
      const distance = (weekdays[0] - first + 7) % 7;
      previous.weekdays = Array.from({ length: distance + 1 }, (_, index) => (first + index) % 7);
      previous.end = end;
    } else if (previous && /^(?:\.)?\s*(?:,|\/|och|and)\s*$/i.test(connector)) {
      previous.weekdays = Array.from(new Set([...previous.weekdays, ...weekdays]));
      previous.end = end;
    } else {
      groups.push({ start: match.index, end, weekdays });
    }
  }
  return groups;
}

function adjacentWeekdays(text: string, matchIndex: number): number[] | undefined {
  const prefix = text.slice(Math.max(0, matchIndex - 85), matchIndex);
  const latest = weekdayGroups(prefix).at(-1);
  // Only accept an adjacent schedule label. A weekday elsewhere in prose or
  // a different table row must not bind an otherwise unlabeled time.
  return latest && /^[\s:.,|]*(?:(?:kl\.?|klockan)\s*)?$/i.test(prefix.slice(latest.end))
    ? latest.weekdays : undefined;
}

function hourValuesOnPage(text: string): CustomerOpeningHours[] {
  return Array.from(text.matchAll(HOURS)).flatMap((match) => {
    const weekdays = adjacentWeekdays(text, match.index);
    const before = text.slice(Math.max(0, match.index - 85), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
    const hasScheduleContext = weekdays || HOURS_INTENT.test(before) || /\bkl[. ]/.test(before);
    return hasScheduleContext && !/^\s*(?:arbetsdag|dagar|veckor|minut|arbetsveck|år|kr\b)/i.test(after)
      ? [{ value: normalizedTime(match), weekdays }] : [];
  });
}

/** Historic summaries carry only route/viewport. Reject incomplete or malformed schedules. */
export function readObservedOpeningHours(input: unknown): CustomerOpeningHours[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > MAX_OBSERVED_OPENING_HOURS) return undefined;
  const result: CustomerOpeningHours[] = [];
  for (const entry of input) {
    const data = entry as { value?: unknown; weekdays?: unknown } | null;
    if (typeof data?.value !== "string" ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d:(?:[01]\d|2[0-3]):[0-5]\d$/.test(data.value)) return undefined;
    if (data.weekdays === undefined) {
      result.push({ value: data.value });
      continue;
    }
    if (!Array.isArray(data.weekdays) || !data.weekdays.length || data.weekdays.length > 7 ||
        !data.weekdays.every((day) => Number.isInteger(day) && day >= 0 && day < 7)) return undefined;
    result.push({ value: data.value, weekdays: data.weekdays });
  }
  return result;
}

const FACT_COMMAND_START = /^(?:ändra|byt|uppdatera|sätt|behåll|bevara|lämna|rör inte|låt|change|update|set|keep|retain|preserve|leave|do not change|don['’]t change)\b/i;
const FACT_SUBJECT_START = /^(?:öppettid|opening hours|business hours|pris(?:et|erna)?\b|(?:the\s+)?price\b)/i;
const HOURS_SUBJECT_START = /^(?:tiderna\b|öppettid|(?:the\s+)?(?:opening |business )?hours\b)/i;
const ADDITIVE_FACT_CONJUNCTION = /^(?:och|samt|and)$/i;

function splitFactCommands(sentence: string): string[] {
  const commands: string[] = [];
  let start = 0;
  // A conjunction or comma separates instructions only when a new command
  // follows. A path or weekday after "och" stays in the same instruction.
  const separators = /(?:,\s*|\s+)(och|samt|men|medan|däremot|samtidigt som|and|but|while|whereas|however)\b(?:,\s*|\s+)|,\s*/gi;
  for (const match of sentence.matchAll(separators)) {
    const nextStart = match.index + match[0].length;
    const tail = sentence.slice(nextStart);
    const conjunction = match[1];
    const additive = conjunction && ADDITIVE_FACT_CONJUNCTION.test(conjunction);
    const separateCommand = FACT_COMMAND_START.test(tail) ||
      (additive && FACT_SUBJECT_START.test(tail)) ||
      (conjunction && !additive && HOURS_SUBJECT_START.test(tail) && PRESERVED_HOURS.test(tail));
    if (!separateCommand) continue;
    commands.push(sentence.slice(start, match.index).trim());
    start = nextStart;
  }
  commands.push(sentence.slice(start).trim());
  return commands;
}

function independentlyScopedFactClauses(
  prompt: string, knownRoutes: readonly string[] | undefined,
): Array<{ text: string; routes: string[]; unresolvedContactPage: boolean }> {
  const contactRoute = resolvedContactRoute(knownRoutes);
  const scopeFor = (text: string) => namedFactRouteScope(text, contactRoute);
  const commandsBySentence = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).map(splitFactCommands);
  const changeCommands = commandsBySentence.flat().filter((command) =>
    !PRESERVED_HOURS.test(command) && !scopeFor(command).unresolvedContactPage);
  const sharedNamedRoutes = Array.from(new Set(changeCommands.filter((part) =>
    /(?:båda|bägge|both)\s+(?:uppgift|fakta|ändring|sidor|rutt|facts?|changes?|pages?|routes?)/i.test(part),
  ).flatMap((command) => scopeFor(command).routes)));
  const asksBothPages = changeCommands.some((command) =>
    /(?:båda|bägge|both)\s+(?:sidor|rutt|pages?|routes?)|på både.{0,80}(?:startsidan|hemsidan).{0,80}(?:sida|rutt)/i.test(command));
  const sharedRoutes = sharedNamedRoutes.length ? sharedNamedRoutes
    : asksBothPages && knownRoutes?.length === 2 ? Array.from(knownRoutes) : [];
  return commandsBySentence.flatMap((parts) => {
    const scopes = parts.map(scopeFor);
    const tailScope = scopes.at(-1);
    const lastCommand = parts.at(-1) ?? "";
    const coordinatedRoutes = parts.length > 1 && tailScope && tailScope.routes.length > 1 &&
      !tailScope.unresolvedContactPage && FACT_SUBJECT_START.test(lastCommand) &&
      !PRESERVED_HOURS.test(lastCommand) && scopes.slice(0, -1).every((scope) => scope.routes.length === 0)
      ? tailScope.routes : [];
    return parts.map((text, index) => {
      const { routes, unresolvedContactPage } = scopes[index];
      return {
        text, unresolvedContactPage,
        routes: routes.length || unresolvedContactPage ? routes : sharedRoutes.length ? sharedRoutes : coordinatedRoutes,
      };
    });
  });
}

const normalizedPrice = (text: string) => text.replace(/[^\d]/g, "");

const H1_INTENT = /huvudrubrik|\bh1\b|\b(?:main|primary) (?:heading|headline)\b/i;
const HEADING_TEXT_ORDER = /(?<![\p{L}\d])(?:sätt|byt|ändra|ersätt|använd|set|change|replace|use)\b|\b(?:exakt|exactly|should say|ska lyda)\b/iu;
const QUOTED_HEADING = /\b(?:till|to|med(?:\s+texten)?|with(?:\s+the\s+text)?|ska (?:lyda|vara)|should say)\s*(?:(?:exakt|exactly)\s+)?["“”«»]([^"“”«»]{1,160})["“”«»]/i;
const PRESERVED_PRICE = /(?<![\d.,])(\d+(?:[.\p{Zs}]\d{3})*)(?:[,.](\d{2}))?\s*(?:kr|kronor|sek)\b/giu;
const PRESERVED_LEAD_TIME = /(?<!\d)(\d+)(?:\s*(?:[-–—−]|till|to)\s*(\d+))?\s*(?:arbetsdag(?:ar)?|business days?)\b/gi;
const LEAD_TIME_ROLE = /(?<![\p{L}\d])(?:ledtid(?:en)?|leveranstid(?:en)?|svarstid(?:en)?|besked|lead time|turnaround|response time|delivery time)\b/iu;

type PreservedNumericKind = "preserved_price" | "preserved_lead_time";

function leadTimeValue(match: RegExpMatchArray): string {
  return [match[1], match[2]].filter(Boolean).join("–");
}

function preservationPriceRole(prefix: string): string | undefined {
  const role = /(?:priset? för|pris för|kostnaden för|(?:the\s+)?price (?:for|of))\s+([^,;!?.]{2,65})$/i.exec(
    withoutPriceRouteQualifiers(prefix).trim(),
  )?.[1];
  return role?.replace(/\s+(?:på|från|är|at|from|is)$/i, "").trim() || undefined;
}

function preservedPriceValue(match: RegExpMatchArray): string {
  const whole = normalizedPrice(match[1]);
  return match[2] && match[2] !== "00" ? whole + "." + match[2] : whole;
}

function numericFacts(kind: PreservedNumericKind, text: string): string[] {
  return kind === "preserved_price"
    ? Array.from(text.matchAll(PRESERVED_PRICE), preservedPriceValue)
    : Array.from(text.matchAll(PRESERVED_LEAD_TIME), leadTimeValue);
}

function normalizedHeading(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

function hasRole(block: string, role: string): boolean {
  const check = role.normalize("NFC").replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
  return new RegExp("(?<![\\p{L}\\d])" + check + "(?![\\p{L}\\d])", "iu").test(block.normalize("NFC"));
}

function preservedNumericStatus(
  kind: PreservedNumericKind, value: string, role: string | undefined,
  text: string, factBlocks: readonly string[] | undefined, textComplete: boolean,
): CustomerRenderReceipt["checks"][number]["status"] {
  if (role && factBlocks) {
    const roleValues = factBlocks.filter((block) => hasRole(block, role)).flatMap((block) => {
      const values = Array.from(new Set(numericFacts(kind, block)));
      return values.length === 1 ? values : [];
    });
    const values = Array.from(new Set(roleValues));
    if (values.length === 1) return values[0] === value ? "present" : "missing";
  }
  // An absent literal is an observed contradiction. A coincidental number
  // elsewhere on the page provides no evidence of the intended fact's role.
  return !textComplete || numericFacts(kind, text).includes(value) ? "unobserved" : "missing";
}

export function preservedContactLiterals(prompt: string, preserveEvidence: readonly string[] = []): string[] {
  // Newlines and sentence boundaries bind preservation to the email in that
  // instruction. Names such as tenn.example and times do not split a sentence.
  const clauses = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u);
  return Array.from(new Set([
    ...preserveEvidence.flatMap(emailLiterals),
    ...clauses.flatMap((clause) => PRESERVE.test(clause) ? emailLiterals(clause) : []),
  ])).slice(0, 6);
}

const CONTROL_CLAUSE_BOUNDARY = /[\n;!?]+|[.]\s+(?=\p{L})|\s+(?:och|and)\s+(?=(?:lägg|add|gör|make|bygg|build|skapa|create|inför|byt|utöka|behåll|bevara|keep|retain|preserve|ett filter|a filter)\b)/iu;
const FILTER_REQUEST = /(?<!\p{L})(?:(?:kategori|projekt|tjänste|pris|produkt|sök)?filter\p{L}*|filtrera[rs]?)(?!\p{L})/iu;
const QUOTED_CONTROL_LABEL = /["“«]([^"”»\n]{2,80})["”»]/g;
const CONTROL_MODE_NAME = /\b(?:filtervalen|filterlägena|valen|alternativen|kategorierna|lägena|flikarna|options)\s+(?:(?:ska\s+)?(?:heta|kallas|vara)|är|are|called)\s+/iu;
const FILTER_AIM = /^(?:att|to|visa|sortera|hitta|söka|välja|matcha|underlätta|hjälpa|de|varje)(?:\s|$)/iu;

const normalizeControlLabel = (label: string) => label.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

function readControlLabels(clause: string): string[] {
  const explicit = CONTROL_MODE_NAME.exec(clause);
  const filter = FILTER_REQUEST.exec(clause);
  const tail = filter ? clause.slice(filter.index + filter[0].length).trim() : "";
  const detail = /\b(med|för|efter|with|for|by)\s+(?:(alternativen|valen|kategorierna|lägena|flikarna|options|categories)\s*:?\s*)?(.+)$/iu.exec(tail);
  const quotedModes = filter && /(?:val|läge|alternativ)\p{L}*$/iu.test(filter[0]) && /^["“«]/u.test(tail);
  const source = explicit ? clause.slice(explicit.index + explicit[0].length)
    : quotedModes ? tail : detail?.[3] ?? "";
  if (!filter && !explicit) {
    return [...clause.matchAll(QUOTED_CONTROL_LABEL)].map(([, label]) => label!.trim());
  }
  const list = source.trim().replace(/[.?!]\s*$/, "")
    .replace(/\s+(?:som|that|which)\s+(?:byter|visar|filtrerar|ändrar|changes|shows|filters)\b.*$/iu, "")
    .replace(/\s+(?:på|on)\s+\/[\p{L}\d/_-]+$/iu, "");
  if (!list || FILTER_AIM.test(list)) return [];
  const quoted = [...list.matchAll(QUOTED_CONTROL_LABEL)].map(([, label]) => label!.trim());
  if (quoted.length && /^[\s,/]*(?:(?:och|samt|eller|and|or)[\s,/]*)*$/iu.test(list.replace(QUOTED_CONTROL_LABEL, ""))) return quoted;
  const labels = list.split(/\s*,\s*|\s*\/\s*|\s+(?:och|samt|eller|and|or)\s+/iu).map((label) =>
    label.trim().replace(/^["“«]|["”»]$/g, ""));
  const named = Boolean(detail?.[2] || (explicit && /\b(?:heta|kallas|called)\s*$/iu.test(explicit[0])));
  if ((!named && labels.length < 2) || labels.some((label) =>
    !/^[\p{L}\p{N}][\p{L}\p{N} &+_-]{1,79}$/u.test(label) || FILTER_AIM.test(label))) return [];
  return labels;
}

const EDIT_ILLUSTRATION_TEXT = uWordRegex(
  "(?:byt|ersätt|replace|change)\\s+(?:(?:den|det|the)\\s+)?(?:texten?|titeln?|rubriken?|trycket?|title|heading)|(?:i\\s*stället|instead)",
);
function readFocusedIllustrationRenderPlan(
  prompt: string, resolveFocusRoute: ((url: string) => string | null) | undefined,
  scopedRequest: string | undefined,
): FocusedIllustrationRenderPlan | undefined {
  const marker = prompt.indexOf(FOCUS_POINT_MARKER);
  if (marker < 0) return;
  const request = stripFocusPointAppendix(prompt);
  const appendix = prompt.slice(marker);
  const points = appendix.split(/^\s*- Punkt \d+:/m);
  const point = points.length === 2 ? points[1] : undefined;
  const readLine = (lines: string, field: string) =>
    lines.split(/\r?\n/).map((line) => line.trim().replace(/^- /, ""))
      .filter((line) => line.startsWith(field + ":")).map((line) => line.slice(field.length + 1).trim());
  const oneLine = (lines: string, field: string) => {
    const matches = readLine(lines, field);
    return matches.length === 1 ? matches[0] : undefined;
  };
  // The capture format can annotate the SVG ancestor even when the old
  // selector stopped at an ID on the clicked leaf.
  let svgSelector: string | undefined;
  const annotated = point && oneLine(point, "SVG-träff");
  if (annotated) {
    try {
      const { selector } = JSON.parse(annotated) ?? {};
      if (typeof selector === "string" && selector.length <= 400 && !/[\r\n]/.test(selector)) svgSelector = selector;
    } catch { /* Older or malformed marker metadata is not evidence. */ }
  }
  const legacySelector = point && oneLine(point, "CSS-selector");
  const clickedSvg = point && /^<svg>(?:\s|$)/i.test(oneLine(point, "DOM-träff") ?? "");
  const confirmedSvgMarker = `\n${FOCUS_POINT_MARKER}\n- CSS-selector: svg`;
  const focus = readFocusedIllustration(prompt) ??
    (svgSelector || clickedSvg ? readFocusedIllustration(request + confirmedSvgMarker) : undefined);
  if (!focus) return;
  const selector = svgSelector ?? (legacySelector && legacySelector.length <= 400 ? legacySelector : undefined);
  const anchor = /^#([a-z][\w-]{0,100})(?=[\s>+~.:\[]|$)/i.exec(selector ?? "")?.[1] ?? focus.anchor;
  const source = point && oneLine(points[0], "Källa");
  const finalUrls = point ? readLine(point, "Slutlig capture-URL") : [];
  const route = source && finalUrls.length <= 1 && !source.includes(" | ") && resolveFocusRoute?.(source) != null
    ? resolveFocusRoute(finalUrls[0] ?? source) : null;
  const literalChange = /["“”«'’]([^"“”»'’\n]{1,100})["“”»'’]\s+(?:till|to)\s+["“”«'’]([^"“”»'’\n]{1,100})["“”»'’]/iu.exec(request);
  const changeTargetsFocus = literalChange && [literalChange[1].trim(), literalChange[2].trim()].includes(focus.text ?? "");
  const text = changeTargetsFocus ? literalChange[2].trim() : focus.text;
  const explicitPrevious = changeTargetsFocus ? literalChange[1].trim() : undefined;
  const replacement = Boolean(text && (EDIT_ILLUSTRATION_TEXT.test(request) || explicitPrevious));
  const clickedPrevious = point && /^<text>(?:\s|$)/i.test(oneLine(point, "DOM-träff") ?? "")
    ? oneLine(point, "Träff-text") : undefined;
  const previous = explicitPrevious || clickedPrevious;
  const previousText = replacement && previous && previous.length <= 100 &&
    normalizeVisible(previous) !== normalizeVisible(text ?? "") ? previous : undefined;
  const scopedFocus = scopedRequest && focus.interactionRequested
    ? readFocusedIllustration(scopedRequest + confirmedSvgMarker) : undefined;
  return {
    route,
    ...(point && text && (selector || anchor) ? {
      target: { text, selector, anchor, previousText },
    } : {}),
    replacement,
    interaction: scopedFocus?.interactionRequested ?? focus.interactionRequested,
  };
}

export function createCustomerRenderPlan(params: {
  prompt: string;
  marketData?: MarketDataSource;
  preserveEvidence?: readonly string[];
  requestedEvidence?: readonly string[];
  acceptedRegistrySection?: AcceptedRegistryRenderTarget;
  isFollowUp: boolean;
  knownRoutes?: readonly string[];
  resolveFocusRoute?: (url: string) => string | null;
}): CustomerRenderPlan {
  const { preserveEvidence } = params;
  const prompt = stripFocusPointAppendix(params.prompt);
  const contactOrder = readCustomerContactOrder(prompt, params.requestedEvidence);
  // Keep the labels of one filter together, while separating a new order or
  // a preservation instruction introduced in the same sentence.
  const clauses = prompt.split(CONTROL_CLAUSE_BOUNDARY);
  const submitted = prompt.normalize("NFC");
  const evidenceClauses = (params.requestedEvidence ?? []).map((value) => value.normalize("NFC").trim())
    .filter((value) => value && submitted.includes(value)).flatMap((value) => value.split(CONTROL_CLAUSE_BOUNDARY));
  const controlClauses = clauses.filter((part) =>
    (!PRESERVE.test(part) || /^\s*låt\s+(?:\p{L}+\s+){1,6}(?:filtrera|växla)\b/iu.test(part)) &&
    !/\b(?:utan|ta bort|remove|disable|inte|inga?|inget|without|no)\s+(?:\p{L}+\s+){0,3}(?:filter|filtrera)\b/iu.test(part) &&
    /lägg|gör|bygg|skapa|inför|byt|utöka|låt|ska kunna|vill kunna|^\s*filtrera\b|add|build|create|make|change|update|^\s*(?:ett|a) filter\b/i.test(part) &&
    (FILTER_REQUEST.test(part) || /tabbar|\btabs\b|(?:byt|växl|toggle|switch).{0,80}(?:knapp|button|kontroll|control)|(?:knapp|button|kontroll|control).{0,100}(?:byt|växl|toggle|switch)/i.test(part)),
  );
  const otherClauses = clauses.filter((clause) => !controlClauses.includes(clause));
  const motion = createCustomerMotionPlan(otherClauses.join(" "));
  let focusedIllustration: FocusedIllustrationRenderPlan | undefined;
  if (params.isFollowUp && params.prompt !== prompt) {
    const illustrationClauses = motion
      ? otherClauses.filter((clause) => !createCustomerMotionPlan(clause)) : otherClauses;
    focusedIllustration = readFocusedIllustrationRenderPlan(params.prompt, params.resolveFocusRoute,
      illustrationClauses.length < clauses.length ? illustrationClauses.join(" ") : undefined);
  }
  const motionRoutes = motion ? namedRoutes(otherClauses.filter((clause) =>
    !PRESERVE.test(clause) && mentionsCustomerMotionTarget(clause, motion.target)).join(" ")) : [];
  if (motion && motionRoutes.length === 1) motion.route = motionRoutes[0]!;
  const motionRouteUnverified = motionRoutes.length > 1;
  const motionLibrary = motion && readRequestedMotionLibrary(prompt);
  const explicitModeClauses = controlClauses.length ? clauses.filter((part) => CONTROL_MODE_NAME.test(part)) : [];
  const controlRoutes = namedRoutes([...controlClauses, ...explicitModeClauses].join(" "));
  const orderLabels = controlClauses.length ? [
    ...evidenceClauses.filter((part) => CONTROL_MODE_NAME.test(part) ||
      (FILTER_REQUEST.test(part) && controlClauses.some((clause) => clause.normalize("NFC").includes(part)))),
    ...controlClauses, ...explicitModeClauses,
  ].flatMap(readControlLabels) : [];
  const controlLabels = orderLabels.filter((label, index) =>
    orderLabels.findIndex((other) => normalizeControlLabel(other) === normalizeControlLabel(label)) === index);
  const controlOptionsUnverified = controlClauses.some((part) => FILTER_REQUEST.test(part)) && !controlLabels.length;
  const controlOtherModesRequested = controlClauses.length > 1 || controlLabels.length > 1 ||
    (controlClauses.length > 0 && /(?<!\p{L})(?:återställ\p{L}*|reset\p{L}*|flera (?:filter)?lägen|\d+ (?:filter)?lägen|tre (?:filter)?lägen)(?!\p{L})/iu.test(prompt));
  const controlCurve = controlClauses.some((part) => /kurva|kurvan|kurvor|vågform|waveform|svg curve/i.test(part));
  const controlStatus = controlClauses.some((part) => /statusläge|statustext|läsbar(?:t)? status|readable status|status text/i.test(part));
  const controlResult = controlCurve && controlStatus ? "svg_curve_and_status"
    : controlCurve ? "svg_curve" : controlStatus ? "readable_status" : undefined;
  const checks: CustomerRenderCheck[] = params.acceptedRegistrySection ? [{
    kind: "accepted_registry_section",
    value: params.acceptedRegistrySection.itemId,
    routes: [params.acceptedRegistrySection.route],
    ...(params.acceptedRegistrySection.contentDigests && { registryContentDigests: params.acceptedRegistrySection.contentDigests }),
  }] : [];
  const factClauses = independentlyScopedFactClauses(prompt, params.knownRoutes);
  let unspecifiedExactFact = false;
  const unspecifiedH1Scopes: string[][] = [];
  for (const { text, routes, unresolvedContactPage } of factClauses) {
    if (H1_INTENT.test(text) && HEADING_TEXT_ORDER.test(text) && !PRESERVE.test(text)) {
      const value = QUOTED_HEADING.exec(text)?.[1]?.trim();
      if (value && (!unresolvedContactPage || routes.length)) checks.push({ kind: "requested_h1", value, routes });
      if (unresolvedContactPage) unspecifiedExactFact = true;
      else if (!value) unspecifiedH1Scopes.push(routes);
    }
    if (!PRESERVE.test(text)) continue;
    const retainedPrices = Array.from(text.matchAll(PRESERVED_PRICE));
    const retainedLeadTimes = Array.from(text.matchAll(PRESERVED_LEAD_TIME));
    if (unresolvedContactPage && (retainedPrices.length || retainedLeadTimes.length)) {
      unspecifiedExactFact = true;
      if (!routes.length) continue;
    }
    for (const match of retainedPrices) {
      checks.push({
        kind: "preserved_price", value: preservedPriceValue(match), routes,
        context: preservationPriceRole(text.slice(0, match.index)),
      });
    }
    for (const match of retainedLeadTimes) {
      checks.push({
        kind: "preserved_lead_time", value: leadTimeValue(match), routes,
        context: LEAD_TIME_ROLE.exec(text.slice(Math.max(0, match.index - 90), match.index))?.[0],
      });
    }
  }
  const exactHeadingChecks = checks.filter(({ kind }) => kind === "requested_h1");
  // A constraint such as "change only the heading" can describe an exact
  // instruction next to it without supplying its own replacement text.
  unspecifiedExactFact ||= unspecifiedH1Scopes.some((routes) =>
    !exactHeadingChecks.some((check) => routes.length === 0 || routes.every((route) => check.routes.includes(route))));
  const hoursClauses = factClauses.filter(({ text }) => HOURS_INTENT.test(text) && !PRESERVED_HOURS.test(text));
  let ambiguousHours = false;
  for (const { text, routes } of factClauses) {
    if (!PRESERVED_HOURS.test(text) || !(
      HOURS_INTENT.test(text) || (hoursClauses.length && HOURS_REFERENCE.test(text))
    )) continue;
    if (!routes.length) {
      ambiguousHours = true;
      continue;
    }
    const weekdays = Array.from(new Set(weekdayGroups(text).flatMap((group) => group.weekdays)));
    checks.push({ kind: "preserved_opening_hours", routes, ...(weekdays.length ? { weekdays } : {}) });
  }
  for (const { text: clause, routes } of hoursClauses) {
    const groups = weekdayGroups(clause);
    const switches = Array.from(clause.matchAll(/\b(?:till|to)\b/gi)).filter(({ index }) =>
      !groups.some((group) => group.start < index && index < group.end));
    // More than one independent change needs its own old/new weekday binding.
    // Taking everything after the first switch would attach unrelated ranges
    // to the last weekday in the clause and block a correct render.
    if (switches.length > 1) {
      ambiguousHours = true;
      continue;
    }
    const [switchWord] = switches;
    const old = switchWord ? clause.slice(0, switchWord.index) : "";
    const target = switchWord ? clause.slice(switchWord.index + switchWord[0].length) : clause;
    const oldGroups = weekdayGroups(old);
    const targetGroups = weekdayGroups(target);
    const oldValues = Array.from(old.matchAll(HOURS), (match) => ({
      value: normalizedTime(match),
      weekdays: adjacentWeekdays(old, match.index) ?? (oldGroups.length === 1 ? oldGroups[0].weekdays : undefined),
    }));
    for (const match of target.matchAll(HOURS)) {
      const value = normalizedTime(match);
      const weekdays = adjacentWeekdays(target, match.index) ?? (targetGroups.length === 1 ? targetGroups[0].weekdays
        : targetGroups.length === 0 && oldGroups.length === 1 ? oldGroups[0].weekdays : undefined);
      if (!weekdays && groups.length) {
        ambiguousHours = true;
        continue;
      }
      const relevantOld = oldValues.filter((previous) =>
        !previous.weekdays || !weekdays || previous.weekdays.some((day) => weekdays.includes(day)));
      if (relevantOld.length < oldValues.length) ambiguousHours = true;
      checks.push({ kind: "opening_hours", value, routes, weekdays,
        replaces: relevantOld.map((previous) => previous.value).filter((range) => range !== value) });
    }
  }
  for (const { text, routes } of factClauses) {
    const clause = withoutPriceRouteQualifiers(text);
    for (const match of clause.matchAll(PRICE_UPDATE)) {
      const [, old, target] = match;
      const prefix = clause.slice(Math.max(0, match.index - 100), match.index);
      const priceOf = /^(?:priset\s+(?:för|på)|(?:the\s+)?price\s+(?:of|for))\s+/i;
      const namedService = prefix.match(/(?:Ändra|Byt|Uppdatera|Change|Update)\s+([^.!?\n]{2,60})\s+$/i)?.[1] ??
        (priceOf.test(prefix.trim()) ? prefix : undefined);
      const context = namedService?.trim().replace(priceOf, "");
      if (!context) continue;
      const value = normalizedPrice(target);
      const replaced = normalizedPrice(old);
      checks.push({ kind: "price", value, context, routes, replaces: replaced === value ? [] : [replaced] });
    }
  }
  const contactRoute = resolvedContactRoute(params.knownRoutes);
  let unresolvedRequestedContactPage = false;
  for (const { address, source, requireMailto } of contactOrder.visible) {
    const { routes, unresolvedContactPage } = namedFactRouteScope(source, contactRoute);
    unresolvedRequestedContactPage ||= unresolvedContactPage;
    if (unresolvedContactPage && !routes.length) continue;
    checks.push({ kind: "requested_contact", value: address.toLowerCase(), routes, requireMailto });
  }
  for (const value of preservedContactLiterals(prompt, preserveEvidence)) {
    if (contactOrder.suppresses(value) || contactOrder.visible.some(({ address }) => address.toLowerCase() === value)) continue;
    const clause = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u)
      .find((part) => PRESERVE.test(part) && emailLiterals(part).includes(value));
    checks.push({ kind: "preserved_contact", value, routes: clause ? namedRoutes(clause) : [] });
  }
  for (const clause of otherClauses) {
    if (!TEXT_CHANGE.test(clause) || HOURS_INTENT.test(clause) || H1_INTENT.test(clause)) continue;
    const matches = Array.from(clause.matchAll(/["“”«»]([^"“”«»]{3,110})["“”«»]/g));
    const last = matches.at(-1)?.[1]?.trim();
    // Only a quoted replacement target, never a quoted old heading or a route name.
    if (!last || !/\b(?:till|to|med|with|skriv|write|lägg till|add)\s*["“«]/i.test(clause) ||
        (focusedIllustration?.target?.text === last) || emailLiterals(last).length > 0) continue;
    checks.push({ kind: "requested_text", value: last, routes: namedRoutes(clause) });
  }
  const unsupported = unresolvedRequestedContactPage || unspecifiedExactFact ||
    factClauses.some(({ unresolvedContactPage }) => unresolvedContactPage) || ambiguousHours ||
    (hoursClauses.length > 0 && !checks.some(({ kind }) => kind === "opening_hours")) ||
    ((preserveEvidence?.length || (PRESERVE.test(prompt) && CONTACT.test(prompt))) && checks.length === 0) ||
    (params.isFollowUp && Boolean(prompt.trim()) && checks.length === 0 && !motion && !controlClauses.length && !focusedIllustration);
  return { checks: checks.slice(0, 8), unsupported: Boolean(unsupported || checks.length > 8), knownRoutes: params.knownRoutes, motion,
    ...(params.marketData && { marketData: params.marketData }),
    ...(focusedIllustration && { focusedIllustration }),
    ...(motionRouteUnverified ? { motionRouteUnverified } : {}),
    ...(motionLibrary ? { motionLibrary } : {}),
    ...(controlClauses.length ? { controlRoute: controlRoutes.length === 1 ? controlRoutes[0] : "/" } : {}),
    ...(controlRoutes.length > 1 ? { controlRouteUnverified: true } : {}),
    ...(controlOtherModesRequested ? { controlOtherModesRequested } : {}),
    ...(controlOptionsUnverified ? { controlOptionsUnverified } : {}),
    ...(controlLabels.length ? { controlLabels } : {}),
    ...(controlResult ? { controlResult } : {}) };
}

const normalizeVisible = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export function observeCustomerRender(
  plan: CustomerRenderPlan,
  target: Pick<CustomerRenderObservation, "route" | "viewport">,
  visible: {
    text: string; mailLinks: string[]; visiblyLinkedAddresses?: string[];
    primaryHeadings?: string[]; factBlocks?: string[]; textComplete?: boolean;
    nonEmptyRegistrySections?: string[];
    registryContent?: ReadonlyArray<{ id: string; values: string[] }>;
  },
): CustomerRenderObservation {
  const text = normalizeVisible(visible.text);
  const hours = hourValuesOnPage(text);
  const prices = Array.from(text.matchAll(PRICE));
  const priceMatches: number[] = [];
  const unobservedHoursChecks: number[] = [];
  const unobservedContactChecks: number[] = [];
  const unobservedFactChecks: number[] = [];
  const displayedAddresses = new Set(emailLiterals(text));
  const visiblyLinkedAddresses = new Set(emailLiterals((visible.visiblyLinkedAddresses ?? []).join(" ")));
  // A contact can appear under a generic "E-post" label. An invisible mailto
  // or an address only in script/metadata must not satisfy the visible check.
  const contacts = new Set(emailLiterals([text, ...visible.mailLinks].join(" ")));
  return {
    ...target,
    openingHours: hours.length > 0,
    observedHours: readObservedOpeningHours(hours),
    priceMatches,
    unobservedHoursChecks,
    unobservedContactChecks,
    unobservedFactChecks,
    present: plan.checks.map((check, index) => {
      const { kind, value, replaces, context, weekdays, requireMailto } = check;
      if (kind === "preserved_opening_hours") return false;
      if (kind === "accepted_registry_section") {
        if (check.registryContentDigests) {
          if (!visible.registryContent || visible.textComplete === false) {
            unobservedFactChecks.push(index);
            return false;
          }
          const matching = visible.registryContent.filter(({ id }) => id === value);
          const rendered = matching[0]?.values.map(digestRegistryContent);
          const expected = check.registryContentDigests;
          return matching.length === 1 && rendered?.length === expected.length &&
            expected.every((digest, offset) => rendered[offset] === digest);
        }
        const present = visible.nonEmptyRegistrySections?.includes(value) === true;
        if (!present && (!visible.nonEmptyRegistrySections || visible.textComplete === false)) {
          unobservedFactChecks.push(index);
        }
        return present;
      }
      if (kind === "requested_h1") {
        const headings = visible.primaryHeadings?.map(normalizedHeading).filter(Boolean);
        if (!headings || visible.textComplete === false) {
          unobservedFactChecks.push(index);
          return false;
        }
        const found = headings.includes(normalizedHeading(value));
        if (found && headings.length > 1) unobservedFactChecks.push(index);
        return found && headings.length === 1;
      }
      if (kind === "preserved_price" || kind === "preserved_lead_time") {
        const status = preservedNumericStatus(kind, value, context, text, visible.factBlocks, visible.textComplete !== false);
        if (status === "unobserved") unobservedFactChecks.push(index);
        return status === "present";
      }
      if (kind === "requested_contact") {
        if (!displayedAddresses.has(value)) return false;
        if (!requireMailto) return true;
        if (!visible.visiblyLinkedAddresses) unobservedContactChecks.push(index);
        return visiblyLinkedAddresses.has(value);
      }
      if (kind === "opening_hours" && weekdays) {
        const observedDays = weekdays.map((day) => hours.filter((entry) => entry.weekdays?.includes(day)).map(({ value }) => value));
        const contradicted = observedDays.some((ranges) => ranges.length &&
          (!ranges.includes(value) || replaces?.some((old) => ranges.includes(old))));
        if (contradicted) return false;
        if (observedDays.some((ranges) => ranges.length === 0)) {
          unobservedHoursChecks.push(index);
          return false;
        }
        return true;
      }
      if (kind === "opening_hours" || kind === "price") {
        const rendered = kind === "opening_hours" ? hours.map(({ value }) => value) : prices.filter((match) => context &&
          text.slice(Math.max(0, match.index - 110), match.index + 60).includes(normalizeVisible(context)),
        ).map(([, price]) => normalizedPrice(price));
        const current = rendered.includes(value);
        const stale = replaces?.some((old) => rendered.includes(old));
        if (kind === "price" && rendered.length > 0) priceMatches.push(index);
        return current && !stale;
      }
      return kind === "preserved_contact" ? contacts.has(value) : text.includes(normalizeVisible(value));
    }),
  };
}

function comparePreservedHours(
  before: CustomerOpeningHours[] | undefined, after: CustomerOpeningHours[] | undefined,
  weekdays: number[] | undefined,
): CustomerRenderReceipt["checks"][number]["status"] {
  if (!before?.length || !after?.length) return "unobserved";
  const values = (hours: CustomerOpeningHours[], bucket: number | "unspecified") =>
    Array.from(new Set(hours.filter((entry) => bucket === "unspecified" ? !entry.weekdays
      : entry.weekdays?.includes(bucket)).map(({ value }) => value))).sort().join(",");
  const buckets = weekdays ?? [0, 1, 2, 3, 4, 5, 6, "unspecified" as const];
  if (!weekdays && Boolean(values(before, "unspecified")) !== Boolean(values(after, "unspecified"))) {
    return "unobserved";
  }
  let missingDayCoverage = false;
  for (const bucket of buckets) {
    const earlier = values(before, bucket);
    const current = values(after, bucket);
    if (weekdays && (!earlier || !current)) missingDayCoverage = true;
    else if (earlier !== current) return "missing";
  }
  return missingDayCoverage ? "unobserved" : "present";
}

export function assessCustomerRender(params: {
  plan: CustomerRenderPlan;
  observations: readonly CustomerRenderObservation[];
  startRoute: string;
  motion?: CustomerMotionEvidence;
  motionLibrary?: CustomerMotionLibraryEvidence;
  control?: CustomerControlObservation | null;
  mobileControl?: CustomerControlObservation | null;
  before?: Pick<CustomerRenderReceipt, "routesWithOpeningHours"> & { filesRevision: string };
}): CustomerRenderReceipt {
  const checks: CustomerRenderReceipt["checks"] = [];
  const find = (route: string, viewport: CustomerRenderObservation["viewport"]) =>
    params.observations.find((observation) => observation.route === route && observation.viewport === viewport);
  const routesWithOpeningHours = params.observations.filter((row) => row.openingHours)
    .map(({ route, viewport, observedHours }) => ({ route, viewport, ...(observedHours ? { observedHours } : {}) }));
  params.plan.checks.forEach((check, index) => {
    const routes = new Set(check.routes);
    if (check.kind === "preserved_opening_hours") {
      for (const route of routes) {
        for (const viewport of ["desktop", "mobile"] as const) {
          const earlier = params.before?.routesWithOpeningHours.find((row) => row.route === route && row.viewport === viewport);
          const latest = find(route, viewport);
          checks.push({ kind: check.kind, route, viewport, status: comparePreservedHours(
            earlier?.observedHours, latest?.observedHours, check.weekdays,
          ) });
        }
      }
      return;
    }
    if (!routes.size && check.kind === "opening_hours") {
      for (const row of params.before?.routesWithOpeningHours ?? []) routes.add(row.route);
      // A linked subpage still showing an old schedule is affected even when
      // the previous version predates render receipts.
      for (const row of routesWithOpeningHours) routes.add(row.route);
    }
    if (!routes.size && check.kind === "price") {
      // Opening hours are independent of a named service's price. An implicit
      // price route needs a concrete route-local old/new value for that service.
      for (const row of params.observations) {
        if (row.priceMatches?.includes(index)) routes.add(row.route);
      }
      if (!routes.size) {
        for (const viewport of ["desktop", "mobile"] as const) {
          checks.push({ kind: check.kind, route: params.startRoute, viewport, status: "unobserved" });
        }
        return;
      }
    }
    if (!routes.size && (check.kind === "preserved_contact" || check.kind === "requested_contact" ||
        check.kind === "preserved_price" || check.kind === "preserved_lead_time")) {
      // Unscoped requirements can be proven on a relevant route in each
      // viewport; a missing claim needs observations of the whole known site.
      for (const viewport of ["desktop", "mobile"] as const) {
        const hit = params.observations.find((row) => row.viewport === viewport && row.present[index]);
        const complete = Boolean(params.plan.knownRoutes?.length &&
          params.plan.knownRoutes.every((route) => {
            const row = find(route, viewport);
            return row && !row.unobservedContactChecks?.includes(index) && !row.unobservedFactChecks?.includes(index);
          }));
        checks.push({ kind: check.kind, route: hit?.route ?? params.startRoute, viewport,
          status: hit ? "present" : complete ? "missing" : "unobserved" });
      }
      return;
    }
    if (!routes.size) routes.add(params.startRoute);
    for (const route of routes) {
      for (const viewport of ["desktop", "mobile"] as const) {
        const row = find(route, viewport);
        checks.push({ kind: check.kind, route, viewport,
          status: !row || row.unobservedHoursChecks?.includes(index) || row.unobservedContactChecks?.includes(index) || row.unobservedFactChecks?.includes(index) ? "unobserved" : row.present[index] ? "present" : "missing" });
      }
    }
  });
  const globalFact = params.plan.checks.some(({ kind, routes }) =>
    (kind === "opening_hours" || kind === "price") && routes.length === 0);
  const knownRouteMissing = globalFact && params.plan.knownRoutes?.some((route) =>
    !find(route, "desktop") || !find(route, "mobile"));
  const behaviors: CustomerRenderBehavior[] = [];
  if (params.plan.marketData) behaviors.push({ kind: "live_market_data", route: null, status: "unverified" });
  const illustration = params.plan.focusedIllustration;
  if (illustration) {
    const { route, target } = illustration;
    const observed = route && target
      ? (["desktop", "mobile"] as const).map((viewport) => find(route, viewport)?.illustration)
      : [];
    const status = (matches: (row: NonNullable<CustomerRenderObservation["illustration"]>) => boolean) =>
      observed.some((row) => row && !matches(row)) ? "mismatch"
        : !observed.length || observed.some((row) => !row) ? "unverified" : "passed";
    behaviors.push({ kind: "illustration_text", route, status: status((row) => row.requestedPresent) });
    if (illustration.replacement) {
      behaviors.push({ kind: "illustration_replacement", route,
        status: target?.previousText ? status((row) => !row.previousPresent) : "unverified" });
    }
    if (illustration.interaction) behaviors.push({ kind: "illustration_interaction", route, status: "unverified" });
  }
  if (params.plan.motion) {
    behaviors.push({ kind: "motion", route: params.plan.motion.route,
      status: params.plan.motionRouteUnverified ? "unverified" : assessCustomerMotion(params.plan.motion, params.motion) });
    if (params.plan.motionLibrary && params.motionLibrary !== "not_required") {
      const sourceStatus = params.motionLibrary;
      const hoverObserved = params.motion?.target === params.plan.motion.target &&
        params.motion.route === params.plan.motion.route && params.motion.hover === "observed";
      const status = params.plan.motionRouteUnverified ? "unverified"
        : sourceStatus === "mismatch" ? "mismatch" : sourceStatus === "passed" && hoverObserved ? "passed" : "unverified";
      behaviors.push({ kind: "framer_motion", route: params.plan.motion.route, status });
    }
  }
  const controlRoute = params.plan.controlRoute;
  const { controlLabels, controlOptionsUnverified, controlRouteUnverified } = params.plan;
  const eligible = !controlRouteUnverified && !controlOptionsUnverified;
  const control = controlRoute ? normalizeControlEvidence(eligible ? params.control : undefined, controlRoute, controlLabels) : undefined;
  if (control) {
    const observed = [control];
    if (params.mobileControl !== undefined) observed.push(normalizeControlEvidence(eligible ? params.mobileControl : undefined, control.route, controlLabels));
    const outcomes = observed.flatMap(({ pointer, keyboardReducedMotion }) => [pointer, keyboardReducedMotion]);
    const status = outcomes.includes("no_change") ? "mismatch" :
      outcomes.includes("unobserved") || params.plan.controlOtherModesRequested ? "unverified" : "passed";
    behaviors.push({ kind: "control", route: control.route, status });
  }
  const status = behaviors.some(({ status }) => status === "mismatch") || checks.some(({ status }) => status === "missing") ? "mismatch"
    : behaviors.some(({ status }) => status === "unverified") || knownRouteMissing || params.plan.unsupported ||
      (checks.length === 0 && behaviors.length === 0) || checks.some(({ status }) => status === "unobserved")
      ? "unverified" : "passed";
  return { status, checks, beforeRevision: params.before?.filesRevision ?? null,
    ...(params.motion ? { motion: params.motion } : {}), ...(control ? { control } : {}),
    ...(behaviors.length ? { behaviors } : {}), routesWithOpeningHours };
}

function normalizeControlEvidence(
  evidence: CustomerControlObservation | null | undefined, route: string, labels: readonly string[] | undefined,
): CustomerRenderControlEvidence {
  const observedLabel = evidence?.label && normalizeControlLabel(evidence.label);
  return evidence?.route === route && (!labels?.length || (observedLabel && labels.some((label) => normalizeControlLabel(label) === observedLabel)))
    ? { route, pointer: evidence.pointer, keyboardReducedMotion: evidence.keyboardReducedMotion }
    : { route, pointer: "unobserved", keyboardReducedMotion: "unobserved" };
}

export function requiredContactLiterals(prompt: string): string[] {
  const order = readCustomerContactOrder(prompt);
  return Array.from(new Set([
    ...preservedContactLiterals(prompt).filter((address) => !order.suppresses(address)),
    ...order.visible.map(({ address }) => address.toLowerCase()),
    ...orderedPhoneLiterals(prompt),
  ]));
}

function telephoneLinks(path: string, content: string): Set<string> {
  const links = new Set<string>();
  if (!/tel:/i.test(content)) return links;
  const record = (href: string | undefined) => {
    const target = href?.trim();
    if (target && /^tel:/i.test(target)) links.add(normalizeTelephone(target.slice(4)));
  };
  if (/\.html?$/i.test(path)) {
    const page = load(content);
    page("a[href], area[href]").each((_, node) => record(page(node).attr("href")));
  } else if (/\.[cm]?[jt]sx?$/i.test(path)) {
    const source = createTsxSourceFile(path, content);
    const visit = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          /^(?:a|area|Link)$/.test(node.tagName.getText(source))) {
        // A later explicit href wins. A subsequent spread may override it.
        const attribute = node.attributes.properties.findLast((property) =>
          ts.isJsxSpreadAttribute(property) || property.name.getText(source) === "href",
        );
        if (attribute && ts.isJsxAttribute(attribute) && attribute.initializer) {
          const value = ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : attribute.initializer;
          if (value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))) record(value.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return links;
}

export function customerContactRegressed(
  prompt: string,
  before: readonly { path: string; content: string }[],
  after: readonly { path: string; content: string }[],
): boolean {
  const protectedContacts = requiredContactLiterals(prompt);
  if (!protectedContacts.length) return false;
  const protectedEmails = protectedContacts.filter((value) => value.includes("@"));
  const protectedPhones = protectedContacts.filter((value) => !value.includes("@")).map(normalizeTelephone);
  const afterByPath = new Map(after.map((file) => [file.path, file.content]));
  return before.some((file) => {
    const updated = afterByPath.get(file.path) ?? "";
    const previous = emailLiterals(file.content);
    const current = new Set(emailLiterals(updated));
    // A fixer should never delete this customer's contact while repairing a
    // different defect. Preserve its individual file placements.
    if (protectedEmails.some((email) => previous.includes(email) && !current.has(email))) return true;
    if (!protectedPhones.length) return false;
    const beforePhones = new Set(phoneLiterals(file.content).map(normalizeTelephone));
    const afterPhones = new Set(phoneLiterals(updated).map(normalizeTelephone));
    const beforeLinks = telephoneLinks(file.path, file.content);
    const afterLinks = beforeLinks.size ? telephoneLinks(file.path, updated) : beforeLinks;
    return protectedPhones.some((phone) =>
      (beforePhones.has(phone) && !afterPhones.has(phone)) ||
      (beforeLinks.has(phone) && !afterLinks.has(phone)),
    );
  });
}

// ── Sketch parts in the rendered page (Leverans 4 §5 B) ─────────────────────
//
// Kept apart from the customer-order checks above on purpose: a missing sketch
// part is reported in the sketch receipt and never turns `CustomerRenderReceipt`
// into a mismatch, so it neither blocks the version nor asks for a repair.

/** At most this many parts are looked for in one run; the rest stay unverified. */
export const MAX_SKETCH_RENDER_PARTS = 40;

export type SketchRenderTarget = {
  /** The part id: `data-sajtmaskin-part` in the built site. */
  id: string;
  /** The page the sketch put the part on; a site-wide part (`*`) is looked for on the start page. */
  route: string;
  /** The library item, looked for only when the code does not carry the part's own marker. */
  item: string | null;
  /**
   * Its own marker is the only evidence, and without it the part is not
   * known: the code check was not sure of it, or its library item builds
   * another part too (the browser keeps one answer per item). Absent leaves
   * it unverified, never missing, and its item is never read.
   */
  unsure?: true;
  /** A part the visitor opens (a dialog): not laid out until opened, so not shown is unverified. */
  opens?: true;
  /**
   * What the part must show to count as delivered, from the clicked function
   * it builds (`SKETCH_PART_CONTENT`). `images`: at least one laid-out image
   * inside a button or link, the thumbnail a visitor opens.
   */
  content?: SketchPartContent;
};

export type SketchPartContent = "images" | "gallery" | "contact";

/**
 * Clicked functions that are not delivered by their frame alone. Pilot 2
 * (2026-12-14): the gallery's section rendered with «Inga bilder har
 * publicerats ännu» and read as present.
 */
export const SKETCH_PART_CONTENT: Readonly<Record<string, SketchPartContent>> = {
  "gallery-lightbox": "images",
};

export type SketchRenderPlan = { parts: SketchRenderTarget[]; routes: string[] };

/** `shown`: an element takes up room on the page; `hidden`: it is in the page but not laid out. */
export type SketchRenderSeen = "shown" | "hidden";

export type SketchRenderObservation = {
  route: string;
  viewport: "desktop" | "mobile";
  /** Part id → what the page has of it. An absent id is not in the page. */
  parts: Record<string, SketchRenderSeen>;
  /** Library item → the same, for a part whose own marker is not in the code. */
  items: Record<string, SketchRenderSeen>;
  /** Site routes the page links to. Read for reachability from the start page. */
  links: string[];
  /** Parts with a `content` need whose laid-out marker element shows none of it. */
  empty?: string[];
  /** Gallery parts with at least one visible engine placeholder. */
  placeholders?: string[];
};

function sketchRoute(route: string): string {
  if (route === "*") return "/";
  return route.replace(/\/+$/, "") || "/";
}

/**
 * What the browser looks for: every confirmed part that is built in this
 * build (a deferred part is the receipt's own story), on the page the sketch
 * put it on. Undefined when there is nothing to look for.
 */
export function createSketchRenderPlan(receipt: SketchBuildReceiptV1 | null | undefined): SketchRenderPlan | undefined {
  if (!receipt) return undefined;
  // Counted over every part, as the code check does (`sketch-parts.ts`): a deferred part's item is still its own.
  const itemCounts = new Map<string, number>();
  for (const { item } of receipt.parts) if (item) itemCounts.set(item, (itemCounts.get(item) ?? 0) + 1);
  const parts = receipt.parts
    .filter((part) => part.use !== "deferred" && /^p\d{1,4}$/.test(part.id))
    .slice(0, MAX_SKETCH_RENDER_PARTS)
    .map((part): SketchRenderTarget => {
      const unsure = part.static !== "marked" &&
        (part.use === "unverified" || (part.item !== null && (itemCounts.get(part.item) ?? 0) > 1));
      const content = (part.dossierId ? SKETCH_PART_CONTENT[part.dossierId] : undefined) ?? part.content;
      return {
        id: part.id,
        route: sketchRoute(part.route),
        // A marked part answers only for itself; the item stands in when the marker was lost (contract risk 2),
        // but only for a part it can stand in for alone (R1 on #2263, B2 on #2281).
        item: part.static === "marked" || unsure ? null : part.item,
        ...(unsure && { unsure: true as const }),
        ...(part.kind === "modal" && { opens: true as const }),
        ...(content && { content }),
      };
    });
  if (!parts.length) return undefined;
  return { parts, routes: Array.from(new Set(parts.map(({ route }) => route))) };
}

function seenIn(target: SketchRenderTarget, observation: SketchRenderObservation | undefined): SketchRenderOutcome {
  if (!observation) return "unverified";
  const seen = observation.parts[target.id] ?? (target.item ? observation.items[target.item] : undefined);
  // A frame without the content its function needs is not the function (pilot 2: an empty gallery).
  if (seen === "shown" && target.content && observation.empty?.includes(target.id)) return "present_empty";
  if (seen === "shown" && observation.placeholders?.includes(target.id)) return "present_placeholder";
  if (seen === "shown") return "present";
  // A closed dialog is how a working one looks before the visitor opens it.
  if (target.opens) return "unverified";
  if (seen === "hidden") return "present_hidden";
  return target.unsure ? "unverified" : "missing";
}

function bothViewports(desktop: SketchRenderOutcome, mobile: SketchRenderOutcome): SketchRenderOutcome {
  const read = [desktop, mobile].filter((outcome) => outcome !== "unverified");
  if (!read.length) return "unverified";
  if (read.every((outcome) => outcome === "present")) return "present";
  if (read.every((outcome) => outcome === "missing")) return "missing";
  if (read.includes("present_empty")) return "present_empty";
  if (read.includes("present_placeholder")) return "present_placeholder";
  return "present_hidden";
}

/**
 * Each part on desktop and mobile, and whether its page is linked from the
 * start page. A part laid out on every viewport read is `present`; one that is
 * in the page but not laid out, laid out on one viewport only, or on a page the
 * start page does not link to is `present_hidden`; laid out without the
 * content its function needs on a viewport read is `present_empty`; absent wherever read is
 * `missing`; a page that was not read leaves it `unverified`, as does an
 * absent part the code check was not sure of and a dialog not shown. Pure.
 */
export function assessSketchRender(input: {
  plan: SketchRenderPlan;
  observations: readonly SketchRenderObservation[];
}): SketchRenderPartResult[] {
  const at = (route: string, viewport: SketchRenderObservation["viewport"]) =>
    input.observations.find((observation) => observation.route === route && observation.viewport === viewport);
  const start = input.observations.filter(({ route }) => route === "/");
  const linked = start.length ? new Set(start.flatMap(({ links }) => links.map(sketchRoute))) : null;
  return input.plan.parts.map((target) => {
    const desktop = seenIn(target, at(target.route, "desktop"));
    const mobile = seenIn(target, at(target.route, "mobile"));
    const reachable = target.route === "/" ? true : linked ? linked.has(target.route) : null;
    const seen = bothViewports(desktop, mobile);
    return {
      id: target.id,
      render: seen === "present" && reachable === false ? "present_hidden" : seen,
      desktop,
      mobile,
      reachable,
    };
  });
}

/**
 * A clicked function in the rendered site. No page reaches its component
 * (`file_only`, `missing` in the static receipt): no rendered page can show
 * it, so it is `missing` whether or not the file exists. Otherwise the
 * function's own sketch part is its evidence (`dossierId` on the receipt
 * part); without one the browser has nothing of the function to look for and
 * it stays `unverified`, never delivered. `needsSetup` comes from the caller.
 */
function sketchRenderFunction(
  fn: SketchBuildReceiptV1["functions"][number],
  receipt: SketchBuildReceiptV1,
  parts: ReadonlyMap<string, SketchRenderPartResult> | null,
  needsSetup: boolean,
): SketchRenderFunctionResult {
  if (fn.use === "file_only" || fn.use === "missing") return { id: fn.id, render: "missing", needsSetup };
  const own = parts
    ? receipt.parts.flatMap((part) => (part.dossierId === fn.id && parts.get(part.id) ? [parts.get(part.id)!] : []))
    : [];
  const render: SketchRenderOutcome = own.some(({ render }) => render === "present_placeholder") ? "present_placeholder"
    : own.some(({ render }) => render === "present") ? "present"
    : own.some(({ render }) => render === "present_empty") ? "present_empty"
    : own.some(({ render }) => render === "present_hidden") ? "present_hidden"
    : "unverified";
  return { id: fn.id, render, needsSetup };
}

/**
 * The rendered receipt for one version and files revision. `parts` null means
 * the browser did not read the site (our own failure or a skipped run): every
 * row is then unverified, except a function no page uses, which is missing
 * on any rendered page. Pure.
 */
export function buildSketchRenderReceipt(input: {
  versionId: string;
  filesRevision: string;
  receipt: SketchBuildReceiptV1;
  parts: readonly SketchRenderPartResult[] | null;
  reason?: string | null;
  needsSetup: (functionId: string) => boolean;
}): SketchRenderReceiptV1 {
  const checked = input.parts !== null;
  const plan = createSketchRenderPlan(input.receipt);
  const byId = checked ? new Map(input.parts!.map((part) => [part.id, part])) : null;
  const parts: SketchRenderPartResult[] = (plan?.parts ?? []).map(({ id }) => byId?.get(id) ??
    { id, render: "unverified", desktop: "unverified", mobile: "unverified", reachable: null });
  return {
    v: 1,
    versionId: input.versionId,
    filesRevision: input.filesRevision,
    checked,
    reason: checked ? null : input.reason ?? "not_run",
    parts,
    functions: input.receipt.functions.map((fn) =>
      sketchRenderFunction(fn, input.receipt, byId, input.needsSetup(fn.id))),
  };
}
