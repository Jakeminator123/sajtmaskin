/**
 * The order of site creation on the sketch, in one place: what an operation
 * needs before it can be applied, which phase is open, and when the sketch is
 * ready to build.
 *
 * `resolveSketchOp` validates an operation and resolves everything it needs
 * (default route, parent, position, cleaned text, merged effects) into a plan.
 * `applySketchOp` (`./operations`) only carries the plan out, so the rules live
 * here and nowhere else.
 *
 * Phase rules (the customer sees them as one row of steps):
 * - structure ("Grund"): never locked. Done when the site has a name, more than
 *   the start page, or any section (a one-page site with content is a decided
 *   structure). Count: pages.
 * - sections: open from the start, done with one section anywhere.
 * - components and effects: locked until a section exists (a component, chart
 *   or modal sits in a section; effects come after the sections).
 * - style: always open, done when any token differs from a new sketch's.
 * - functions: open once a page exists (always, the start page cannot go),
 *   done with one soft capability.
 * - connections: always open, its own lane, done with one hard capability.
 *   Nothing in it ever blocks another phase or the build.
 *
 * Client-safe.
 */

import type { LibraryItemRef } from "../contract";
import {
  SKETCH_EFFECTS,
  SKETCH_EFFECT_IDS,
  SKETCH_LIMITS,
  SKETCH_PART_KINDS,
  SKETCH_PHASES,
  SKETCH_PHASE_LABEL,
  SKETCH_RADII,
  SKETCH_DENSITIES,
  SKETCH_MOTION_LEVELS,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchEffectId,
  type SketchEffectState,
  type SketchOp,
  type SketchPart,
  type SketchPartKind,
  type SketchPartTokens,
  type SketchPhase,
  type SketchPhaseStatus,
  type SketchPosition,
  type SketchRoute,
  type SketchTokens,
} from "./model";
import { decidedTokenKeys, isSketchColour, isSketchFont } from "./tokens";

/**
 * Plan parts of the mail sketch a section may be tied to (`slot`). Mirrors
 * `AlinaPlanPartId` in `src/lib/kostnadsfri/alina-plan.ts`; a parity test
 * holds the two together, since client code here must not import that module.
 */
export const SKETCH_SLOTS = [
  "start",
  "tjanster",
  "utbud",
  "sortiment",
  "lediga",
  "projekt",
  "kunder",
  "arbetssatt",
  "offert",
  "bokning",
  "omrade",
  "hitta",
  "om-oss",
  "faq",
  "kontakt",
] as const;

export type SketchFailure = { ok: false; reason: string; needs: SketchPhase | null };

/** Where a new or moved part goes inside its group, resolved against existing parts. */
export type ResolvedPosition = "start" | "end" | { after: string };

/** Swedish words for the fields `update_part` changed. */
export type UpdatedField = "namn" | "anteckning" | "plats i planen" | "källa" | "stil";

export type SketchOpPlan =
  | { op: "add_route"; route: SketchRoute }
  | { op: "remove_route"; route: SketchRoute; removed: string[] }
  | { op: "add_part"; part: Omit<SketchPart, "id" | "addedBy">; after: ResolvedPosition; parent: SketchPart | null }
  | { op: "remove_part"; part: SketchPart; removed: string[] }
  | { op: "move_part"; part: SketchPart; after: ResolvedPosition }
  | { op: "update_part"; part: SketchPart; next: SketchPart; changed: UpdatedField[] }
  | {
      op: "set_effect";
      effect: SketchEffectId;
      enabled: boolean;
      /** Undefined keeps each part's level; null resets it. */
      level: number | null | undefined;
      targets: { part: SketchPart; added: boolean }[];
    }
  | { op: "set_tokens"; tokens: SketchTokens; changed: (keyof SketchTokens)[] }
  | { op: "set_name"; name: string };

const KIND_NOUN: Record<SketchPartKind, string> = {
  section: "sektionen",
  component: "komponenten",
  chart: "diagrammet",
  modal: "modalen",
  effect: "effekten",
  capability: "funktionen",
};

export function sketchKindNoun(kind: SketchPartKind): string {
  return KIND_NOUN[kind];
}

function fail(reason: string, needs: SketchPhase | null = null): SketchFailure {
  return { ok: false, reason, needs };
}

/* ------------------------------------------------------------------ */
/* Cleaning                                                            */
/* ------------------------------------------------------------------ */

/** One line: control characters and line breaks become spaces. */
export function cleanSketchTitle(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001F\u007F\s]+/g, " ").trim().slice(0, SKETCH_LIMITS.titleChars).trim()
    : "";
}

