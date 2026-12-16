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
 *   channel, `confirmedChoicesOnly`); the basis' own clicks come first. A
 *   capability id the catalogue does not know is refused, never built as a
 *   placeholder from its words; the customer's explicit deselection wins over
 *   the sketch;
 * - deselections (`excludedDossierIds`) and the colour mode (`colorMode`);
 * - the effect manifest (`pinnedFiles`, `lib/site-effects.ts`);
 * - what the receipt expects (`expect`): per part the page and section it
 *   must be used on, so the receipt (PR G) checks use and not only a file.
 *
 * Text (never detection input; PR F adds it after the orchestration):
 * section order and placement, part-id markers, tokens except the colour
 * mode, notes (`orderText`), and a short outline for the brief (`briefOutline`).
 * Free text from the sketch (names, titles, notes) is cleaned of the block
 * marker form (`(id: …)`, `detectRequestedDossierIds`) before it reaches any
 * text, so it can never read as a click. The plan writes no block marker of
 * its own anywhere: confirmed functions travel only in `choices.dossierIds`.
 *
 * Nothing is cut silently: what does not fit is named in `report`. A
 * `rejected` item means the start must refuse (`sketchPlanRejects`).
 *
 * Client-safe: the dossier catalogue comes in through `dossierFor`
 * (`sketchDossierResolver(getAllDossiers())` on the server).
 */
import { libraryItemId, type LibraryBuildDirective } from "@/lib/alina-library/contract";
import { sketchOrderText } from "@/lib/alina-library/build-order";
import { withoutSketchAddresses } from "./sketch-addresses";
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
import { CAPABILITY_VOCABULARY } from "@/lib/builder/follow-up-capability-vocabulary";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import type { SuggestedPage } from "@/lib/gen/route-plan/route-plan-types";
import type { FrozenPreparation, PreparationBasisV1 } from "./types";
import { GALLERY_ID, sketchContent, type SketchContent } from "./sketch-content";
import { sectionInstruction } from "./sketch-sections";

/** Most characters of `briefOutline`; the order text carries everything in full. */
export const SKETCH_BRIEF_OUTLINE_MAX_CHARS = 1_500;

/** The default dossier for a capability id, or null when the catalogue has none. */
export type SketchDossierResolver = (capabilityId: string) => { id: string; hard: boolean; label: string } | null;

/**
 * A resolver over the dossier catalogue, picked as the catalogue picks it
 * (`describeCapabilityLabels`, `registry.ts`): the capability's
 * `defaultForCapability` dossier, else the first by id.
 */
export function sketchDossierResolver(
  entries: readonly Pick<DossierEntry, "id" | "class" | "capability" | "defaultForCapability" | "label">[],
): SketchDossierResolver {
  return (capabilityId) => {
    const capability = capabilityId.trim().toLowerCase();
    const candidates = entries
      .filter((entry) => entry.capability.toLowerCase() === capability)
      .sort((a, b) => a.id.localeCompare(b.id));
    const picked = candidates.find((entry) => entry.defaultForCapability) ?? candidates[0];
    return picked ? { id: picked.id, hard: picked.class === "hard", label: picked.label } : null;
  };
}

/** A dossier by id, or null when the catalogue does not know it. */
export type SketchDossierLookup = (dossierId: string) => { id: string; hard: boolean; label: string; capability?: string } | null;

/** A lookup over the dossier catalogue by id (the confirmed functions outside the sketch). */
export function sketchDossierLookup(
  entries: readonly Pick<DossierEntry, "id" | "class" | "label" | "capability">[],
): SketchDossierLookup {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return (dossierId) => {
    const entry = byId.get(dossierId);
    return entry ? { id: entry.id, hard: entry.class === "hard", label: entry.label, capability: entry.capability } : null;
  };
}

/**
 * Soft dossiers that are a block of their own on the page: only these get a
 * place in the sketch or an expected part of their own (B1 on #2289). A
 * banner, a header control, a closed palette, a fixed bar or a site-wide
 * behaviour (cookie consent, theme toggle, command palette, reading progress,
 * motion, an animated logo) lives in the layout or inside other parts; a part
 * of its own would read as missing or hidden while it works. The manifest has
 * no field for this, so the list is explicit; a dossier not on it keeps the
 * order line without a part, «not checked on the page» on the card.
 */
