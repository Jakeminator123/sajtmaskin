/**
 * The sketch on the workbench ("skissbordet"): what the customer and Alina
 * have put together, in order, before the real site is built.
 *
 * Every part is marked with where it came from, which effects it carries and
 * which soft design tokens apply, so that a part can be taken back, re-modelled
 * or have one effect switched off, on the sketch and later in the built site.
 *
 * Client-safe: types and constants only.
 */

import type { LibraryItemRef } from "../contract";

/**
 * The order of site creation. A later phase can need an earlier one
 * (a chart needs a section to sit in), never the other way round.
 */
export const SKETCH_PHASES = [
  "structure",
  "sections",
  "components",
  "style",
  "effects",
  "functions",
  "connections",
] as const;
export type SketchPhase = (typeof SKETCH_PHASES)[number];

export const SKETCH_PHASE_LABEL: Record<SketchPhase, string> = {
  structure: "Grund",
  sections: "Sektioner",
  components: "Komponenter",
  style: "Stil",
  effects: "Effekter",
  functions: "Funktioner",
  connections: "Kopplingar",
};

export const SKETCH_PART_KINDS = [
  "section",
  "component",
  "chart",
  "modal",
  "effect",
  "capability",
] as const;
export type SketchPartKind = (typeof SKETCH_PART_KINDS)[number];

export const SKETCH_PART_KIND_LABEL: Record<SketchPartKind, string> = {
  section: "Sektion",
  component: "Komponent",
  chart: "Diagram",
  modal: "Modal",
  effect: "Effekt",
  capability: "Funktion",
};

/**
 * Effects a part can carry. The ids follow the customer capability catalogue
 * where one exists (`scroll-parallax`, `pointer-parallax`, `scroll-story`).
 */
export const SKETCH_EFFECT_IDS = [
  "scroll-parallax",
  "pointer-parallax",
  "scroll-reveal",
  "scroll-story",
  "marquee",
  "animated-text",
  "animated-background",
  "hover-motion",
  "count-up",
  "page-transition",
  "smooth-scroll",
  "three-d",
] as const;
export type SketchEffectId = (typeof SKETCH_EFFECT_IDS)[number];

export interface SketchEffectDefinition {
  id: SketchEffectId;
  /** Short Swedish name for the chip. */
  label: string;
  /** One Swedish sentence about what the visitor sees. */
  about: string;
  /** Whether the effect acts on one section or on the whole site. */
  scope: "section" | "site" | "either";
  /** Matching id in the customer capability catalogue, when there is one. */
  capabilityId: string | null;
  /** Soft dossier that already ships this effect, when there is one. */
  dossierId: string | null;
}

