/**
 * The sketch build's plan (L4 PR D): what a start from a confirmed revision
 * with a frozen sketch hands the ordinary create path. One pure function,
 * `planSketchBuild`, no I/O and no model call; the same frozen sketch always
 * gives the same plan.
 *
 * Structured (what the build must do, carried in fields, never read from words):
 * - pages: `choices.pageCount` and `keptRoutes` (the first `MAX_PAGE_COUNT_CHOICE`
 *   routes in the sketch's order), the rest as `pageTopics` (page suggestions),
 *   and `routeLine`, the kept paths as literal `/paths` the route plan reads;
 * - functions: each soft capability part's default soft dossier, and each
 *   effect's own dossier, as `choices.dossierIds` (the `"init-choices"`
 *   channel, `confirmedChoicesOnly`); the basis' own clicks come first;
 * - deselections (`excludedDossierIds`) and the colour mode (`colorMode`);
 * - the effect manifest (`pinnedFiles`, `lib/site-effects.ts`);
 * - what the receipt expects (`expect`): per part the page and section it
 *   must be used on, so the receipt (PR G) checks use and not only a file.
 *
 * Text (never detection input; PR F adds it after the orchestration):
 * section order and placement, part-id markers, tokens except the colour
 * mode, notes (`orderText`), and a short outline for the brief (`briefOutline`).
 *
 * Nothing is cut silently: what does not fit is named in `report`. A
 * `rejected` item means the start must refuse (`sketchPlanRejects`).
 *
 * Client-safe: the dossier catalogue comes in through `dossierFor`
 * (`sketchDossierResolver(getAllDossiers())` on the server).
 */
import { libraryItemId, type LibraryBuildDirective } from "@/lib/alina-library/contract";
import { sketchOrderText } from "@/lib/alina-library/build-order";
import { compileSketchDirective, quoted } from "@/lib/alina-library/sketch/compile";
import { PART_ATTRIBUTE, SITE_EFFECTS_PATH, renderSiteEffectsModule } from "@/lib/alina-library/sketch/markers";
import {
  SKETCH_EFFECTS,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchEffectId,
  type SketchPart,
  type SketchPartKind,
} from "@/lib/alina-library/sketch/model";
import { sortEffects } from "@/lib/alina-library/sketch/sequence";
import { describeSketchTokens } from "@/lib/alina-library/sketch/tokens";
import {
  MAX_INIT_DOSSIER_IDS,
  MAX_PAGE_COUNT_CHOICE,
  normalizeInitDossierExclusions,
  type InitBuildChoices,
} from "@/lib/builder/init-build-choices";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import type { SuggestedPage } from "@/lib/gen/route-plan/route-plan-types";
import type { FrozenPreparation } from "./types";

/** Most characters of `briefOutline`; the order text carries everything in full. */
export const SKETCH_BRIEF_OUTLINE_MAX_CHARS = 1_500;

/** The default dossier for a capability id, or null when the catalogue has none. */
export type SketchDossierResolver = (capabilityId: string) => { id: string; hard: boolean } | null;

/**
 * A resolver over the dossier catalogue, picked as the catalogue picks it
 * (`describeCapabilityLabels`, `registry.ts`): the capability's
 * `defaultForCapability` dossier, else the first by id.
 */
export function sketchDossierResolver(
  entries: readonly Pick<DossierEntry, "id" | "class" | "capability" | "defaultForCapability">[],
): SketchDossierResolver {
  return (capabilityId) => {
    const capability = capabilityId.trim().toLowerCase();
    const candidates = entries
      .filter((entry) => entry.capability.toLowerCase() === capability)
      .sort((a, b) => a.id.localeCompare(b.id));
    const picked = candidates.find((entry) => entry.defaultForCapability) ?? candidates[0];
    return picked ? { id: picked.id, hard: picked.class === "hard" } : null;
  };
}

export type ExpectedSketchPart = {
  /** The sketch's part id (`p1` …), `data-sajtmaskin-part` in the built site. */
  id: string;
  kind: SketchPartKind;
  title: string;
  /** The sketch's route, or `*` for the whole site. */
  route: string;
  /** `@registry/name` of the library item, or null. */
  item: string | null;
  outcomeIfAbsent: "missing" | "deferred";
  /** Why it is not built now: a connection with the customer's own account, or a page over this build's limit. */
  deferredBecause: "connection" | "later-page" | null;
  /**
   * Where the part must be used in the built site, so the receipt checks use
   * and not only a file: on `route` (null: on at least one built page), inside
   * the section `sectionId` when set. `on-open` (a modal) counts when it is in
   * the page and opens on demand.
   */
  mount: { route: string | null; sectionId: string | null; shown: "inline" | "on-open" };
  capabilityId: string | null;
  /** The dossier in `choices.dossierIds` that builds this function; null when it is built from the text alone. */
  dossierId: string | null;
};