export const PAGE_BLOCK_DOSSIERS: ReadonlySet<string> = new Set([
  "before-after-slider",
  "content-comparison",
  "dashboard-charts",
  "data-table",
  "embla-carousel",
  "gallery-lightbox",
  "interactive-game-loop",
  "maplibre-map",
  "matter-physics-2d",
  "product-comparison",
  "qr-code",
  "three-fiber-canvas",
  "three-fiber-physics",
  "xyflow-spatial-canvas",
]);

/** The gallery's own words in any field: galleri in every form, portfolio, work samples, reference pictures, lightbox. */
const GALLERY_WORDS = String.raw`(?:(?:bild|foto)[-\s]?)?(?:galleri(?:et|er|erna)?|gallery|galleries)|portfolio[nt]?|arbetsprover(?:na)?|referensbilder(?:na)?|lightbox`;

/**
 * Placement words for a clicked function, wider than the detection vocabulary
 * (R1 on #2289): a click is already there, so a part's words can only choose
 * its place, never add it. A heading may also say what the gallery shows
 * («Tidigare arbeten», «Bilder», «Fotografier»: the omtag of pilot 2 left
 * «Tidigare arbeten» empty beside a gallery of its own). A note is read only
 * for the gallery's own words: a hero's note «länken Se tidigare arbeten» or
 * «en stor bild» is no gallery. Narrow on purpose: a part of its own beats a
 * wrong guess.
 */
const PLACEMENT_PATTERNS: Readonly<Record<string, { title: RegExp; note: RegExp }>> = {
  "gallery-lightbox": {
    title: uWordRegex(String.raw`${GALLERY_WORDS}|(?:tidigare|våra|mina|utvalda)\s+(?:arbeten|uppdrag|projekt)|bilder(?:na)?|foton(?:a)?|fotografier(?:na)?|bildvisning(?:en)?`),
    note: uWordRegex(GALLERY_WORDS),
  },
};

/**
 * How well a part names this capability: 2 for its heading, 1 for its note
 * alone, 0 for neither. The placement words come first, then the catalogue's
 * own detection words on the heading (`CAPABILITY_VOCABULARY`, vetoes included).
 * Used only to place a function the customer already clicked; a part's words
 * never add a function.
 */
function partNamesCapability(part: Pick<SketchPart, "title" | "note">, capability: string): 0 | 1 | 2 {
  const own = PLACEMENT_PATTERNS[capability];
  if (own?.title.test(part.title)) return 2;
  const entry = CAPABILITY_VOCABULARY.find((candidate) => candidate.capability === capability);
  if (entry && !entry.requiresOrderEvidence && entry.patterns.some((pattern) => pattern.test(part.title))
    && !(entry.vetoes ?? []).some((veto) => veto.test(part.title))) return 2;
  return own && part.note && own.note.test(part.note) ? 1 : 0;
}

/**
 * Capability ids the sketch's effects name without a dossier of their own
 * (`scroll-parallax`, `pointer-parallax`): the only ids outside the dossier
 * catalogue that may be built from the sketch's description.
 */
const TEXT_BUILT_CAPABILITIES: ReadonlySet<string> = new Set(
  Object.values(SKETCH_EFFECTS).flatMap((effect) => (effect.capabilityId ? [effect.capabilityId] : [])),
);

export type SketchPartDeferral = "connection" | "later-page" | "deselected" | "unknown-function";

export type ExpectedSketchPart = {
  content?: SketchContent;
  /** The sketch's part id (`p1` …), `data-sajtmaskin-part` in the built site. */
  id: string;
  kind: SketchPartKind;
  title: string;
  /** The sketch's route, or `*` for the whole site. */
  route: string;
  /** `@registry/name` of the library item, or null. */
  item: string | null;
  outcomeIfAbsent: "missing" | "deferred";
  /**
   * Why it is not built now: a connection with the customer's own account, a
   * page over this build's limit, a function the customer deselected, or a
   * function the catalogue does not know (the plan is then refused).
   */
  deferredBecause: SketchPartDeferral | null;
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
  /** True when its part is not built now (a later page or a connection). The manifest still lists it. */
  deferred: boolean;
};