/** Keeps the note's own line breaks; other control characters become spaces. */
export function cleanSketchNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const note = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .trim()
    .slice(0, SKETCH_LIMITS.noteChars)
    .trim();
  return note || null;
}

const ROUTE_PATH = /^\/(?:[\p{Ll}\p{N}][\p{Ll}\p{N}-]*(?:\/[\p{Ll}\p{N}][\p{Ll}\p{N}-]*)*)?$/u;

/** `/priser`, `/om-oss/team`; a missing leading slash is added; null when the path cannot be a page address. */
export function normalizeSketchRoutePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let path = value.trim().toLowerCase();
  if (!path) return null;
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return path.length <= 60 && ROUTE_PATH.test(path) ? path : null;
}

export function sameSource(a: LibraryItemRef | null, b: LibraryItemRef | null): boolean {
  return Boolean(a && b && a.registry === b.registry && a.name === b.name);
}

function sourceId(ref: LibraryItemRef): string {
  return `${ref.registry}/${ref.name}`;
}

/** Level 0–1 with two decimals; null for anything that is not a finite number. */
export function clampEffectLevel(level: unknown): number | null {
  if (typeof level !== "number" || !Number.isFinite(level)) return null;
  return Math.round(Math.min(1, Math.max(0, level)) * 100) / 100;
}

const EFFECT_ORDER = new Map<string, number>(SKETCH_EFFECT_IDS.map((id, index) => [id, index]));

export function sortEffects(effects: SketchEffectState[]): SketchEffectState[] {
  return [...effects].sort((a, b) => (EFFECT_ORDER.get(a.id) ?? 99) - (EFFECT_ORDER.get(b.id) ?? 99));
}

function isEffectId(value: unknown): value is SketchEffectId {
  return typeof value === "string" && EFFECT_ORDER.has(value);
}

function effectName(id: SketchEffectId): string {
  return `«${SKETCH_EFFECTS[id].label}»`;
}

/** The same effect twice on one part is merged: later fields win, `source` origin wins. */
function mergeEffects(
  input: ReadonlyArray<{ id: SketchEffectId; enabled?: boolean; level?: number | null; origin?: "source" | "added" }>,
): SketchEffectState[] | SketchFailure {
  const byId = new Map<SketchEffectId, SketchEffectState>();
  for (const entry of input) {
    if (!isEffectId(entry?.id)) return fail(`«${String(entry?.id)}» är ingen känd effekt.`);
    const previous = byId.get(entry.id);
    byId.set(entry.id, {
      id: entry.id,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : (previous?.enabled ?? true),
      level: entry.level === undefined ? (previous?.level ?? null) : clampEffectLevel(entry.level),
      origin: entry.origin === "source" || previous?.origin === "source" ? "source" : "added",
    });
  }
  return sortEffects([...byId.values()]);
}

type PartPlace = Pick<SketchPart, "kind" | "route" | "parentId">;

/** Whether an effect someone puts on a part fits the effect's scope. */
function effectFits(effect: SketchEffectId, place: PartPlace): boolean {
  const scope = SKETCH_EFFECTS[effect].scope;
  if (scope === "site") return place.route === SKETCH_SITE_ROUTE;
  if (scope === "section") return place.kind === "section" || place.parentId !== null;
  return true;
}

/** A connection is built later in its own step, so an effect on it would be marked but never built. */
const HARD_EFFECT_REASON = "En koppling byggs senare i ett eget steg och kan inte bära effekter. Lägg effekten på en sektion.";

function misfitReason(effect: SketchEffectId): string {
  return SKETCH_EFFECTS[effect].scope === "site"
    ? `${effectName(effect)} gäller hela sajten och kan inte läggas på en enskild del.`
    : `${effectName(effect)} verkar på en sektion. Lägg den på en sektion eller på något i en sektion.`;
}

function cleanPartTokens(input: SketchPartTokens | undefined, base: SketchPartTokens = {}): SketchPartTokens | SketchFailure {
  const next: SketchPartTokens = { ...base };
  if (!input) return next;
  for (const key of ["primary", "accent", "background"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) {
      delete next[key];
      continue;
    }
    if (typeof value !== "string" || !isSketchColour(value)) return fail(`«${String(value)}» är ingen färg som går att använda.`);
    next[key] = value.trim();
  }
  if (input.radius !== undefined) {
    if (input.radius === null) delete next.radius;
    else if ((SKETCH_RADII as readonly string[]).includes(input.radius)) next.radius = input.radius;
    else return fail(`«${String(input.radius)}» är ingen rundning som går att använda.`);
  }
  return next;
}