export type ExpectedSketchEffect = {
  part: string;
  effect: SketchEffectId;
  enabled: boolean;
  /** The soft dossier that ships the pattern and is in `choices.dossierIds`, or null. */
  dossierId: string | null;
  /** True when its part is not built now (a later page). The manifest still lists it. */
  deferred: boolean;
};

export type SketchPlanReportItem = {
  key: "pages" | "routeLine" | "functions" | "textOnlyFunctions" | "connections" | "deselections" | "colorMode" | "briefOutline";
  /** `rejected`: the start must refuse. `deferred`/`reduced`: carried later or in a smaller form. `note`: nothing is lost. */
  outcome: "deferred" | "reduced" | "rejected" | "note";
  ids: string[];
  /** Swedish, for the customer or the receipt. */
  customerText: string;
};

export interface SketchBuildPlanV1 {
  v: 1;
  preparation: { id: string; revision: number; digest: string };
  choices: Pick<InitBuildChoices, "pageCount" | "colorMode" | "dossierIds" | "excludedDossierIds" | "primaryDossierId">;
  /** At most `MAX_PAGE_COUNT_CHOICE`, in the sketch's order; `/` first. */
  keptRoutes: { path: string; title: string }[];
  /** The sketch's routes over the limit, as page suggestions (`buildRoutePlan` `pageTopics`). */
  pageTopics: SuggestedPage[];
  /** The kept paths as literal orders the route plan reads (`extractExplicitPathPages`); empty with only `/`. */
  routeLine: string;
  /** The locked sketch's order text, added after the orchestration (never detection input). */
  orderText: string;
  /** At most `SKETCH_BRIEF_OUTLINE_MAX_CHARS`: routes and section titles in order, for the brief. */
  briefOutline: string;
  /** Registry source text as reference (PR E, `use: "reference"` only), passed through as given. */
  sourceSeeds: string | null;
  pinnedFiles: { path: typeof SITE_EFFECTS_PATH; content: string }[];
  expect: { parts: ExpectedSketchPart[]; effects: ExpectedSketchEffect[] };
  report: SketchPlanReportItem[];
}

export type SketchPlanInput = Pick<FrozenPreparation, "id" | "revision" | "digest" | "basis">;

export type SketchPlanDeps = {
  dossierFor: SketchDossierResolver;
  /** The seeds PR E read for this confirmation (`readSourceSeeds`); null without any. */
  sourceSeeds?: string | null;
};

/** What `extractExplicitPathPages` (`planning-helpers.ts`) reads as a path: ASCII only. */
const ROUTE_LINE_PATH = /^\/[a-z0-9][a-z0-9/_-]*$/;

const unique = (ids: string[]) => [...new Set(ids)];

function sentenceList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} och ${items.at(-1)}` : (items[0] ?? "");
}

function anchorFor(path: string): string {
  return path.replace(/^\/+/, "").replace(/\//g, "-");
}

function sectionsOn(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.kind === "section" && part.route === route);
}

/**
 * The sketch the order text is compiled from: the kept routes and their parts,
 * the site-wide parts, and a soft-looking function whose only dossier needs
 * an account moved to the connections (built later, F2 mute).
 */
function workingSketch(sketch: LibrarySketch, kept: Set<string>, connection: Set<string>): LibrarySketch {
  return {
    ...sketch,
    routes: sketch.routes.filter((route) => kept.has(route.path)),
    parts: sketch.parts
      .filter((part) => part.route === SKETCH_SITE_ROUTE || kept.has(part.route))
      .map((part) => (connection.has(part.id) ? { ...part, hard: true, effects: [] } : part)),
  };
}

/** The directive without the colour mode: the mode travels as `choices.colorMode`. */
function withoutColourMode(directive: LibraryBuildDirective, sketch: LibrarySketch): LibraryBuildDirective {
  const preset = directive.design.preset ? { ...directive.design.preset } : null;
  if (preset) delete preset.mode;
  const notes = describeSketchTokens({ ...sketch.tokens, mode: "light" });
  return {
    ...directive,
    design: {
      notes: notes.length ? notes.join("\n") : null,
      preset: preset && Object.keys(preset).length ? preset : null,
    },
  };
}

function partName(part: SketchPart): string {
  return `«${quoted(part.title)}» (${part.id})`;
}

function laterPagesBlock(sketch: LibrarySketch, topics: SuggestedPage[]): string[] {
  if (!topics.length) return [];
  return [
    "",
    "LATER PAGES (over this build's page limit; do NOT create these routes now):",
    "The route plan keeps each as a section on / with the anchor below. Use the titles there; do not mark these parts with "
      + `${PART_ATTRIBUTE}: they get their markers when their own page is built.`,
    ...topics.map((topic) => {
      const parts = sketch.parts.filter((part) => part.route === topic.path).map(partName);
      return `- ${topic.path} «${quoted(topic.name)}» (anchor #${topic.anchor})${parts.length ? `: ${parts.join(", ")}` : ""}`;
    }),
  ];
}

