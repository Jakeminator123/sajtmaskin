/**
 * Suggested pages (ägarbeslut 2026-12-10): a website's first build makes
 * `DEFAULT_FIRST_BUILD_PAGE_COUNT` pages. The pages the plan wanted beyond that
 * are not lost. Each becomes a short section on the home page that the menu
 * links to by anchor, and a suggestion that a follow-up build can make into a
 * page of its own: in the build summary and in Alina's context.
 *
 * Pure and import-light, so the stream, the snapshot and Alina's chat route
 * read the same shape.
 */
import { localeAlternatePath } from "./locale-dedupe";
import { normalizeRoutePath } from "./path-utils";
import { briefPagePath } from "./planning-helpers";
import type { PlannedRoute, RoutePlan, SuggestedPage } from "./route-plan-types";
import { swedishRouteName } from "./swedish-route-names";

/** Enough for any plan the soft ceiling and the brief can produce. */
const MAX_SUGGESTED_PAGES = 8;
const MAX_SUMMARY_CHARS = 360;
/** `briefExpansionSchema` allows eight assumptions. */
const MAX_ASSUMPTIONS = 8;

type BriefSection = { type?: unknown; heading?: unknown; bullets?: unknown };
type BriefPage = { path?: unknown; name?: unknown; purpose?: unknown; sections?: unknown };

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function briefPages(brief: Record<string, unknown> | null | undefined): BriefPage[] {
  const pages = brief?.pages;
  return Array.isArray(pages)
    ? pages.filter((page): page is BriefPage => Boolean(page && typeof page === "object" && !Array.isArray(page)))
    : [];
}

/** ASCII id from the route, so `/tjanster` is `#tjanster` and `/om-oss` is `#om-oss`. */
export function suggestedPageAnchor(path: string): string {
  const id = normalizeRoutePath(path)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return id || "sida";
}

