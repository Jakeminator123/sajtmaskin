import { load } from "cheerio";
import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import {
  emailLiterals, normalizeTelephone, orderedPhoneLiterals, phoneLiterals, readCustomerContactOrder,
} from "@/lib/builder/customer-contact-order";
import { acceptedRegistryChoiceSchema, type AcceptedRegistryChoice } from "@/lib/openclaw/registry-choice";
import { readVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { assessCustomerMotion, createCustomerMotionPlan, type CustomerMotionEvidence, type CustomerMotionPlan } from "./customer-motion-contract";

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
    }
);

type CustomerOpeningHours = { value: string; weekdays?: number[] };

export type CustomerControlResult = "svg_curve" | "readable_status" | "svg_curve_and_status";

export type CustomerRenderPlan = {
  checks: CustomerRenderCheck[];
  unsupported: boolean;
  knownRoutes?: readonly string[];
  motion?: CustomerMotionPlan;
  controlRoute?: string;
  controlLabels?: readonly string[];
  controlResult?: CustomerControlResult;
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
};

export type CustomerRenderReceipt = {
  status: "passed" | "mismatch" | "unverified";
  checks: Array<{
    kind: CustomerRenderCheck["kind"];
    route: string;
    viewport: CustomerRenderObservation["viewport"];
    status: "present" | "missing" | "unobserved";
  }>;
  beforeRevision: string | null;
  motion?: CustomerMotionEvidence;
  control?: { route: string; pointer: string; keyboardReducedMotion: string } | null;
  routesWithOpeningHours: Array<Pick<CustomerRenderObservation, "route" | "viewport" | "observedHours">>;
};

type AcceptedRegistryRenderTarget = Pick<AcceptedRegistryChoice, "itemId" | "route">;

/** A null target means the installation needs verification but its binding is stale or invalid. */
export function readAcceptedRegistryRenderTarget(input: {
  uiParts: unknown;
  versionId: string;
  filesRevision: string;
  planRevision: string | undefined;
}): AcceptedRegistryRenderTarget | null | undefined {
  const parts = readVersionRegistrySourceParts(input.uiParts, input.versionId);
  if (!parts.length) return undefined;
  if (!input.planRevision || parts.length !== 1) return null;
  const [part] = parts;
  if (part.origin !== "sajtmaskin" || part.kind !== "ui-recipe" ||
      part.planRevision !== input.planRevision || part.filesRevision !== input.filesRevision) return null;
  const choice = acceptedRegistryChoiceSchema.safeParse({
    itemId: part.id, versionId: part.baseVersionId, filesRevision: part.baseFilesRevision,
    planRevision: part.planRevision, route: part.route, section: part.section,
  });
  return choice.success ? { itemId: choice.data.itemId, route: choice.data.route } : null;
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

export function createCustomerRenderPlan(params: {
  prompt: string;
  preserveEvidence?: readonly string[];
  requestedEvidence?: readonly string[];
  acceptedRegistrySection?: AcceptedRegistryRenderTarget;
  isFollowUp: boolean;
  knownRoutes?: readonly string[];
}): CustomerRenderPlan {
  const { prompt, preserveEvidence } = params;
  const contactOrder = readCustomerContactOrder(prompt, params.requestedEvidence);
  const routes = namedRoutes(prompt);
  const motion = createCustomerMotionPlan(prompt, routes[0]);
  const controlClauses = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).filter((part) =>
    !PRESERVE.test(part) &&
    /lägg|gör|bygg|skapa|inför|byt|utöka|add|build|create|make|change|update/i.test(part) &&
    /filter|tabbar|\btabs\b|(?:byt|växl|toggle|switch).{0,80}(?:knapp|button|kontroll|control)|(?:knapp|button|kontroll|control).{0,100}(?:byt|växl|toggle|switch)/i.test(part),
  );
  const controlLabels = [...new Set(controlClauses.flatMap((part) =>
    Array.from(part.matchAll(/["“«]([^"”»\n]{2,80})["”»]/g), (match) => match[1]!.trim())))]
    .filter(Boolean);
  const controlCurve = controlClauses.some((part) => /kurva|kurvan|kurvor|vågform|waveform|svg curve/i.test(part));
  const controlStatus = controlClauses.some((part) => /statusläge|statustext|läsbar(?:t)? status|readable status|status text/i.test(part));
  const controlResult = controlCurve && controlStatus ? "svg_curve_and_status"
    : controlCurve ? "svg_curve" : controlStatus ? "readable_status" : undefined;
  const checks: CustomerRenderCheck[] = params.acceptedRegistrySection ? [{
    kind: "accepted_registry_section",
    value: params.acceptedRegistrySection.itemId,
    routes: [params.acceptedRegistrySection.route],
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
  for (const clause of prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u)) {
    if (!TEXT_CHANGE.test(clause) || HOURS_INTENT.test(clause) || H1_INTENT.test(clause)) continue;
    const matches = Array.from(clause.matchAll(/["“”«»]([^"“”«»]{3,110})["“”«»]/g));
    const last = matches.at(-1)?.[1]?.trim();
    // Only a quoted replacement target, never a quoted old heading or a route name.
    if (!last || !/\b(?:till|to|med|with|skriv|write|lägg till|add)\s*["“«]/i.test(clause) ||
        emailLiterals(last).length > 0) continue;
    checks.push({ kind: "requested_text", value: last, routes: namedRoutes(clause) });
  }
  const unsupported = unresolvedRequestedContactPage || unspecifiedExactFact ||
    factClauses.some(({ unresolvedContactPage }) => unresolvedContactPage) || ambiguousHours ||
    (hoursClauses.length > 0 && !checks.some(({ kind }) => kind === "opening_hours")) ||
    ((preserveEvidence?.length || (PRESERVE.test(prompt) && CONTACT.test(prompt))) && checks.length === 0) ||
    (params.isFollowUp && Boolean(prompt.trim()) && checks.length === 0 && !motion);
  return { checks: checks.slice(0, 8), unsupported: Boolean(unsupported || checks.length > 8), knownRoutes: params.knownRoutes, motion,
    ...(controlClauses.length ? { controlRoute: routes[0] ?? "/" } : {}),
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
    present: plan.checks.map(({ kind, value, replaces, context, weekdays, requireMailto }, index) => {
      if (kind === "preserved_opening_hours") return false;
      if (kind === "accepted_registry_section") {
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
  const motionStatus = params.plan.motion ? assessCustomerMotion(params.plan.motion, params.motion) : null;
  const status = motionStatus === "mismatch" || checks.some(({ status }) => status === "missing") ? "mismatch"
    : motionStatus === "unverified" || knownRouteMissing || params.plan.unsupported ||
      (checks.length === 0 && !params.plan.motion) || checks.some(({ status }) => status === "unobserved")
      ? "unverified" : "passed";
  return { status, checks, beforeRevision: params.before?.filesRevision ?? null,
    ...(params.motion ? { motion: params.motion } : {}), routesWithOpeningHours };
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