export const SKETCH_EFFECTS: Record<SketchEffectId, SketchEffectDefinition> = {
  "scroll-parallax": {
    id: "scroll-parallax",
    label: "Parallax",
    about: "Bild och bakgrund rör sig olika fort när besökaren scrollar.",
    scope: "section",
    capabilityId: "scroll-parallax",
    dossierId: null,
  },
  "pointer-parallax": {
    id: "pointer-parallax",
    label: "Muspekarparallax",
    about: "Innehållet lutar eller flyttar sig efter muspekaren.",
    scope: "section",
    capabilityId: "pointer-parallax",
    dossierId: null,
  },
  "scroll-reveal": {
    id: "scroll-reveal",
    label: "Tona in vid scroll",
    about: "Innehållet tonar eller glider in när det kommer i bild.",
    scope: "either",
    capabilityId: "motion",
    dossierId: "motion-reveal",
  },
  "scroll-story": {
    id: "scroll-story",
    label: "Scrollberättelse",
    about: "Sektionen stannar kvar medan stegen byts under scrollningen.",
    scope: "section",
    capabilityId: "scroll-story",
    dossierId: "scroll-story-orchestrator",
  },
  marquee: {
    id: "marquee",
    label: "Rullande rad",
    about: "Logotyper eller omdömen rullar förbi i en rad.",
    scope: "section",
    capabilityId: null,
    dossierId: null,
  },
  "animated-text": {
    id: "animated-text",
    label: "Animerad text",
    about: "Rubriken skrivs fram, växlar ord eller får en ljuseffekt.",
    scope: "section",
    capabilityId: null,
    dossierId: null,
  },
  "animated-background": {
    id: "animated-background",
    label: "Rörlig bakgrund",
    about: "Bakgrunden rör sig: ljusstrålar, partiklar, rutnät eller toningar.",
    scope: "section",
    capabilityId: null,
    dossierId: null,
  },
  "hover-motion": {
    id: "hover-motion",
    label: "Rörelse vid hovring",
    about: "Kort och knappar lyfter, lutar eller lyser när pekaren är över dem.",
    scope: "either",
    capabilityId: "motion",
    dossierId: "motion-reveal",
  },
  "count-up": {
    id: "count-up",
    label: "Räknande siffror",
    about: "Siffror räknar upp till sitt värde när de kommer i bild.",
    scope: "section",
    capabilityId: null,
    dossierId: null,
  },
  "page-transition": {
    id: "page-transition",
    label: "Sidövergång",
    about: "Mjuk övergång när besökaren går mellan sidor.",
    scope: "site",
    capabilityId: null,
    dossierId: null,
  },
  "smooth-scroll": {
    id: "smooth-scroll",
    label: "Mjuk scroll",
    about: "Scrollningen får en mjukare, tyngre känsla på hela sajten.",
    scope: "site",
    capabilityId: null,
    dossierId: null,
  },
  "three-d": {
    id: "three-d",
    label: "3D",
    about: "En tredimensionell scen eller ett objekt som går att vrida.",
    scope: "section",
    capabilityId: null,
    dossierId: "three-fiber-canvas",
  },
};

export interface SketchEffectState {
  id: SketchEffectId;
  /** Off keeps the mark and the code, so it can be switched on again without a rebuild. */
  enabled: boolean;
  /** Strength 0–1; null leaves the effect's own default. */
  level: number | null;
  /** `source`: found in the part's own code. `added`: put on by Alina or the customer. */
  origin: "source" | "added";
}

export const SKETCH_MOTION_LEVELS = ["off", "minimal", "moderate", "lively"] as const;
export type SketchMotionLevel = (typeof SKETCH_MOTION_LEVELS)[number];

export const SKETCH_RADII = ["none", "sm", "md", "lg", "xl"] as const;
export type SketchRadius = (typeof SKETCH_RADII)[number];

export const SKETCH_DENSITIES = ["compact", "regular", "airy"] as const;
export type SketchDensity = (typeof SKETCH_DENSITIES)[number];

/**
 * Soft design tokens for the whole site. Null means "not decided": the build
 * keeps whatever the look gives. Colours are CSS colours (hex or oklch).
 */
export interface SketchTokens {
  mode: "light" | "dark";
  primary: string | null;
  accent: string | null;
  background: string | null;
  radius: SketchRadius | null;
  /** Display names of Google fonts, as in the builder's font registry. */
  fontHeading: string | null;
  fontBody: string | null;
  density: SketchDensity | null;
  /** `off` switches every effect off without removing its mark. */
  motion: SketchMotionLevel;
}

/** Token overrides for one part. Unset keys follow the site. */
export type SketchPartTokens = Partial<Pick<SketchTokens, "primary" | "accent" | "background" | "radius">>;

/** Route value for a part that belongs to the whole site (an effect or a function). */
export const SKETCH_SITE_ROUTE = "*";