function outlineLine(sketch: LibrarySketch, route: { path: string; title: string }, withSections: boolean): string {
  const sections = sectionsOn(sketch, route.path);
  const head = `${route.path} «${quoted(route.title)}»`;
  if (!sections.length) return `${head}: (no sections yet)`;
  return withSections
    ? `${head}: ${sections.map(partName).join(", ")}`
    : `${head}: ${sections.length} sections, in the order text`;
}

function briefOutlineOf(
  sketch: LibrarySketch,
  kept: { path: string; title: string }[],
  topics: SuggestedPage[],
): { text: string; shortened: string[] } {
  const head = "LOCKED SKETCH: the customer confirmed these pages and sections, in this order. Plan the brief from them; add no other pages or sections.";
  const later = topics.length
    ? [`Later pages (suggestions, not built now): ${topics.map((topic) => `${topic.path} «${quoted(topic.name)}»`).join(", ")}`]
    : [];
  const full = kept.map(() => true);
  const render = () => [head, ...kept.map((route, index) => outlineLine(sketch, route, full[index])), ...later].join("\n");
  let text = render();
  const shortened: string[] = [];
  // Shorten from the last page: the start page keeps its section titles longest.
  for (let index = kept.length - 1; index >= 0 && text.length > SKETCH_BRIEF_OUTLINE_MAX_CHARS; index--) {
    full[index] = false;
    shortened.unshift(kept[index].path);
    text = render();
  }
  return { text, shortened };
}

function mountOf(part: SketchPart): ExpectedSketchPart["mount"] {
  const route = part.route === SKETCH_SITE_ROUTE ? null : part.route;
  if (part.kind === "section") return { route, sectionId: part.id, shown: "inline" };
  // A component or chart is used inside its section; a modal is in the page and opens on demand.
  // An effect or a function sits in its section when it has one, else on its page, or (site-wide) on at least one built page.
  return { route, sectionId: part.parentId, shown: part.kind === "modal" ? "on-open" : "inline" };
}

/**
 * The plan for a frozen sketch, or null for a basis without one. Pure.
 */
