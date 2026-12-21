/**
 * Zod schemas for the sketch and its operations, mirroring `./model`.
 *
 * `parseSketch` also re-checks what a schema cannot see (unique ids, parents
 * that exist and are sections, routes that exist, and where each kind of part
 * may sit), cleans text and effect levels the way the operations do, and
 * returns the parts in canonical order. Operation values are checked for
 * shape here and for meaning by the sequence rules when they are applied.
 *
 * Client-safe.
 */

import { z } from "zod";
import {
  SKETCH_DENSITIES,
  SKETCH_EFFECT_IDS,
  SKETCH_LIMITS,
  SKETCH_MOTION_LEVELS,
  SKETCH_PART_KINDS,
  SKETCH_RADII,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchOp,
} from "./model";
import { canonicalizeParts } from "./operations";
import { SKETCH_SLOTS, clampEffectLevel, cleanSketchNote, cleanSketchTitle, normalizeSketchRoutePath } from "./sequence";
import { isSketchColour, isSketchFont } from "./tokens";

const actorSchema = z.enum(["alina", "customer"]);

export const libraryItemRefSchema = z.object({
  registry: z.string().trim().min(2).max(64).regex(/^@[^\s"'`<>/]+$/, "registry is `@name`"),
  name: z.string().trim().min(1).max(128).regex(/^[^\s"'`<>]+$/, "name has no spaces or quotes"),
  style: z.string().trim().min(1).max(64).regex(/^[^\s"'`<>]+$/).optional(),
});

const colourSchema = z.string().max(64).refine(isSketchColour, "a CSS colour (hex, oklch(), rgb() or a colour name)");
const fontSchema = z.string().max(60).refine(isSketchFont, "a font display name such as Inter");
const effectIdSchema = z.enum(SKETCH_EFFECT_IDS);
const partIdSchema = z.string().regex(/^p[1-9]\d{0,5}$/, "a part id such as p3");
const routePathSchema = z.string().min(1).max(60);

export const sketchEffectStateSchema = z.object({
  id: effectIdSchema,
  enabled: z.boolean(),
  level: z.number().min(0).max(1).nullable(),
  origin: z.enum(["source", "added"]),
});

export const sketchTokensSchema = z.object({
  mode: z.enum(["light", "dark"]),
  primary: colourSchema.nullable(),
  accent: colourSchema.nullable(),
  background: colourSchema.nullable(),
  radius: z.enum(SKETCH_RADII).nullable(),
  fontHeading: fontSchema.nullable(),
  fontBody: fontSchema.nullable(),
  density: z.enum(SKETCH_DENSITIES).nullable(),
  motion: z.enum(SKETCH_MOTION_LEVELS),
});

export const sketchPartTokensSchema = z.object({
  primary: colourSchema.nullable().optional(),
  accent: colourSchema.nullable().optional(),
  background: colourSchema.nullable().optional(),
  radius: z.enum(SKETCH_RADII).nullable().optional(),
});

export const sketchPartSchema = z.object({
  id: partIdSchema,
  kind: z.enum(SKETCH_PART_KINDS),
  title: z.string().trim().min(1).max(SKETCH_LIMITS.titleChars),
  route: routePathSchema,
  parentId: partIdSchema.nullable(),
  slot: z.string().min(1).max(32).nullable(),
  heroLayout: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  source: libraryItemRefSchema.nullable(),
  capabilityId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/).nullable(),
  hard: z.boolean(),
  effects: z.array(sketchEffectStateSchema).max(SKETCH_EFFECT_IDS.length),
  tokens: sketchPartTokensSchema,
  note: z.string().max(SKETCH_LIMITS.noteChars).nullable(),
  addedBy: actorSchema,
});

export const sketchRouteSchema = z.object({
  path: routePathSchema,
  title: z.string().trim().min(1).max(SKETCH_LIMITS.titleChars),
});

export const sketchLogEntrySchema = z.object({
  revision: z.number().int().min(0),
  by: actorSchema,
  label: z.string().max(400),
});

export const sketchSchema = z.object({
  version: z.literal(1),
  name: z.string().max(SKETCH_LIMITS.titleChars),
  routes: z.array(sketchRouteSchema).min(1).max(SKETCH_LIMITS.routes),
  parts: z.array(sketchPartSchema).max(SKETCH_LIMITS.parts),
  tokens: sketchTokensSchema,
  revision: z.number().int().min(0),
  nextPartNumber: z.number().int().min(1),
  log: z.array(sketchLogEntrySchema).max(SKETCH_LIMITS.logEntries),
});

const positionSchema = z.string().min(1).max(16).describe('"start", "end" or the id of the part to come after');

const titleInput = z.string().max(200);
const noteInput = z.string().max(SKETCH_LIMITS.noteChars * 2);

export const sketchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add_route"),
    path: z.string().min(1).max(80).describe("Page address such as /priser"),
    title: titleInput.describe("Swedish page name"),
  }).strict(),
  z.object({ op: z.literal("remove_route"), path: z.string().min(1).max(80) }).strict(),
  z.object({
    op: z.literal("add_part"),
    kind: z.enum(SKETCH_PART_KINDS),
    title: titleInput.describe("Swedish label the customer sees"),
    route: z.string().min(1).max(80).optional().describe("Page address, or * for the whole site. Defaults to the parent's page"),
    parentId: partIdSchema.nullable().optional().describe("The section the part sits in"),
    slot: z.string().min(1).max(32).nullable().optional().describe("Plan part of the mail sketch, sections only"),
    source: libraryItemRefSchema.nullable().optional(),
    capabilityId: z.string().min(1).max(64).nullable().optional(),
    hard: z.boolean().optional().describe("True when the function needs the customer's own account or keys"),
    effects: z.array(z.object({
      id: effectIdSchema,
      enabled: z.boolean().optional(),
      level: z.number().nullable().optional(),
      origin: z.enum(["source", "added"]).optional(),
    }).strict()).max(SKETCH_EFFECT_IDS.length * 2).optional(),
    tokens: sketchPartTokensSchema.strict().optional(),
    note: noteInput.nullable().optional(),
    after: positionSchema.optional(),
  }).strict(),
  z.object({ op: z.literal("remove_part"), id: partIdSchema }).strict(),
  z.object({ op: z.literal("move_part"), id: partIdSchema, after: positionSchema }).strict(),
  z.object({
    op: z.literal("update_part"),
    id: partIdSchema,
    title: titleInput.optional(),
    note: noteInput.nullable().optional(),
    slot: z.string().min(1).max(32).nullable().optional(),
    source: libraryItemRefSchema.nullable().optional(),
    tokens: sketchPartTokensSchema.strict().optional(),
  }).strict(),
  z.object({
    op: z.literal("set_effect"),
    partId: partIdSchema.nullable().describe("One part, or null for every part that carries the effect"),
    effect: effectIdSchema,
    enabled: z.boolean(),
    level: z.number().nullable().optional().describe("Strength 0-1; null resets to the effect's default"),
  }).strict(),
  z.object({
    op: z.literal("set_tokens"),
    tokens: sketchTokensSchema.partial().strict(),
  }).strict(),
  z.object({
    op: z.literal("set_name"),
    name: z.string().trim().min(1).max(SKETCH_LIMITS.titleChars).describe("New name of the sketch, usually the business name"),
  }).strict(),
]);

const NEEDS_SECTION: ReadonlySet<string> = new Set(["component", "chart", "modal"]);

/** The rules the operations keep, re-checked for a sketch that did not come from them. */
function sketchIsSound(sketch: LibrarySketch): boolean {
  const paths = sketch.routes.map((route) => route.path);
  if (new Set(paths).size !== paths.length || !paths.includes("/")) return false;
  if (paths.some((path) => normalizeSketchRoutePath(path) !== path)) return false;
  const byId = new Map(sketch.parts.map((part) => [part.id, part]));
  if (byId.size !== sketch.parts.length) return false;
  const known = new Set([...paths, SKETCH_SITE_ROUTE]);
  const slots = new Set<string>();
  for (const part of sketch.parts) {
    if (Number(part.id.slice(1)) >= sketch.nextPartNumber) return false;
    if (!known.has(part.route)) return false;
    if (new Set(part.effects.map((effect) => effect.id)).size !== part.effects.length) return false;
    if (part.kind === "capability" ? !part.capabilityId : part.capabilityId !== null || part.hard) return false;
    if (part.hard && part.effects.length > 0) return false;
    if (part.kind === "section" && (part.parentId !== null || part.route === SKETCH_SITE_ROUTE)) return false;
    if (NEEDS_SECTION.has(part.kind) && part.parentId === null) return false;
    if (part.kind === "effect") {
      if (part.parentId === null && part.route !== SKETCH_SITE_ROUTE) return false;
      if (part.effects.length === 0 && !part.source) return false;
    }
    if (part.slot !== null) {
      if (part.kind !== "section" || !(SKETCH_SLOTS as readonly string[]).includes(part.slot)) return false;
      const taken = `${part.route} ${part.slot}`;
      if (slots.has(taken)) return false;
      slots.add(taken);
    }
    if (part.parentId !== null) {
      const parent = byId.get(part.parentId);
      if (!parent || parent.kind !== "section" || parent.route !== part.route) return false;
    }
  }
  return paths.every((path) =>
    sketch.parts.filter((part) => part.kind === "section" && part.route === path).length <= SKETCH_LIMITS.sectionsPerRoute);
}

/** Text and effect levels in the form the operations write them; null when a title is empty after cleaning. */
function cleaned(sketch: LibrarySketch): LibrarySketch | null {
  const routes = sketch.routes.map((route) => ({ ...route, title: cleanSketchTitle(route.title) }));
  const parts = sketch.parts.map((part) => ({
    ...part,
    title: cleanSketchTitle(part.title),
    note: cleanSketchNote(part.note),
    effects: part.effects.map((effect) => ({ ...effect, level: clampEffectLevel(effect.level) })),
  }));
  if (routes.some((route) => !route.title) || parts.some((part) => !part.title)) return null;
  return { ...sketch, name: cleanSketchTitle(sketch.name), routes, parts };
}

/** A sketch from the client or storage, in canonical order; null when it is malformed or broken. */
export function parseSketch(input: unknown): LibrarySketch | null {
  const parsed = sketchSchema.safeParse(input);
  if (!parsed.success) return null;
  const sketch = cleaned(parsed.data as LibrarySketch);
  if (!sketch || !sketchIsSound(sketch)) return null;
  return { ...sketch, parts: canonicalizeParts(sketch.routes, sketch.parts) };
}

/** A list of 1–`SKETCH_LIMITS.opsPerCall` operations, or null when any of them is malformed. */
export function parseSketchOps(input: unknown): SketchOp[] | null {
  const parsed = z.array(sketchOpSchema).min(1).max(SKETCH_LIMITS.opsPerCall).safeParse(input);
  return parsed.success ? (parsed.data as SketchOp[]) : null;
}