function samePartTokens(a: SketchPartTokens, b: SketchPartTokens): boolean {
  const keys = ["primary", "accent", "background", "radius"] as const;
  return keys.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

function partById(sketch: LibrarySketch, id: unknown): SketchPart | null {
  return typeof id === "string" ? (sketch.parts.find((part) => part.id === id) ?? null) : null;
}

function routeByPath(sketch: LibrarySketch, path: string): SketchRoute | null {
  return sketch.routes.find((route) => route.path === path) ?? null;
}

function sectionsOn(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.kind === "section" && part.route === route);
}

function childrenOf(sketch: LibrarySketch, id: string): SketchPart[] {
  return sketch.parts.filter((part) => part.parentId === id);
}

function looseOn(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.route === route && part.kind !== "section" && part.parentId === null);
}

function hasSection(sketch: LibrarySketch): boolean {
  return sketch.parts.some((part) => part.kind === "section");
}

/** The ids removed with a part: the part and, for a section, everything in it, in sketch order. */
function cascade(sketch: LibrarySketch, ids: Set<string>): string[] {
  let grew = true;
  while (grew) {
    grew = false;
    for (const part of sketch.parts) {
      if (part.parentId && ids.has(part.parentId) && !ids.has(part.id)) {
        ids.add(part.id);
        grew = true;
      }
    }
  }
  return sketch.parts.filter((part) => ids.has(part.id)).map((part) => part.id);
}

function pageName(sketch: LibrarySketch, path: string): string {
  return `«${routeByPath(sketch, path)?.title ?? path}»`;
}

/* ------------------------------------------------------------------ */
/* Positions                                                           */
/* ------------------------------------------------------------------ */

type Group =
  | { kind: "sections"; route: string }
  | { kind: "children"; parent: SketchPart }
  | { kind: "loose"; route: string };

export function groupMembers(sketch: LibrarySketch, group: Group): SketchPart[] {
  if (group.kind === "sections") return sectionsOn(sketch, group.route);
  if (group.kind === "children") return childrenOf(sketch, group.parent.id);
  return looseOn(sketch, group.route);
}

function resolvePosition(
  sketch: LibrarySketch,
  after: SketchPosition | undefined,
  group: Group,
  selfId: string | null,
): ResolvedPosition | SketchFailure {
  if (after === undefined || after === "end") return "end";
  if (after === "start") return "start";
  if (after === selfId) return fail("En del kan inte flyttas efter sig själv.");
  const target = partById(sketch, after);
  if (!target) return fail("Delen som den skulle ligga efter finns inte på skissen.");
  const members = groupMembers(sketch, group);
  if (members.some((member) => member.id === target.id)) return { after: target.id };
  if (group.kind === "sections") {
    // After something inside a section means after that section.
    const parent = target.parentId ? partById(sketch, target.parentId) : null;
    if (parent && parent.id === selfId) return fail("En del kan inte flyttas efter sig själv.");
    if (parent && parent.kind === "section" && parent.route === group.route) return { after: parent.id };
    return fail(`«${target.title}» ligger inte på samma sida.`);
  }
  if (group.kind === "children") {
    if (target.id === group.parent.id) return "start";
    return fail(`«${target.title}» ligger inte i sektionen «${group.parent.title}».`);
  }
  return fail(`«${target.title}» ligger inte på samma ställe.`);
}