function sentence(value: string): string {
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

function summaryFor(route: PlannedRoute, page: BriefPage | undefined): string {
  const purpose = text(page?.purpose);
  const sections = Array.isArray(page?.sections) ? (page.sections as BriefSection[]) : [];
  const headings = [...new Set(sections.map((section) => text(section?.heading)).filter(Boolean))].slice(0, 4);
  const lines = [
    purpose ? sentence(purpose) : `En egen sida för ${route.name.toLowerCase()}.`,
    ...(headings.length ? [`Innehåll: ${headings.join(", ")}.`] : []),
    "Byggs som ett följdbygge: avsnittet på startsidan blir en egen sida och menyn länkar dit.",
  ];
  const summary = lines.join(" ");
  return summary.length > MAX_SUMMARY_CHARS ? `${summary.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…` : summary;
}

/** The brief's page for a planned path, also when the plan renamed it (`/produkter` → `/products`). */
function briefPageFor(
  pages: readonly BriefPage[],
  path: string,
  aliases: Readonly<Record<string, string>> | undefined,
): BriefPage | undefined {
  return pages.find((entry) => {
    const own = briefPagePath(entry);
    return own === path || aliases?.[own] === path;
  });
}

/** The name the customer reads for a planned route: the brief page's own name first. */
function customerPageName(route: PlannedRoute, path: string, page: BriefPage | undefined): string {
  // `buildRoutesFromBrief` names an unnamed brief page "Page"; the path reads better.
  const segment = path.split("/").filter(Boolean).at(-1)?.replace(/[-_]+/g, " ") ?? "";
  const fromPath = segment ? segment.charAt(0).toUpperCase() + segment.slice(1) : path;
  // The customer reads the name: a keyword guess's English name is said in Swedish.
  return text(page?.name) ||
    swedishRouteName(route.name.trim() && route.name.trim() !== "Page" ? route.name.trim() : fromPath);
}

/** Routes the first build planned and then left out, in plan order, as suggestions. */
export function describeSuggestedPages(
  leftOut: readonly PlannedRoute[],
  brief: Record<string, unknown> | null | undefined,
  aliases?: Readonly<Record<string, string>>,
): SuggestedPage[] {
  const pages = briefPages(brief);
  const seen = new Set<string>();
  const suggestions: SuggestedPage[] = [];
  for (const route of leftOut) {
    const path = normalizeRoutePath(route.path);
    if (path === "/" || path.includes("[") || seen.has(path)) continue;
    seen.add(path);
    const page = briefPageFor(pages, path, aliases);
    const name = customerPageName(route, path, page);
    suggestions.push({ path, name, summary: summaryFor({ ...route, name }, page), anchor: suggestedPageAnchor(path) });
    if (suggestions.length >= MAX_SUGGESTED_PAGES) break;
  }
  return suggestions;
}

/**
 * The customer's line about the pages on a first build with suggestions (G1):
 * which pages this build makes and which topics become home page sections that
 * can be pages later. Written from the plan, never from the brief model's
 * sentence. `null` without suggestions.
 */
export function describePlannedPagesForCustomer(
  plan: RoutePlan | null | undefined,
  brief?: Record<string, unknown> | null,
): string | null {
  const suggestions = plan?.suggestedPages ?? [];
  if (!plan || suggestions.length === 0) return null;
  const pages = briefPages(brief);
  const built = ["startsidan"];
  const seen = new Set(["/"]);
  for (const route of plan.routes) {
    const path = normalizeRoutePath(route.path);
    if (seen.has(path) || path.includes("[")) continue;
    seen.add(path);
    built.push(customerPageName(route, path, briefPageFor(pages, path, plan.briefPathAliases)));
  }
  const topics = suggestions.map((page) => page.name);
  const later = topics.length === 1
    ? `${topics[0]} blir ett avsnitt på startsidan och kan bli en egen sida efteråt.`
    : `${joinTopics(topics)} blir avsnitt på startsidan och kan bli egna sidor efteråt.`;
  return `Vi bygger ${joinTopics(built)} nu. ${later}`;
}

/** Like `joinNames`, with «samt» before the last when a name holds «och» («Turneringar och läger»). */
function joinTopics(names: string[]): string {
  if (names.length <= 1 || !names.some((name) => /\soch\s/i.test(name))) return joinNames(names);
  return `${names.slice(0, -1).join(", ")} samt ${names[names.length - 1]}`;
}

type BriefAssumption = { area?: unknown; text?: unknown };

/**
 * The brief model's `pages` assumptions describe the pages it planned, also the
 * ones the plan left out. On a first build with suggestions they give way to
 * the plan's own line, at the first one's place (first when there was none),
 * so the card, the admin log and the code generation's "Assumed" lines all say
 * what is built. Other areas are kept as they are.
 */
function scopeAssumptionsToPlan(
  brief: Record<string, unknown>,
  plan: RoutePlan | null | undefined,
): Record<string, unknown> {
  const expansion = brief.expansion;
  if (!expansion || typeof expansion !== "object" || Array.isArray(expansion)) return brief;
  const { applied, assumptions } = expansion as { applied?: unknown; assumptions?: unknown };
  if (applied !== true || !Array.isArray(assumptions) || assumptions.length === 0) return brief;
  const line = describePlannedPagesForCustomer(plan, brief);
  if (!line) return brief;
  const planned = { area: "pages", text: line };
  const isPages = (item: unknown) => Boolean(item && typeof item === "object" && (item as BriefAssumption).area === "pages");
  const at = assumptions.findIndex(isPages);
  const others = assumptions.filter((item) => !isPages(item));
  // The schema's cap of eight holds also when the line is added first.
  const next = (at < 0 ? [planned, ...others] : [...others.slice(0, at), planned, ...others.slice(at)])
    .slice(0, MAX_ASSUMPTIONS);
  return { ...brief, expansion: { ...expansion, assumptions: next } };
}

/**
 * The brief the code generation reads on a first build with suggestions:
 * pages the plan left out are dropped from the brief's page list, the home
 * page gets one short section per left-out page, with the id the menu links to,
 * and the brief's page assumptions give way to the plan's own line.
 * Without suggestions the brief is returned as it is.
 */
export function scopeBriefToPlannedPages(
  brief: Record<string, unknown> | null | undefined,
  plan: RoutePlan | null | undefined,
): Record<string, unknown> | null {
  const suggestions = plan?.suggestedPages ?? [];
  if (!brief || suggestions.length === 0) return brief ?? null;
  const scopedBrief = scopeAssumptionsToPlan(brief, plan);
  const pages = briefPages(brief);
  if (pages.length === 0) return scopedBrief;
  const planned = new Set((plan?.routes ?? []).map((route) => normalizeRoutePath(route.path)));
  const aliases = plan?.briefPathAliases ?? {};
  // A brief page is kept under its own path, the scaffold's route the plan
  // renamed it to (`/produkter` → `/products`) or its locale twin.
  const isPlanned = (page: BriefPage): boolean => {
    const path = briefPagePath(page);
    const alternate = localeAlternatePath(path);
    return planned.has(path) || planned.has(aliases[path] ?? "") || Boolean(alternate && planned.has(normalizeRoutePath(alternate)));
  };
  const kept = pages.filter(isPlanned);
  const home = kept.find((page) => briefPagePath(page) === "/") ?? { name: "Start", path: "/", purpose: "", sections: [] };
  // The mail link's chosen parts are already full start page sections through
  // the campaign context: no teaser sections are added for them. The campaign's
  // first build without chosen parts gets its sections, never the short form.
  const campaign = plan?.suggestedPagesSource === "campaign";
  const teaserSections = plan?.suggestedPagesSource === "customer-parts" ? [] : suggestions.map((suggestion) => {
    const page = briefPageFor(pages, suggestion.path, aliases);
    const form = campaign
      ? `Section on the home page with id="${suggestion.anchor}": the draft's own section on this topic when it has one, otherwise a section built like the start page's other sections.`
      : `Short section on the home page with id="${suggestion.anchor}": a heading and two or three sentences.`;
    return {
      type: "custom",
      heading: suggestion.name,
      bullets: [
        ...(text(page?.purpose) ? [text(page?.purpose)] : []),
        `${form} Menu and footer link to "#${suggestion.anchor}" ("/#${suggestion.anchor}" from other pages). The page ${suggestion.path} is not built in this round; never link to it.`,
      ],
    };
  });
  const homeSections = Array.isArray(home.sections) ? home.sections : [];
  const nextHome = { ...home, path: "/", sections: [...homeSections, ...teaserSections] };
  return {
    ...scopedBrief,
    pages: [nextHome, ...kept.filter((page) => page !== home)],
  };
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} och ${names[names.length - 1]}`;
}

/**
 * The first build's summary: one sentence in the chat text and one detail line
 * per suggestion for the details drawer. `null` without suggestions.
 */
export function formatSuggestedPagesForCustomer(
  suggestions: readonly SuggestedPage[] | null | undefined,
): { sentence: string; details: string } | null {
  if (!suggestions?.length) return null;
  const names = suggestions.map((page) => `${page.name} (${page.path})`);
  return {
    sentence:
      `Övriga ämnen ligger som avsnitt på startsidan, och menyn går till dem. Förslag på fler sidor: ${joinNames(names)}. ` +
      `Skriv till exempel «Bygg en ny sida på ${suggestions[0]!.path}» eller be Alina, så bygger jag den som nästa steg.`,
    details: `Sidförslag: ${suggestions.map((page) => `${page.name} (${page.path}): ${page.summary}`).join(" ")}`,
  };
}

/**
 * The follow-up order that builds one suggested page, for Alina's
 * `start_build` or the composer. It names the path and the home page section
 * only: the summary and the name stay out, because the route plan reads topic
 * words in an order («galleri» would add `/bilder`, «Boka en tid» `/booking`),
 * and the section already holds the content and its heading.
 */
export function suggestedPageBuildPrompt(page: SuggestedPage): string {
  // «Bygg en ny sida på /path» is the wording the route plan reads as an
  // explicit page order (`extractExplicitPathPages`), so the follow-up adds it.
  return `Bygg en ny sida på ${page.path}. Flytta innehållet från avsnittet #${page.anchor} på startsidan till den nya sidan och låt menyn länka till ${page.path}.`;
}

/** Reads suggestions back from a persisted snapshot or stream meta. Invalid entries are dropped. */
export function readSuggestedPages(value: unknown): SuggestedPage[] {
  if (!Array.isArray(value)) return [];
  const pages: SuggestedPage[] = [];
  for (const entry of value.slice(0, MAX_SUGGESTED_PAGES)) {
    if (!entry || typeof entry !== "object") continue;
    const { path, name, summary, anchor } = entry as Record<string, unknown>;
    if (typeof path !== "string" || !path.startsWith("/") || typeof name !== "string" || !name.trim()) continue;
    pages.push({
      path: normalizeRoutePath(path),
      name: name.trim(),
      summary: typeof summary === "string" ? summary.trim() : "",
      anchor: typeof anchor === "string" && anchor ? anchor : suggestedPageAnchor(path),
    });
  }
  return pages;
}