export interface SketchPart {
  /** `p1`, `p2` … Never reused within a sketch. It becomes `data-sajtmaskin-part` in the built site. */
  id: string;
  kind: SketchPartKind;
  /** Swedish label the customer sees. */
  title: string;
  /** Route path, or `*` for the whole site. */
  route: string;
  /** The section a component, chart, modal or effect sits in or acts on; null at page or site level. */
  parentId: string | null;
  /** Plan part of the mail sketch (`start`, `tjanster`, `kontakt` …) when the section matches one. */
  slot: string | null;
  /** Selected mail header layout. Independent of editable text and palette. */
  heroLayout?: 0 | 1 | 2;
  /** The library item the part is built from; null for a free description. */
  source: LibraryItemRef | null;
  /** Capability id, for parts of kind `capability`. */
  capabilityId: string | null;
  /** True for a function that needs an external account or keys: it is kept in the connections lane. */
  hard: boolean;
  effects: SketchEffectState[];
  tokens: SketchPartTokens;
  /** The customer's wish or Alina's note about adaptation. */
  note: string | null;
  addedBy: "alina" | "customer";
}

export interface SketchRoute {
  path: string;
  title: string;
}

export interface SketchLogEntry {
  revision: number;
  by: "alina" | "customer";
  /** What happened, in Swedish, e.g. "Lade till Prislista under Hero". */
  label: string;
}

export interface LibrarySketch {
  version: 1;
  /** Business or project name. */
  name: string;
  routes: SketchRoute[];
  /**
   * Every part. Sections of one route appear in page order; a child part
   * comes after its section. Use the helpers in `./operations` to read order.
   */
  parts: SketchPart[];
  tokens: SketchTokens;
  /** Goes up by one for every applied operation. */
  revision: number;
  /** Number for the next part id. */
  nextPartNumber: number;
  /** Newest last; at most `SKETCH_LIMITS.logEntries`. */
  log: SketchLogEntry[];
}

export const SKETCH_LIMITS = {
  routes: 8,
  parts: 60,
  sectionsPerRoute: 14,
  opsPerCall: 12,
  logEntries: 40,
  titleChars: 80,
  noteChars: 600,
} as const;

/** Where a new or moved part goes: after the part with this id, or first/last in its place. */
export type SketchPosition = string | "start" | "end";

export type SketchOp =
  | { op: "add_route"; path: string; title: string }
  | { op: "remove_route"; path: string }
  | {
      op: "add_part";
      kind: SketchPartKind;
      title: string;
      /** Defaults to the parent's route, else `/` (or `*` for a site-wide effect or function). */
      route?: string;
      parentId?: string | null;
      slot?: string | null;
      source?: LibraryItemRef | null;
      capabilityId?: string | null;
      hard?: boolean;
      effects?: { id: SketchEffectId; enabled?: boolean; level?: number | null; origin?: "source" | "added" }[];
      tokens?: SketchPartTokens;
      note?: string | null;
      after?: SketchPosition;
    }
  | { op: "remove_part"; id: string }
  | { op: "move_part"; id: string; after: SketchPosition }
  | {
      op: "update_part";
      id: string;
      title?: string;
      note?: string | null;
      slot?: string | null;
      source?: LibraryItemRef | null;
      tokens?: SketchPartTokens;
    }
  | {
      op: "set_effect";
      /** One part, or null for every part that carries the effect. */
      partId: string | null;
      effect: SketchEffectId;
      enabled: boolean;
      level?: number | null;
    }
  | { op: "set_tokens"; tokens: Partial<SketchTokens> }
  | { op: "set_name"; name: string };

export type SketchOpResult =
  | {
      ok: true;
      sketch: LibrarySketch;
      /** Swedish log line for what happened. */
      label: string;
      /** Ids of parts the operation removed, children included. */
      removed: string[];
    }
  | {
      ok: false;
      /** Swedish reason the customer can read, e.g. "Lägg först till sektionen som diagrammet ska ligga i." */
      reason: string;
      /** The phase that has to come first, when that is the reason. */
      needs: SketchPhase | null;
    };

export interface SketchPhaseStatus {
  phase: SketchPhase;
  label: string;
  /** `locked`: an earlier phase is missing. `open`: can be worked on. `done`: has content. */
  state: "locked" | "open" | "done";
  /** Parts (or routes, or decided tokens) in the phase. */
  count: number;
  /** Swedish hint about the next sensible step in the phase. */
  hint: string;
}