function groupOf(part: SketchPart, sketch: LibrarySketch): Group {
  if (part.kind === "section") return { kind: "sections", route: part.route };
  const parent = part.parentId ? partById(sketch, part.parentId) : null;
  return parent ? { kind: "children", parent } : { kind: "loose", route: part.route };
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

type AddPartOp = Extract<SketchOp, { op: "add_part" }>;

function effectPartScope(effects: SketchEffectState[]): "section" | "site" | "either" | "mixed" {
  const scopes = new Set(effects.map((effect) => SKETCH_EFFECTS[effect.id].scope));
  if (scopes.has("site") && scopes.has("section")) return "mixed";
  if (scopes.has("site")) return "site";
  if (scopes.has("section")) return "section";
  return "either";
}

function resolveSlot(
  sketch: LibrarySketch,
  slot: unknown,
  place: { kind: SketchPartKind; route: string },
  selfId: string | null,
): string | null | SketchFailure {
  if (slot === undefined || slot === null || slot === "") return null;
  if (place.kind !== "section") return fail("Bara en sektion kan knytas till en del av planen.");
  if (typeof slot !== "string" || !(SKETCH_SLOTS as readonly string[]).includes(slot)) {
    return fail(`«${String(slot)}» är ingen del av planen.`);
  }
  const taken = sectionsOn(sketch, place.route).find((section) => section.slot === slot && section.id !== selfId);
  if (taken) return fail(`Sidan ${pageName(sketch, place.route)} har redan en sektion för den delen av planen: «${taken.title}».`);
  return slot;
}

function resolveSource(value: unknown): LibraryItemRef | null | SketchFailure {
  if (value === undefined || value === null) return null;
  const ref = value as Partial<LibraryItemRef>;
  if (typeof ref.registry !== "string" || !ref.registry.trim() || typeof ref.name !== "string" || !ref.name.trim()) {
    return fail("Källan i biblioteket saknar register eller namn.");
  }
  const clean: LibraryItemRef = { registry: ref.registry.trim(), name: ref.name.trim() };
  if (typeof ref.style === "string" && ref.style.trim()) clean.style = ref.style.trim();
  return clean;
}

/** The same library item twice in one section is refused. */
function duplicateSource(
  sketch: LibrarySketch,
  section: SketchPart,
  source: LibraryItemRef | null,
  selfId: string | null,
): SketchFailure | null {
  if (!source) return null;
  const members = [section, ...childrenOf(sketch, section.id)].filter((member) => member.id !== selfId);
  return members.some((member) => sameSource(member.source, source))
    ? fail(`«${sourceId(source)}» finns redan i sektionen «${section.title}».`)
    : null;
}

function isFailure(value: unknown): value is SketchFailure {
  return Boolean(value && typeof value === "object" && (value as SketchFailure).ok === false);
}

function resolveAddPart(sketch: LibrarySketch, op: AddPartOp): SketchOpPlan | SketchFailure {
  if (!(SKETCH_PART_KINDS as readonly string[]).includes(op.kind)) return fail("Okänd sorts del.");
  const kind = op.kind;
  const title = cleanSketchTitle(op.title);
  if (!title) return fail("Ge delen ett namn.");
  if (sketch.parts.length >= SKETCH_LIMITS.parts) {
    return fail(`Skissen har redan ${SKETCH_LIMITS.parts} delar, och fler får inte plats. Ta bort något först.`);
  }
  const effects = mergeEffects(op.effects ?? []);
  if (isFailure(effects)) return effects;

  // Parent
  let parent: SketchPart | null = null;
  if (op.parentId !== undefined && op.parentId !== null) {
    parent = partById(sketch, op.parentId);
    if (!parent) return fail("Sektionen som delen skulle ligga i finns inte på skissen.", "sections");
    if (kind === "section") return fail("En sektion kan inte ligga i en annan sektion.");
    if (parent.kind !== "section") {
      return fail(`«${parent.title}» är ingen sektion. Välj en sektion att lägga ${KIND_NOUN[kind]} i.`, "sections");
    }
  }

  // Route as asked
  let askedRoute: string | null = null;
  if (op.route !== undefined && op.route !== null && op.route !== "") {
    if (op.route === SKETCH_SITE_ROUTE) askedRoute = SKETCH_SITE_ROUTE;
    else {
      askedRoute = normalizeSketchRoutePath(op.route);
      if (!askedRoute || !routeByPath(sketch, askedRoute)) {
        return fail(`Sidan ${String(op.route)} finns inte på skissen. Lägg till sidan först.`, "structure");
      }
    }
    if (parent && askedRoute !== parent.route) return fail(`Sektionen «${parent.title}» ligger på en annan sida.`);
  }

  const hard = kind === "capability" && op.hard === true;
  if (hard && effects.length > 0) return fail(HARD_EFFECT_REASON);
  let route = "/";
  switch (kind) {
    case "section": {
      route = askedRoute ?? "/";
      if (route === SKETCH_SITE_ROUTE) return fail("En sektion måste ligga på en sida, inte på hela sajten.");
      if (!routeByPath(sketch, route)) return fail(`Sidan ${route} finns inte på skissen. Lägg till sidan först.`, "structure");
      if (sectionsOn(sketch, route).length >= SKETCH_LIMITS.sectionsPerRoute) {
        return fail(`Sidan ${pageName(sketch, route)} har redan ${SKETCH_LIMITS.sectionsPerRoute} sektioner, och fler får inte plats.`);
      }
      break;
    }
    case "component":
    case "chart":
    case "modal": {
      route = parent?.route ?? askedRoute ?? "/";
      if (!parent) {
        if (route === SKETCH_SITE_ROUTE || sectionsOn(sketch, route).length === 0) {
          const page = route === SKETCH_SITE_ROUTE ? "på en sida" : `på sidan ${pageName(sketch, route)}`;
          return fail(`Lägg först till en sektion ${page} som ${KIND_NOUN[kind]} ska ligga i.`, "sections");
        }
        return fail(`Välj vilken sektion ${KIND_NOUN[kind]} ska ligga i.`, "sections");
      }
      break;
    }
    case "effect": {
      if (effects.length === 0 && !op.source) return fail("Säg vilken effekt det gäller.");
      if (!hasSection(sketch)) return fail("Lägg först till en sektion. Effekter kommer efter sektionerna.", "sections");
      const scope = effectPartScope(effects);
      if (scope === "mixed") {
        return fail("En effekt för en sektion och en för hela sajten kan inte vara samma del. Lägg till dem var för sig.");
      }
      if (scope === "site") {
        const first = effects.find((effect) => SKETCH_EFFECTS[effect.id].scope === "site")!;
        if (parent || (askedRoute && askedRoute !== SKETCH_SITE_ROUTE)) {
          return fail(`${effectName(first.id)} gäller hela sajten och kan inte läggas på en sektion.`);
        }
        route = SKETCH_SITE_ROUTE;
      } else if (parent) {
        route = parent.route;
      } else if (scope === "section") {
        const first = effects.find((effect) => SKETCH_EFFECTS[effect.id].scope === "section");
        const name = first ? effectName(first.id) : "effekten";
        return fail(`Välj sektionen som ${name} ska verka på.`, "sections");
      } else if (askedRoute && askedRoute !== SKETCH_SITE_ROUTE) {
        return fail("Lägg effekten på en sektion eller på hela sajten.");
      } else {
        route = SKETCH_SITE_ROUTE;
      }
      break;
    }
    case "capability": {
      if (sketch.routes.length === 0) return fail("Lägg först till en sida.", "structure");
      // A hard capability always goes to the connections lane: the whole site or a section, never a loose page spot.
      route = parent?.route ?? (hard ? SKETCH_SITE_ROUTE : (askedRoute ?? SKETCH_SITE_ROUTE));
      break;
    }
  }

  // Capability id
  let capabilityId: string | null = null;
  if (kind === "capability") {
    const id = typeof op.capabilityId === "string" ? op.capabilityId.trim().toLowerCase() : "";
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) return fail("Säg vilken funktion det gäller.");
    capabilityId = id;
    const parentId = parent?.id ?? null;
    const twin = sketch.parts.find((part) =>
      part.kind === "capability" && part.capabilityId === id && part.route === route && part.parentId === parentId);
    if (twin) return fail(`Funktionen «${twin.title}» finns redan där.`);
  }

  const place: PartPlace = { kind, route, parentId: parent?.id ?? null };

  // Effects someone added must fit their scope; effects read from the code are facts and always stay.
  if (kind !== "effect") {
    for (const effect of effects) {
      if (effect.origin === "added" && !effectFits(effect.id, place)) return fail(misfitReason(effect.id));
    }
    if (kind !== "section" && effects.some((effect) => effect.origin === "added") && !hasSection(sketch)) {
      return fail("Lägg först till en sektion. Effekter kommer efter sektionerna.", "sections");
    }
  }

  const source = resolveSource(op.source);
  if (isFailure(source)) return source;
  if (parent) {
    const duplicate = duplicateSource(sketch, parent, source, null);
    if (duplicate) return duplicate;
  }

  // An effect part without its own source must not repeat an effect its section or the site already has.
  if (kind === "effect" && !source) {
    const neighbours = parent
      ? [parent, ...childrenOf(sketch, parent.id).filter((child) => child.kind === "effect")]
      : looseOn(sketch, SKETCH_SITE_ROUTE).filter((part) => part.kind === "effect" && !part.source);
    for (const effect of effects) {
      if (neighbours.some((neighbour) => neighbour.effects.some((own) => own.id === effect.id))) {
        return fail(parent
          ? `Sektionen «${parent.title}» har redan ${effectName(effect.id)}. Slå på eller av den i stället.`
          : `Hela sajten har redan ${effectName(effect.id)}. Slå på eller av den i stället.`);
      }
    }
  }

  const slot = resolveSlot(sketch, op.slot, { kind, route }, null);
  if (isFailure(slot)) return slot;
  const tokens = cleanPartTokens(op.tokens);
  if (isFailure(tokens)) return tokens;

  const group: Group = kind === "section"
    ? { kind: "sections", route }
    : parent ? { kind: "children", parent } : { kind: "loose", route };
  const after = resolvePosition(sketch, op.after, group, null);
  if (isFailure(after)) return after;

  return {
    op: "add_part",
    parent,
    after,
    part: {
      kind,
      title,
      route,
      parentId: parent?.id ?? null,
      slot,
      source,
      capabilityId,
      hard,
      effects,
      tokens,
      note: cleanSketchNote(op.note),
    },
  };
}