export function planSketchBuild(frozen: SketchPlanInput, deps: SketchPlanDeps): SketchBuildPlanV1 | null {
  const sketch = frozen.basis.sketch;
  if (!sketch) return null;
  const basisChoices = frozen.basis.choices;
  const report: SketchPlanReportItem[] = [];

  // Pages
  const keptRoutes = sketch.routes.slice(0, MAX_PAGE_COUNT_CHOICE).map(({ path, title }) => ({ path, title }));
  const keptPaths = new Set(keptRoutes.map((route) => route.path));
  const pageTopics: SuggestedPage[] = sketch.routes.slice(MAX_PAGE_COUNT_CHOICE).map((route) => {
    const titles = sectionsOn(sketch, route.path).map((part) => quoted(part.title));
    return {
      path: route.path,
      name: quoted(route.title),
      summary: `Sidan «${quoted(route.title)}» i skissen${titles.length ? `: ${titles.join(", ")}` : ""}. `
        + "Byggs som ett följdbygge: avsnittet på startsidan blir en egen sida och menyn länkar dit.",
      anchor: anchorFor(route.path),
    };
  });
  if (pageTopics.length) {
    report.push({
      key: "pages", outcome: "deferred", ids: pageTopics.map((topic) => topic.path),
      customerText: `Första bygget gör ${MAX_PAGE_COUNT_CHOICE} sidor. ${sentenceList(pageTopics.map((topic) => `«${topic.name}» (${topic.path})`))} `
        + `${pageTopics.length === 1 ? "blir ett förslag" : "blir förslag"} till senare sidor, med sina delar.`,
    });
  }
  const linePaths = keptRoutes.filter((route) => route.path !== "/");
  const unreadable = linePaths.filter((route) => !ROUTE_LINE_PATH.test(route.path)).map((route) => route.path);
  const routeLine = linePaths.length
    ? `${linePaths.map((route, index) => `${index === 0 ? "Bygg" : "bygg"} ${route.path} («${quoted(route.title)}»)`).join(" och ")}.`
    : "";
  if (unreadable.length) {
    report.push({
      key: "routeLine", outcome: "reduced", ids: unreadable,
      customerText: `Adressen ${sentenceList(unreadable)} kan inte skrivas som sidbeställning, eftersom den har tecken utanför a–z. `
        + "Byt till en adress utan å, ä och ö innan ni bekräftar.",
    });
  }

  // Functions: confirmed parts only. A part's own words never add one.
  const laterPage = (part: SketchPart) => part.route !== SKETCH_SITE_ROUTE && !keptPaths.has(part.route);
  const connection = new Set<string>();
  const partDossier = new Map<string, string>();
  const textOnly: string[] = [];
  for (const part of sketch.parts) {
    if (part.kind !== "capability" || !part.capabilityId) continue;
    if (part.hard) {
      connection.add(part.id);
      continue;
    }
    const dossier = deps.dossierFor(part.capabilityId);
    if (dossier?.hard) connection.add(part.id);
    else if (dossier) partDossier.set(part.id, dossier.id);
    else textOnly.push(part.capabilityId);
  }
  const sketchDossiers = unique(sketch.parts.flatMap((part) => {
    if (laterPage(part) || connection.has(part.id)) return [];
    const own = partDossier.get(part.id);
    const effects = part.effects.flatMap((effect) => SKETCH_EFFECTS[effect.id].dossierId ?? []);
    return [...(own ? [own] : []), ...effects];
  }));
  const dossierIds = unique([...(basisChoices.dossierIds ?? []), ...sketchDossiers]);
  if (dossierIds.length > MAX_INIT_DOSSIER_IDS) {
    report.push({
      key: "functions", outcome: "rejected", ids: dossierIds.slice(MAX_INIT_DOSSIER_IDS),
      customerText: `Skissen och valen ger ${dossierIds.length} funktioner, och ett bygge tar högst ${MAX_INIT_DOSSIER_IDS}. `
        + "Ta bort funktioner i skissen innan ni bekräftar.",
    });
  }
  const textOnlyIds = unique(textOnly);
  if (textOnlyIds.length) {
    report.push({
      key: "textOnlyFunctions", outcome: "note", ids: textOnlyIds,
      customerText: `${sentenceList(textOnlyIds)} har inget färdigt byggblock och byggs från skissens beskrivning.`,
    });
  }
  const connectionIds = unique(sketch.parts.filter((part) => connection.has(part.id)).map((part) => part.capabilityId!));
  if (connectionIds.length) {
    report.push({
      key: "connections", outcome: "deferred", ids: connectionIds,
      customerText: `Kopplas senare med ert eget konto: ${sentenceList(connectionIds)}.`,
    });
  }

  // Deselections: the sketch's functions win over an earlier deselection, and the customer is told.
  const overridden = (basisChoices.excludedDossierIds ?? []).filter((id) => sketchDossiers.includes(id));
  if (overridden.length) {
    report.push({
      key: "deselections", outcome: "note", ids: overridden,
      customerText: `Skissen har ${sentenceList(overridden)}, som ni valt bort tidigare. Skissen gäller.`,
    });
  }
  const { excludedDossierIds } = normalizeInitDossierExclusions({
    dossierIds,
    excludedDossierIds: basisChoices.excludedDossierIds,
  });
  const primaryDossierId = basisChoices.primaryDossierId && dossierIds.includes(basisChoices.primaryDossierId)
    ? basisChoices.primaryDossierId
    : undefined;

  // Colour mode: structured, from the sketch.
  const colorMode = sketch.tokens.mode;
  if (basisChoices.colorMode !== "auto" && basisChoices.colorMode !== colorMode) {
    report.push({
      key: "colorMode", outcome: "note", ids: [colorMode],
      customerText: `Skissen är ${colorMode === "dark" ? "mörk" : "ljus"}, och det gäller före valet i Byggval.`,
    });
  }

  // Text: the locked sketch, kept pages only, colour mode left out.
  const working = workingSketch(sketch, keptPaths, connection);
  const directive = withoutColourMode(compileSketchDirective(working), working);
  const orderText = [
    `LOCKED SKETCH (confirmed by the customer, basis revision ${frozen.revision})`,
    "Build exactly the pages, sections and parts below, in the order given. The sketch wins over any other page plan, "
      + "brief or guess: add no pages, sections or functions it does not list, and leave none of its parts out.",
    "",
    sketchOrderText(directive),
    ...laterPagesBlock(sketch, pageTopics),
  ].join("\n");

  const outline = briefOutlineOf(sketch, keptRoutes, pageTopics);
  if (outline.shortened.length) {
    report.push({
      key: "briefOutline", outcome: "reduced", ids: outline.shortened,
      customerText: `Sammanfattningen till planeringen nämner bara antalet sektioner för ${sentenceList(outline.shortened)}. `
        + "Alla sektioner finns kvar i byggordern.",
    });
  }

  // The receipt's expectations: every part, with where it must be used.
  const parts: ExpectedSketchPart[] = sketch.parts.map((part) => {
    const isConnection = connection.has(part.id);
    const later = laterPage(part);
    const deferredBecause = isConnection ? "connection" : later ? "later-page" : null;
    return {
      id: part.id,
      kind: part.kind,
      title: part.title,
      route: part.route,
      item: part.source ? libraryItemId(part.source) : null,
      outcomeIfAbsent: deferredBecause ? "deferred" : "missing",
      deferredBecause,
      mount: mountOf(part),
      capabilityId: part.capabilityId,
      dossierId: deferredBecause ? null : partDossier.get(part.id) ?? null,
    };
  });
  const effects: ExpectedSketchEffect[] = sketch.parts.flatMap((part) => {
    const deferred = laterPage(part) || connection.has(part.id);
    return sortEffects(part.effects).map((effect) => ({
      part: part.id,
      effect: effect.id,
      enabled: effect.enabled,
      dossierId: deferred ? null : SKETCH_EFFECTS[effect.id].dossierId,
      deferred,
    }));
  });

  return {
    v: 1,
    preparation: { id: frozen.id, revision: frozen.revision, digest: frozen.digest },
    choices: {
      pageCount: keptRoutes.length,
      colorMode,
      ...(dossierIds.length && { dossierIds }),
      ...(excludedDossierIds && { excludedDossierIds }),
      ...(primaryDossierId && { primaryDossierId }),
    },
    keptRoutes,
    pageTopics,
    routeLine,
    orderText,
    briefOutline: outline.text,
    sourceSeeds: deps.sourceSeeds ?? null,
    // The whole sketch's manifest: a later page's effects are switchable once it is built.
    pinnedFiles: [{ path: SITE_EFFECTS_PATH, content: renderSiteEffectsModule(sketch) }],
    expect: { parts, effects },
    report,
  };
}