export type SketchPlanReportItem = {
  key:
    | "pages"
    | "routeLine"
    | "functions"
    | "unknownFunctions"
    | "textOnlyFunctions"
    | "connections"
    | "deselections"
    | "colorMode"
    | "briefOutline";
  /** `rejected`: the start must refuse. `deferred`/`reduced`: carried later or in a smaller form. `note`: nothing is lost. */
  outcome: "deferred" | "reduced" | "rejected" | "note";
  ids: string[];
  /** Swedish, for the customer or the receipt. Ids appear only in parentheses, never in the marker form. */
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
  /**
   * The kept paths as literal orders the route plan reads
   * (`extractExplicitPathPages`), paths only: no title, so no free text. Empty with only `/`.
   */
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
  /**
   * The catalogue by id, for the functions the customer clicked before the
   * sketch that have no part in it. Without it the order names none of them
   * (the order's ban on functions outside the sketch then stands as before).
   */
  dossierById?: SketchDossierLookup;
  /** The seeds PR E read for this confirmation (`readSourceSeeds`); null without any. */
  sourceSeeds?: string | null;
};

/** What `extractExplicitPathPages` (`planning-helpers.ts`) reads as a path: ASCII only. */
const ROUTE_LINE_PATH = /^\/[a-z0-9][a-z0-9/_-]*$/;
/** The block marker's opening (`(id: x)`, `dossier-id-request.ts`), with any spacing. */
const MARKER_OPENING = /\(\s*id\s*:/giu;

const unique = (ids: string[]) => [...new Set(ids)];

function sentenceList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} och ${items.at(-1)}` : (items[0] ?? "");
}

/** Free text without the block marker's form: `(id: x)` becomes `(id x)`, which no detector reads. */
function defang(text: string): string {
  return withoutSketchAddresses(text).replace(MARKER_OPENING, "(id ");
}

/** The sketch with every free-text field cleaned of the marker form. */
function defangSketch(sketch: LibrarySketch): LibrarySketch {
  return {
    ...sketch,
    name: defang(sketch.name),
    routes: sketch.routes.map((route) => ({ ...route, title: defang(route.title) })),
    parts: sketch.parts.map((part) => ({ ...part, title: defang(part.title), note: part.note === null ? null : defang(part.note) })),
  };
}

/** A suggestion for an address the route plan can read: å, ä and ö (and other accents) as plain letters. */
function asciiPath(path: string): string {
  return path.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9/_-]/g, "-").replace(/-{2,}/g, "-");
}

function anchorFor(path: string): string {
  return path.replace(/^\/+/, "").replace(/\//g, "-");
}

function sectionsOn(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.kind === "section" && part.route === route);
}

function titled(part: SketchPart): string {
  return `«${quoted(part.title)}»`;
}

/**
 * The sketch the order text is compiled from: the kept routes and their parts,
 * the site-wide parts, without the functions that are not built (deselected or
 * unknown), and a soft-looking function whose only dossier needs an account
 * moved to the connections (built later, F2 mute).
 */
function workingSketch(sketch: LibrarySketch, kept: Set<string>, connection: Set<string>, dropped: Set<string>): LibrarySketch {
  return {
    ...sketch,
    routes: sketch.routes.filter((route) => kept.has(route.path)),
    parts: sketch.parts
      .filter((part) => (part.route === SKETCH_SITE_ROUTE || kept.has(part.route)) && !dropped.has(part.id))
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

type FunctionStatus =
  | { kind: "dossier"; id: string }
  | { kind: "text" }
  | { kind: "connection" }
  | { kind: "deselected"; id: string; label: string }
  | { kind: "unknown" };

/**
 * The plan for a frozen sketch, or null for a basis without one. Pure.
 */
export function planSketchBuild(frozen: SketchPlanInput, deps: SketchPlanDeps): SketchBuildPlanV1 | null {
  if (!frozen.basis.sketch) return null;
  const sketch = defangSketch(frozen.basis.sketch);
  const basisChoices = frozen.basis.choices;
  const excluded = new Set(basisChoices.excludedDossierIds ?? []);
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
  const unreadable = linePaths.filter((route) => !ROUTE_LINE_PATH.test(route.path));
  // Paths only: a title is free text and could carry a block marker.
  const routeLine = linePaths.length
    ? `${linePaths.map((route, index) => `${index === 0 ? "Bygg" : "bygg"} ${route.path}`).join(" och ")}.`
    : "";
  if (unreadable.length) {
    report.push({
      key: "routeLine", outcome: "rejected", ids: unreadable.map((route) => route.path),
      customerText: `${sentenceList(unreadable.map((route) => `Sidan «${quoted(route.title)}» har adressen ${route.path}`))}. `
        + "En adress kan bara ha a–z, siffror och bindestreck. Byt adress i skissen innan ni bekräftar, till exempel "
        + `${sentenceList(unreadable.map((route) => asciiPath(route.path)))}.`,
    });
  }

  // Functions: confirmed parts only, and only ids the catalogue knows. A part's own words never add one.
  const laterPage = (part: SketchPart) => part.route !== SKETCH_SITE_ROUTE && !keptPaths.has(part.route);
  const status = new Map<string, FunctionStatus>();
  for (const part of sketch.parts) {
    if (part.kind !== "capability" || !part.capabilityId) continue;
    const dossier = deps.dossierFor(part.capabilityId);
    if (part.hard || dossier?.hard) status.set(part.id, { kind: "connection" });
    else if (dossier && excluded.has(dossier.id)) status.set(part.id, { kind: "deselected", id: dossier.id, label: dossier.label });
    else if (dossier) status.set(part.id, { kind: "dossier", id: dossier.id });
    else if (TEXT_BUILT_CAPABILITIES.has(part.capabilityId)) status.set(part.id, { kind: "text" });
    else status.set(part.id, { kind: "unknown" });
  }
  const statusOf = (part: SketchPart) => status.get(part.id)?.kind ?? null;
  const connection = new Set(sketch.parts.filter((part) => statusOf(part) === "connection").map((part) => part.id));
  const dropped = new Set(sketch.parts.filter((part) => statusOf(part) === "deselected" || statusOf(part) === "unknown").map((part) => part.id));
  const deferred = (part: SketchPart) => laterPage(part) || connection.has(part.id) || dropped.has(part.id);

  // Effects keep their place in the text; an effect's block the customer deselected is left out.
  const deselectedEffects: { part: SketchPart; effect: SketchEffectId; dossierId: string }[] = [];
  const sketchDossiers = unique(sketch.parts.flatMap((part) => {
    if (deferred(part)) return [];
    const own = status.get(part.id);
    const effects = part.effects.flatMap((effect) => {
      const id = SKETCH_EFFECTS[effect.id].dossierId;
      if (!id) return [];
      if (excluded.has(id)) {
        deselectedEffects.push({ part, effect: effect.id, dossierId: id });
        return [];
      }
      return [id];
    });
    return [...(own?.kind === "dossier" ? [own.id] : []), ...effects];
  }));
  const dossierIds = unique([...(basisChoices.dossierIds ?? []), ...sketchDossiers]);
  // Leverans 4: a function the customer clicked before the sketch, with no part
  // in it (also none on a later page), is still ordered. Without a place of its
  // own it goes on the start page. One needing the customer's own account keeps
  // its own rules, so it is not named here.
  const placedInSketch = new Set([
    ...[...status.values()].flatMap((own) => ("id" in own ? [own.id] : [])),
    ...sketch.parts.flatMap((part) => part.effects.flatMap((effect) => SKETCH_EFFECTS[effect.id].dossierId ?? [])),
  ]);
  const unplaced = unique(basisChoices.dossierIds ?? [])
    .filter((id) => !excluded.has(id) && !placedInSketch.has(id))
    .flatMap((id) => {
      const dossier = deps.dossierById?.(id);
      return dossier && !dossier.hard ? [dossier] : [];
    });
  // Pilot 2 (2026-12-14): a clicked gallery and a sketch section titled «Bildgalleri» gave
  // two mounts, one per instruction. A built section whose title names the clicked function
  // is that function's place: the component goes there, once, and the part is its evidence.
  // Only a block on the page has such a place (B1 on #2289), and never a part built from a
  // library item of its own (R3: the order would ask for both). The opening part of a page
  // (its first section, or the mail sketch's `start`) is taken last: a hero that carries
  // «Fotogalleri» in the company name is not the gallery (R2). A heading beats a note
  // (omtag of pilot 2: «Tidigare arbeten» is the gallery's place).
  const opening = new Set(keptRoutes.flatMap(({ path }) => sectionsOn(sketch, path).slice(0, 1).map((part) => part.id)));
  const isOpening = (part: SketchPart) => opening.has(part.id) || part.slot === "start";
  const functionPartOf = new Map<string, SketchPart>();
  for (const dossier of unplaced) {
    if (!PAGE_BLOCK_DOSSIERS.has(dossier.id) || !dossier.capability) continue;
    const scored = sketch.parts.flatMap((candidate) => {
      if ((candidate.kind !== "section" && candidate.kind !== "component") || deferred(candidate) || candidate.source
        || [...functionPartOf.values()].includes(candidate)) return [];
      const score = partNamesCapability(candidate, dossier.capability!);
      return score ? [{ candidate, rank: (isOpening(candidate) ? 0 : 2) + score }] : [];
    });
    // Highest rank first, sketch order among equals: a later part by heading, by note, then an opening part.
    const part = scored.reduce<(typeof scored)[number] | undefined>((best, next) => (!best || next.rank > best.rank ? next : best), undefined)?.candidate;
    if (part) functionPartOf.set(dossier.id, part);
  }
  // K1 on #2284: a block with no place in the sketch gets its own expected part on the
  // start page, so the rendered check has something of its own to look for. Any other
  // function keeps the order line without a part (B1 on #2289).
  let nextPart = Math.max(sketch.nextPartNumber ?? 0, ...sketch.parts.map((part) => Number(/^p(\d+)$/.exec(part.id)?.[1] ?? 0) + 1));
  const withoutPlace = unplaced.filter((dossier) => !functionPartOf.has(dossier.id));
  const outsideSketch = withoutPlace
    .filter((dossier) => PAGE_BLOCK_DOSSIERS.has(dossier.id))
    .map((dossier) => ({ ...dossier, partId: `p${nextPart++}` }));
  const outsideNoPart = withoutPlace.filter((dossier) => !PAGE_BLOCK_DOSSIERS.has(dossier.id));
  if (dossierIds.length > MAX_INIT_DOSSIER_IDS) {
    report.push({
      key: "functions", outcome: "rejected", ids: dossierIds.slice(MAX_INIT_DOSSIER_IDS),
      customerText: `Skissen och valen ger ${dossierIds.length} funktioner, och ett bygge tar högst ${MAX_INIT_DOSSIER_IDS}. `
        + "Ta bort funktioner i skissen innan ni bekräftar.",
    });
  }
  const partsWith = (kind: FunctionStatus["kind"]) => sketch.parts.filter((part) => statusOf(part) === kind);
  const unknown = partsWith("unknown");
  if (unknown.length) {
    report.push({
      key: "unknownFunctions", outcome: "rejected", ids: unique(unknown.map((part) => part.capabilityId!)),
      customerText: `${sentenceList(unknown.map((part) => `${titled(part)} (${part.capabilityId})`))} `
        + `finns inte bland Sajtmaskins funktioner och kan inte byggas. Ta bort ${unknown.length === 1 ? "den" : "dem"} ur skissen `
        + "eller välj en funktion ur listan innan ni bekräftar.",
    });
  }
  const textOnly = partsWith("text").filter((part) => !laterPage(part));
  if (textOnly.length) {
    report.push({
      key: "textOnlyFunctions", outcome: "note", ids: unique(textOnly.map((part) => part.capabilityId!)),
      customerText: `${sentenceList(textOnly.map(titled))} har inget färdigt byggblock och byggs från skissens beskrivning.`,
    });
  }
  const connections = partsWith("connection");
  if (connections.length) {
    report.push({
      key: "connections", outcome: "deferred", ids: unique(connections.map((part) => part.capabilityId!)),
      customerText: `Kopplas senare med ert eget konto: ${sentenceList(connections.map(titled))}.`,
    });
  }

  // The customer's explicit deselection wins over the sketch, also over blocks read from a part's own code.
  const deselectedParts = partsWith("deselected");
  if (deselectedParts.length || deselectedEffects.length) {
    const lines = [
      ...deselectedParts.map((part) => {
        const own = status.get(part.id) as Extract<FunctionStatus, { kind: "deselected" }>;
        return `${titled(part)} byggs inte, eftersom ni valt bort «${quoted(own.label)}»`;
      }),
      ...deselectedEffects.map(({ part, effect }) =>
        `${titled(part)} får «${SKETCH_EFFECTS[effect].label}» utan det färdiga blocket ni valt bort`),
    ];
    report.push({
      key: "deselections", outcome: "reduced",
      ids: unique([...deselectedParts.map((part) => (status.get(part.id) as { id: string }).id), ...deselectedEffects.map((item) => item.dossierId)]),
      customerText: `Ert bortval gäller före skissen: ${sentenceList(lines)}.`,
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

  // Text: the locked sketch, kept pages only, colour mode left out. Every free
  // text in it went through `defangSketch`; the plan adds no block marker here.
  const working = workingSketch(sketch, keptPaths, connection, dropped);
  // Only a source actually used in this build can conflict. The confirmation
  // renders this same report before accepting an order (sketchPlanCapacity).
  if (excluded.has(GALLERY_ID)) {
    const conflicts = working.parts.filter((part) => !part.hard && part.source &&
      /(?:^|[-_])(?:gallery|lightbox)(?:[-_0-9]|$)/iu.test(part.source.name));
    if (conflicts.length) report.push({
      key: "deselections", outcome: "rejected", ids: conflicts.map((part) => part.id),
      customerText: `Bildgalleri är bortvalt. Ta bort byggblocket i «${quoted(conflicts[0].title)}» eller välj bildgalleri under Funktioner och utseende.`,
    });
  }
  const directive = withoutColourMode(compileSketchDirective(working), working);
  const orderText = [
    `LOCKED SKETCH (confirmed by the customer, basis revision ${frozen.revision})`,
    "Build exactly the pages, sections and parts below, in the order given. The sketch wins over any other page plan, "
      + "brief or guess: add no pages, sections or functions it does not list, "
      + (withoutPlace.length ? "except the CONFIRMED FUNCTIONS OUTSIDE THE SKETCH below, " : "")
      + "and leave none of its parts out.",
    "",
    sketchOrderText(directive),
    ...(excluded.has(GALLERY_ID) && working.parts.some((part) => sketchContent(part) === "gallery")
      ? ["The customer excluded the gallery. Use existing generic blocks only as static layout. Omit the gallery and lightbox even if mentioned in the notes."] : []),
    ...working.parts.flatMap((part) => part.kind === "section" && !part.source &&
      ![...functionPartOf.values()].some((placed) => placed.id === part.id) &&
      !working.parts.some((child) => child.parentId === part.id && child.source)
      ? [`Layout for ${part.id}: ${sectionInstruction(part, excluded.has(GALLERY_ID))}`] : []),
    ...(functionPartOf.size
      ? ["", "CONFIRMED FUNCTIONS IN A SKETCH PART: the customer chose these before the sketch, and the part named here is "
        + "that function. Render the function's own component (Confirmed Functions To Mount) inside that part, once, and "
        + "nowhere else; add no separate section for it: "
        + `${[...functionPartOf].map(([id, part]) => `${unplaced.find((dossier) => dossier.id === id)!.label} (${id}) in ${part.id} «${quoted(part.title)}»`).join(", ")}.`]
      : []),
    ...(withoutPlace.length
      ? ["", "CONFIRMED FUNCTIONS OUTSIDE THE SKETCH: the customer chose these before the sketch and they have no part in it. "
        + "Build each one on the start page (/) as its own section after the sketch's sections, with the function's own "
        + `component (Confirmed Functions To Mount)${outsideSketch.length
          ? `, once, and put ${PART_ATTRIBUTE}="<part>" on that section's root element: `
            + outsideSketch.map((dossier) => `${dossier.label} (${dossier.id}) as part ${dossier.partId}`).join(", ")
          : ""}${outsideNoPart.length
          ? `${outsideSketch.length ? "; without a part marker" : ""}: ${outsideNoPart.map((dossier) => `${dossier.label} (${dossier.id})`).join(", ")}`
          : ""}.`]
      : []),
    ...(deselectedEffects.length
      ? ["", `DESELECTED BLOCKS: the customer deselected ${unique(deselectedEffects.map((item) => item.dossierId)).join(", ")}. `
        + "Do not install or import them; build the effects that name them by hand, without the block."]
      : []),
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
  const functionIn = new Map([...functionPartOf].map(([id, part]) => [part.id, id]));
  const sketchParts: ExpectedSketchPart[] = sketch.parts.map((part) => {
    const own = statusOf(part);
    const deferredBecause: SketchPartDeferral | null = own === "connection" ? "connection"
      : own === "unknown" ? "unknown-function"
      : own === "deselected" ? "deselected"
      : laterPage(part) ? "later-page"
      : null;
    const dossier = status.get(part.id);
    const content = sketchContent(part);
    const dossierId = !deferredBecause && dossier?.kind === "dossier" ? dossier.id : functionIn.get(part.id) ?? null;
    return {
      id: part.id,
      kind: part.kind,
      title: part.title,
      ...(content && (content !== "gallery" || (!excluded.has(GALLERY_ID) && dossierId !== GALLERY_ID)) && { content }),
      route: part.route,
      item: part.source ? libraryItemId(part.source) : null,
      outcomeIfAbsent: deferredBecause ? "deferred" : "missing",
      deferredBecause,
      mount: mountOf(part),
      capabilityId: part.capabilityId,
      dossierId,
    };
  });
  const parts: ExpectedSketchPart[] = [
    ...sketchParts,
    ...outsideSketch.map((dossier): ExpectedSketchPart => ({
      id: dossier.partId,
      kind: "section",
      title: dossier.label,
      route: "/",
      item: null,
      outcomeIfAbsent: "missing",
      deferredBecause: null,
      mount: { route: "/", sectionId: dossier.partId, shown: "inline" },
      capabilityId: dossier.capability ?? null,
      dossierId: dossier.id,
    })),
  ];
  const effects: ExpectedSketchEffect[] = sketch.parts.flatMap((part) => {
    const later = deferred(part);
    return sortEffects(part.effects).map((effect) => {
      const id = SKETCH_EFFECTS[effect.id].dossierId;
      return {
        part: part.id,
        effect: effect.id,
        enabled: effect.enabled,
        dossierId: later || !id || excluded.has(id) ? null : id,
        deferred: later,
      };
    });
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
    pinnedFiles: [{ path: SITE_EFFECTS_PATH, content: renderSiteEffectsModule(frozen.basis.sketch) }],
    expect: { parts, effects },
    report,
  };
}

/** A rejected item: the start must refuse, never send a cut plan. */
export function sketchPlanRejects(plan: Pick<SketchBuildPlanV1, "report">): boolean {
  return plan.report.some((item) => item.outcome === "rejected");
}

export type SketchPlanCapacity = {
  orderChars: number;
  /** The route line joins the customer's message (`preparedCreateRequest`). */
  routeLineChars: number;
  outlineChars: number;
  /** The confirmed clicks with the sketch's functions: `choices.dossierIds`. */
  dossierIds: string[];
  report: SketchPlanReportItem[];
  rejects: boolean;
};

/**
 * What the sketch build asks of the confirmation, from an unconfirmed basis
 * (for PR F's capacity check, S4): the order text's length and the plan's
 * report, so the customer sees a refusal before confirming, not at the start.
 * Null for a basis without a sketch. Pure; the revision only changes the
 * header's digits.
 */
export function sketchPlanCapacity(
  basis: PreparationBasisV1,
  revision: number,
  deps: Pick<SketchPlanDeps, "dossierFor" | "dossierById">,
): SketchPlanCapacity | null {
  const plan = planSketchBuild({ id: "", revision, digest: "", basis }, deps);
  if (!plan) return null;
  return {
    orderChars: plan.orderText.length,
    routeLineChars: plan.routeLine.length,
    outlineChars: plan.briefOutline.length,
    dossierIds: plan.choices.dossierIds ?? [],
    report: plan.report,
    rejects: sketchPlanRejects(plan),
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