function resolveSetTokens(sketch: LibrarySketch, input: Partial<SketchTokens>): SketchOpPlan | SketchFailure {
  if (!input || typeof input !== "object" || Object.keys(input).length === 0) return fail("Inget att ändra.");
  const next: SketchTokens = { ...sketch.tokens };
  if (input.mode !== undefined) {
    if (input.mode !== "light" && input.mode !== "dark") return fail("Välj ljust eller mörkt.");
    next.mode = input.mode;
  }
  if (input.motion !== undefined) {
    if (!(SKETCH_MOTION_LEVELS as readonly string[]).includes(input.motion)) return fail("Okänd nivå för rörelse.");
    next.motion = input.motion;
  }
  for (const key of ["primary", "accent", "background"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) next[key] = null;
    else if (typeof value === "string" && isSketchColour(value)) next[key] = value.trim();
    else return fail(`«${String(value)}» är ingen färg som går att använda.`);
  }
  for (const key of ["fontHeading", "fontBody"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) next[key] = null;
    else if (typeof value === "string" && isSketchFont(value)) next[key] = value.trim().replace(/\s+/g, " ");
    else return fail(`«${String(value)}» är inget typsnitt som går att använda.`);
  }
  if (input.radius !== undefined) {
    if (input.radius !== null && !(SKETCH_RADII as readonly string[]).includes(input.radius)) {
      return fail(`«${String(input.radius)}» är ingen rundning som går att använda.`);
    }
    next.radius = input.radius;
  }
  if (input.density !== undefined) {
    if (input.density !== null && !(SKETCH_DENSITIES as readonly string[]).includes(input.density)) {
      return fail(`«${String(input.density)}» är ingen täthet som går att använda.`);
    }
    next.density = input.density;
  }
  const changed = (Object.keys(next) as (keyof SketchTokens)[]).filter((key) => next[key] !== sketch.tokens[key]);
  if (changed.length === 0) return fail("Inget att ändra: stilen är redan så.");
  return { op: "set_tokens", tokens: next, changed };
}