/**
 * The server brief's page list locked to the sketch, for the route plan: the
 * kept routes in the sketch's order, each with the brief's own page when it
 * has one for that path, else the sketch's title. Brief pages the sketch does
 * not have are left out (the brief is the model's plan; the sketch is the
 * customer's), so the route plan's trim keeps exactly `keptRoutes`. Pure; any
 * other brief field is kept as it is.
 */
export function lockBriefPagesToSketch(
  brief: Record<string, unknown> | null | undefined,
  plan: Pick<SketchBuildPlanV1, "keptRoutes">,
): Record<string, unknown> & { pages: Record<string, unknown>[] } {
  const pages = Array.isArray(brief?.pages) ? (brief.pages as unknown[]) : [];
  const own = (path: string) => pages.find((page): page is Record<string, unknown> =>
    Boolean(page) && typeof page === "object" && typeof (page as { path?: unknown }).path === "string"
    && normalizedPath((page as { path: string }).path) === path);
  const locked = plan.keptRoutes.map((route) => {
    const page = own(route.path);
    return page ? { ...page, path: route.path } : { name: route.title, path: route.path, sections: [] };
  });
  return { ...(brief ?? {}), pages: locked };
}

function normalizedPath(path: string): string {
  const trimmed = path.trim().toLowerCase().replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed || "/" : `/${trimmed}`;
}

/** A rejected item: the start must refuse, never send a cut plan. */
export function sketchPlanRejects(plan: SketchBuildPlanV1): boolean {
  return plan.report.some((item) => item.outcome === "rejected");
}
