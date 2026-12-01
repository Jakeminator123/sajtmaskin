import { assessCustomerMotion, createCustomerMotionPlan, type CustomerMotionEvidence, type CustomerMotionPlan } from "./customer-motion-contract";

export type CustomerRenderCheck = {
  kind: "opening_hours" | "price" | "preserved_contact" | "requested_text";
  value: string;
  replaces?: string[];
  context?: string;
  /** Named by the order. The browser also verifies affected routes from earlier evidence. */
  routes: string[];
};

export type CustomerRenderPlan = {
  checks: CustomerRenderCheck[];
  unsupported: boolean;
  knownRoutes?: readonly string[];
  motion?: CustomerMotionPlan;
  controlRoute?: string;
};

export type CustomerRenderObservation = {
  route: string;
  viewport: "desktop" | "mobile";
  /** Indices into this run's plan. Customer text never leaves the browser evidence. */
  present: boolean[];
  openingHours: boolean;
  priceMatches?: number[];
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
  routesWithOpeningHours: Array<Pick<CustomerRenderObservation, "route" | "viewport">>;
};

const EMAIL = /[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;
const HOURS = /(?<![\d:.])([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s*[-–—−]\s*([01]?\d|2[0-3])(?:[:.]([0-5]\d))?(?!\d|[:.]\d)/g;
const PRICE_UPDATE = /\bfrån\s+([\d .]+)\s*kr\s+till\s+([\d .]+)\s*kr\b/gi;
const PRICE = /(?<!\d)(\d+(?:[. ]\d{3})*)\s*kr\b/gi;
const HOURS_INTENT = /öppettid|opening hours|business hours/i;
const PRESERVE = /(?:\b(?:behåll|bevara|låt|rör inte|ändra inte|keep|retain|preserve|leave|do not change)\b|oförändra|unchanged)/i;
const TEXT_CHANGE = /ändra|uppdatera|byt|ersätt|lägg till|skriv|change|update|replace|add|write/i;
const CONTACT = /kontakt|e-?post|mejl|mail|contact/i;

function emailLiterals(value: string): string[] {
  return Array.from(new Set(Array.from(value.matchAll(EMAIL), ([email]) => email.toLowerCase())));
}

function namedRoutes(prompt: string): string[] {
  return Array.from(new Set(Array.from(
    prompt.matchAll(/(?:^|[\s("'`])((?:\/[\p{L}\d][\p{L}\d/_-]*|\/)(?=[\s,."'`):;!?]|$))/gu),
    ([, path]) => path.replace(/\/$/, "") || "/",
  ))).slice(0, 7);
}

function normalizedTime(match: RegExpMatchArray): string {
  return [match[1].padStart(2, "0"), match[2] ?? "00", match[3].padStart(2, "0"), match[4] ?? "00"].join(":");
}

function visibleOpeningHours(text: string): string[] {
  return Array.from(text.matchAll(HOURS), normalizedTime);
}

function hourValuesOnPage(text: string): string[] {
  return Array.from(text.matchAll(HOURS)).filter((match) => {
    const before = text.slice(Math.max(0, match.index - 85), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
    const scheduleLabel = /öppettid|opening hours|business hours|(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)|(?:mon|tue|wed|thu|fri|sat|sun)(?:day)?\b|\bkl[. ]/i;
    return scheduleLabel.test(before) && !/^\s*(?:arbetsdag|dagar|veckor|minut|arbetsveck|år|kr\b)/i.test(after);
  }).map(normalizedTime);
}

const normalizedPrice = (text: string) => text.replace(/[^\d]/g, "");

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
  isFollowUp: boolean;
  knownRoutes?: readonly string[];
}): CustomerRenderPlan {
  const { prompt, preserveEvidence } = params;
  const routes = namedRoutes(prompt);
  const motion = createCustomerMotionPlan(prompt, routes[0]);
  const activeControlRequested = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).some((part) =>
    !PRESERVE.test(part) &&
    /lägg|gör|bygg|skapa|inför|byt|utöka|add|build|create|make|change|update/i.test(part) &&
    /filter|tabbar|\btabs\b|(?:byt|växl|toggle|switch).{0,80}(?:knapp|button|kontroll|control)|(?:knapp|button|kontroll|control).{0,100}(?:byt|växl|toggle|switch)/i.test(part),
  );
  const checks: CustomerRenderCheck[] = [];
  const hoursClauses = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).filter((clause) => HOURS_INTENT.test(clause));
  if (hoursClauses.length) {
    // When both old and new ranges are quoted, take the target after "till".
    for (const clause of hoursClauses) {
      const hourClause = clause.slice(clause.search(HOURS_INTENT));
      const [old, target] = hourClause.split(/\b(?:till|to)\b/i);
      const replaces = target ? visibleOpeningHours(old) : [];
      for (const value of new Set(visibleOpeningHours(target ?? old))) {
        checks.push({ kind: "opening_hours", value, routes, replaces: replaces.filter((range) => range !== value) });
      }
    }
  }
  for (const match of prompt.matchAll(PRICE_UPDATE)) {
    const [, old, target] = match;
    const prefix = prompt.slice(Math.max(0, match.index - 100), match.index);
    const context = prefix.match(/(?:Ändra|Byt|Uppdatera|Change|Update)\s+([^.!?\n]{2,60})\s+$/i)?.[1]
      ?.trim().replace(/^(?:priset\s+(?:för|på)|(?:the\s+)?price\s+(?:of|for))\s+/i, "");
    if (!context) continue;
    const value = normalizedPrice(target);
    const replaced = normalizedPrice(old);
    checks.push({ kind: "price", value, context, routes, replaces: replaced === value ? [] : [replaced] });
  }
  for (const value of preservedContactLiterals(prompt, preserveEvidence)) {
    const clause = prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u)
      .find((part) => PRESERVE.test(part) && emailLiterals(part).includes(value));
    checks.push({ kind: "preserved_contact", value, routes: clause ? namedRoutes(clause) : [] });
  }
  for (const clause of prompt.split(/[\n;!?]+|[.]\s+(?=\p{L})/u)) {
    if (!TEXT_CHANGE.test(clause) || HOURS_INTENT.test(clause)) continue;
    const matches = Array.from(clause.matchAll(/["“”«»]([^"“”«»]{3,110})["“”«»]/g));
    const last = matches.at(-1)?.[1]?.trim();
    // Only a quoted replacement target, never a quoted old heading or a route name.
    if (!last || !/\b(?:till|to|med|with|skriv|write|lägg till|add)\s*["“«]/i.test(clause) ||
        emailLiterals(last).length > 0) continue;
    checks.push({ kind: "requested_text", value: last, routes: namedRoutes(clause) });
  }
  const unsupported = (hoursClauses.length > 0 && !checks.some(({ kind }) => kind === "opening_hours")) ||
    ((preserveEvidence?.length || (PRESERVE.test(prompt) && CONTACT.test(prompt))) && checks.length === 0) ||
    (params.isFollowUp && Boolean(prompt.trim()) && checks.length === 0 && !motion);
  return { checks: checks.slice(0, 8), unsupported: Boolean(unsupported || checks.length > 8), knownRoutes: params.knownRoutes, motion,
    ...(activeControlRequested ? { controlRoute: routes[0] ?? "/" } : {}) };
}

const normalizeVisible = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export function observeCustomerRender(
  plan: CustomerRenderPlan,
  target: Pick<CustomerRenderObservation, "route" | "viewport">,
  visible: { text: string; mailLinks: string[] },
): CustomerRenderObservation {
  const text = normalizeVisible(visible.text);
  const hours = hourValuesOnPage(text);
  const prices = Array.from(text.matchAll(PRICE));
  const priceMatches: number[] = [];
  // A contact can appear under a generic "E-post" label. An invisible mailto
  // or an address only in script/metadata must not satisfy the visible check.
  const contacts = new Set(emailLiterals([text, ...visible.mailLinks].join(" ")));
  return {
    ...target,
    openingHours: hours.length > 0,
    priceMatches,
    present: plan.checks.map(({ kind, value, replaces, context }, index) => {
      if (kind === "opening_hours" || kind === "price") {
        const rendered = kind === "opening_hours" ? hours : prices.filter((match) => context &&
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
    .map(({ route, viewport }) => ({ route, viewport }));
  params.plan.checks.forEach((check, index) => {
    const routes = new Set(check.routes);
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
    if (!routes.size && check.kind === "preserved_contact") {
      // The order does not require the contact on every page. Require it to be
      // reachable and visible at each viewport, even if it is in a contact page.
      for (const viewport of ["desktop", "mobile"] as const) {
        const hit = params.observations.find((row) => row.viewport === viewport && row.present[index]);
        const complete = Boolean(params.plan.knownRoutes?.length &&
          params.plan.knownRoutes.every((route) => find(route, viewport)));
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
          status: row ? (row.present[index] ? "present" : "missing") : "unobserved" });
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

export function customerContactRegressed(
  prompt: string,
  before: readonly { path: string; content: string }[],
  after: readonly { path: string; content: string }[],
): boolean {
  const protectedContacts = preservedContactLiterals(prompt);
  if (!protectedContacts.length) return false;
  const afterByPath = new Map(after.map((file) => [file.path, file.content]));
  return before.some((file) => {
    const previous = emailLiterals(file.content);
    const current = new Set(emailLiterals(afterByPath.get(file.path) ?? ""));
    // A fixer should never delete this customer's contact while repairing a
    // different defect. Preserve its individual file placements.
    return protectedContacts.some((email) => previous.includes(email) && !current.has(email));
  });
}