/**
 * Validates an operation against the sequence rules and resolves it into a
 * plan. Every refusal carries a Swedish reason and, when an earlier phase is
 * missing, that phase.
 */
export function resolveSketchOp(sketch: LibrarySketch, op: SketchOp): { ok: true; plan: SketchOpPlan } | SketchFailure {
  const done = (plan: SketchOpPlan | SketchFailure) => (isFailure(plan) ? plan : { ok: true as const, plan });
  switch (op?.op) {
    case "add_route": {
      const path = normalizeSketchRoutePath(op.path);
      if (!path) {
        return fail("Sidans adress ska börja med / och bara innehålla små bokstäver, siffror och bindestreck, till exempel /priser.");
      }
      if (routeByPath(sketch, path)) return fail(`Sidan ${path} finns redan.`);
      if (sketch.routes.length >= SKETCH_LIMITS.routes) {
        return fail(`Skissen har redan ${SKETCH_LIMITS.routes} sidor, och fler får inte plats.`);
      }
      const title = cleanSketchTitle(op.title);
      if (!title) return fail("Ge sidan ett namn.");
      return done({ op: "add_route", route: { path, title } });
    }
    case "remove_route": {
      const path = normalizeSketchRoutePath(op.path);
      if (path === "/") return fail("Startsidan kan inte tas bort.");
      const route = path ? routeByPath(sketch, path) : null;
      if (!route) return fail(`Sidan ${String(op.path)} finns inte på skissen.`);
      const ids = new Set(sketch.parts.filter((part) => part.route === route.path).map((part) => part.id));
      return done({ op: "remove_route", route, removed: cascade(sketch, ids) });
    }
    case "add_part":
      return done(resolveAddPart(sketch, op));
    case "remove_part": {
      const part = partById(sketch, op.id);
      if (!part) return fail("Den delen finns inte på skissen längre.");
      return done({ op: "remove_part", part, removed: cascade(sketch, new Set([part.id])) });
    }
    case "move_part": {
      const part = partById(sketch, op.id);
      if (!part) return fail("Den delen finns inte på skissen längre.");
      const after = resolvePosition(sketch, op.after, groupOf(part, sketch), part.id);
      return done(isFailure(after) ? after : { op: "move_part", part, after });
    }
    case "update_part": {
      const part = partById(sketch, op.id);
      if (!part) return fail("Den delen finns inte på skissen längre.");
      const next: SketchPart = { ...part };
      const changed: UpdatedField[] = [];
      if (op.title !== undefined) {
        const title = cleanSketchTitle(op.title);
        if (!title) return fail("Ge delen ett namn.");
        if (title !== part.title) { next.title = title; changed.push("namn"); }
      }
      if (op.note !== undefined) {
        const note = cleanSketchNote(op.note);
        if (note !== part.note) { next.note = note; changed.push("anteckning"); }
      }
      if (op.slot !== undefined) {
        const slot = resolveSlot(sketch, op.slot, part, part.id);
        if (isFailure(slot)) return slot;
        if (slot !== part.slot) { next.slot = slot; changed.push("plats i planen"); }
      }
      if (op.source !== undefined) {
        const source = resolveSource(op.source);
        if (isFailure(source)) return source;
        const sameAsBefore = source === null
          ? part.source === null
          : sameSource(source, part.source) && (source.style ?? null) === (part.source?.style ?? null);
        if (!sameAsBefore) {
          const section = part.kind === "section" ? part : part.parentId ? partById(sketch, part.parentId) : null;
          const duplicate = section ? duplicateSource(sketch, section, source, part.id) : null;
          if (duplicate) return duplicate;
          next.source = source;
          // Effects read from the old code no longer describe the part.
          next.effects = part.effects.filter((effect) => effect.origin !== "source");
          if (part.kind === "effect" && source === null && next.effects.length === 0) {
            return fail("Utan sin källa har effekten inget kvar att visa. Ta bort delen i stället.");
          }
          changed.push("källa");
        }
      }
      if (op.tokens !== undefined) {
        const tokens = cleanPartTokens(op.tokens, part.tokens);
        if (isFailure(tokens)) return tokens;
        if (!samePartTokens(tokens, part.tokens)) { next.tokens = tokens; changed.push("stil"); }
      }
      if (changed.length === 0) return fail("Inget att ändra.");
      return done({ op: "update_part", part, next, changed });
    }
    case "set_effect": {
      if (!isEffectId(op.effect)) return fail(`«${String(op.effect)}» är ingen känd effekt.`);
      if (typeof op.enabled !== "boolean") return fail("Säg om effekten ska vara på eller av.");
      const level = op.level === undefined ? undefined : clampEffectLevel(op.level);
      if (op.partId === null || op.partId === undefined) {
        const targets = sketch.parts
          .filter((part) => part.effects.some((effect) => effect.id === op.effect))
          .map((part) => ({ part, added: false }));
        if (targets.length === 0) return fail(`Ingen del på skissen har ${effectName(op.effect)}.`);
        return done({ op: "set_effect", effect: op.effect, enabled: op.enabled, level, targets });
      }
      const part = partById(sketch, op.partId);
      if (!part) return fail("Den delen finns inte på skissen längre.");
      const carries = part.effects.some((effect) => effect.id === op.effect);
      if (!carries) {
        if (part.kind === "capability" && part.hard) return fail(HARD_EFFECT_REASON);
        if (!hasSection(sketch)) return fail("Lägg först till en sektion. Effekter kommer efter sektionerna.", "sections");
        if (!effectFits(op.effect, part)) return fail(misfitReason(op.effect));
      }
      return done({ op: "set_effect", effect: op.effect, enabled: op.enabled, level, targets: [{ part, added: !carries }] });
    }
    case "set_tokens":
      return done(resolveSetTokens(sketch, op.tokens));
    case "set_name": {
      const name = cleanSketchTitle(op.name);
      if (!name) return fail("Ge skissen ett namn.");
      if (name === cleanSketchTitle(sketch.name)) return fail("Inget att ändra: skissen heter redan så.");
      return done({ op: "set_name", name });
    }
    default:
      return fail("Okänd ändring.");
  }
}

export function checkSketchOp(
  sketch: LibrarySketch,
  op: SketchOp,
): { ok: true } | { ok: false; reason: string; needs: SketchPhase | null } {
  const result = resolveSketchOp(sketch, op);
  return result.ok ? { ok: true } : result;
}

/* ------------------------------------------------------------------ */
/* Phases                                                              */
/* ------------------------------------------------------------------ */

export function sketchPartPhase(part: SketchPart): SketchPhase {
  switch (part.kind) {
    case "section":
      return "sections";
    case "component":
    case "chart":
    case "modal":
      return "components";
    case "effect":
      return "effects";
    case "capability":
      return part.hard ? "connections" : "functions";
  }
}

/** «a, b och c». */
export function swedishList(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} och ${items.at(-1)}` : (items[0] ?? "");
}

/** «1 sida», «3 sidor». */
export function countWord(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Swedish word for each token, for hints and log lines. */
export const TOKEN_WORDS: Record<keyof SketchTokens, string> = {
  mode: "ljust eller mörkt",
  primary: "huvudfärg",
  accent: "accentfärg",
  background: "bakgrund",
  radius: "rundning",
  fontHeading: "rubriktypsnitt",
  fontBody: "typsnitt för text",
  density: "luft",
  motion: "rörelse",
};

export function sketchPhaseStatus(sketch: LibrarySketch): SketchPhaseStatus[] {
  const sections = sketch.parts.filter((part) => part.kind === "section");
  const sectionCount = sections.length;
  const components = sketch.parts.filter((part) => sketchPartPhase(part) === "components").length;
  const effects = sketch.parts.reduce((sum, part) => sum + part.effects.length, 0);
  const effectsOff = sketch.parts.reduce((sum, part) => sum + part.effects.filter((effect) => !effect.enabled).length, 0);
  const functions = sketch.parts.filter((part) => sketchPartPhase(part) === "functions").length;
  const connections = sketch.parts.filter((part) => sketchPartPhase(part) === "connections").length;
  const decided = decidedTokenKeys(sketch.tokens);
  const startHasSection = sections.some((part) => part.route === "/");
  const structureDone = sketch.name.trim().length > 0 || sketch.routes.length > 1 || sectionCount > 0;

  const status = (phase: SketchPhase, state: SketchPhaseStatus["state"], count: number, hint: string): SketchPhaseStatus => ({
    phase,
    label: SKETCH_PHASE_LABEL[phase],
    state,
    count,
    hint,
  });

  const byPhase: Record<SketchPhase, SketchPhaseStatus> = {
    structure: status(
      "structure",
      structureDone ? "done" : "open",
      sketch.routes.length,
      structureDone
        ? `${countWord(sketch.routes.length, "sida", "sidor")}: ${swedishList(sketch.routes.map((route) => route.title))}. Lägg till en sida om något behöver eget utrymme.`
        : "Startsidan finns. Lägg till fler sidor om något behöver en egen sida, eller börja med sektionerna.",
    ),
    sections: status(
      "sections",
      sectionCount > 0 ? "done" : "open",
      sectionCount,
      sectionCount === 0
        ? "Lägg till den första sektionen på startsidan, till exempel en inledning högst upp."
        : startHasSection
          ? `${countWord(sectionCount, "sektion", "sektioner")}. Lägg till fler eller ändra ordningen.`
          : "Startsidan har ingen sektion än. Bygget kan börja först när startsidan har minst en.",
    ),
    components: status(
      "components",
      sectionCount === 0 ? "locked" : components > 0 ? "done" : "open",
      components,
      sectionCount === 0
        ? "Lägg först till en sektion. Komponenter, diagram och modaler läggs i en sektion."
        : components > 0
          ? `${countWord(components, "del", "delar")} i sektionerna. Välj en sektion för att lägga till fler.`
          : "Välj en sektion och lägg till en komponent, ett diagram eller en modal i den.",
    ),
    style: status(
      "style",
      decided.length > 0 ? "done" : "open",
      decided.length,
      decided.length > 0
        ? `Bestämt: ${swedishList(decided.map((key) => TOKEN_WORDS[key]))}.`
        : "Välj färger, typsnitt och rundade hörn, eller låt utseendet bestämma.",
    ),
    effects: status(
      "effects",
      sectionCount === 0 ? "locked" : effects > 0 ? "done" : "open",
      effects,
      sectionCount === 0
        ? "Lägg först till en sektion. Effekter verkar på en sektion eller på hela sajten."
        : sketch.tokens.motion === "off" && effects > 0
          ? "Rörelse är avstängd för hela sajten. Effekterna finns kvar och kan slås på igen."
          : effects > 0
            ? `${countWord(effects, "effekt", "effekter")}${effectsOff > 0 ? `, varav ${countWord(effectsOff, "avstängd", "avstängda")}` : ""}.`
            : "Lägg till en effekt, till exempel parallax på en sektion eller mjuk scroll på hela sajten.",
    ),
    functions: status(
      "functions",
      sketch.routes.length === 0 ? "locked" : functions > 0 ? "done" : "open",
      functions,
      functions > 0
        ? `${countWord(functions, "funktion", "funktioner")}.`
        : "Lägg till en funktion som sajten ska ha, till exempel ett formulär eller en bokningsförfrågan.",
    ),
    connections: status(
      "connections",
      connections > 0 ? "done" : "open",
      connections,
      connections > 0
        ? `${countWord(connections, "koppling", "kopplingar")} kopplas in i ett eget steg med ert eget konto. De stoppar inte designen.`
        : "Kopplingar som kräver ett eget konto, till exempel betalning, läggs här. De kopplas in i ett eget steg och stoppar inte designen.",
    ),
  };
  return SKETCH_PHASES.map((phase) => byPhase[phase]);
}

export function sketchBuildReadiness(sketch: LibrarySketch): { ready: boolean; reason: string | null } {
  const ready = sketch.parts.some((part) => part.kind === "section" && part.route === "/");
  return ready
    ? { ready: true, reason: null }
    : { ready: false, reason: "Startsidan behöver minst en sektion innan bygget kan starta." };
}
