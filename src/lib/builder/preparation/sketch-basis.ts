/**
 * The sketch's place in the build basis (L2 PR B): the library sketch from
 * the lab (`@/lib/alina-library/sketch`), or `null` for a basis without one.
 *
 * - The schema runs the sketch's own `parseSketch`: shape, the rules the
 *   operations keep, cleaned text and canonical part order. A broken sketch is
 *   a schema error (422), never dropped to `null`.
 * - `null` passes through as `null`, so a basis without a sketch is stored and
 *   digested exactly as before this file stopped being a stub.
 * - `sketchCapacityInput` gives the capacity policy what the sketch asks of a
 *   build, by class. It only counts: the policy (`./capacity`) decides.
 *
 * The sketch does not reach the build in L2 (that is L4). Client-safe.
 */
import { z } from "zod/v4";
import { directiveToBuildOrder } from "@/lib/alina-library/build-order";
import { libraryItemId } from "@/lib/alina-library/contract";
import { compileSketchDirective } from "@/lib/alina-library/sketch/compile";
import { SKETCH_EFFECTS, type LibrarySketch } from "@/lib/alina-library/sketch/model";
import { parseSketch } from "@/lib/alina-library/sketch/schema";

export const sketchBasisSchema = z.unknown().transform((value, ctx): LibrarySketch | null => {
  if (value === null) return null;
  const sketch = parseSketch(value);
  if (!sketch) {
    ctx.addIssue({ code: "custom", message: "Skissen kunde inte läsas eller bryter mot skissens regler." });
    return z.NEVER;
  }
  return sketch;
});
export type SketchBasis = LibrarySketch | null;

/** What the sketch asks of a build, by class. Ids only; the capacity policy decides the outcome. */
export type SketchCapacityInput = {
  /** Routes the sketch lays out, in its own order (the first ones are built first). */
  routes: string[];
  /** Part ids, in the sketch's order. Their limit (`SKETCH_LIMITS.parts`) is the sketch schema's. */
  parts: string[];
  /** Capability or dossier ids without `hard`. */
  soft: string[];
  /** Capability ids marked `hard`: they need the customer's own account and are connected later. */
  hard: string[];
  /** Site effects, one per kind; one with a `capabilityId` also counts once among the functions. */
  effects: { id: string; capabilityId?: string | null }[];
  /** Registry components the sketch wants as models (`@registry/name`), in part order. */
  components: string[];
  /** Length of the agent order compiled from the sketch; `null` without a sketch. */
  orderChars: number | null;
};

const unique = <T>(ids: T[]): T[] => [...new Set(ids)];

export function sketchCapacityInput(sketch: SketchBasis): SketchCapacityInput {
  if (!sketch) return { routes: [], parts: [], soft: [], hard: [], effects: [], components: [], orderChars: null };
  const functions = sketch.parts.filter((part) => part.kind === "capability" && part.capabilityId);
  // An effect that is switched off keeps its mark and its code, so it still travels with the build.
  const effectIds = unique(sketch.parts.flatMap((part) => part.effects.map((effect) => effect.id)));
  return {
    routes: sketch.routes.map((route) => route.path),
    parts: sketch.parts.map((part) => part.id),
    soft: unique(functions.filter((part) => !part.hard).map((part) => part.capabilityId!)),
    hard: unique(functions.filter((part) => part.hard).map((part) => part.capabilityId!)),
    effects: effectIds.map((id) => ({ id, capabilityId: SKETCH_EFFECTS[id].capabilityId })),
    components: unique(sketch.parts.flatMap((part) => (part.source ? [libraryItemId(part.source)] : []))),
    orderChars: directiveToBuildOrder(compileSketchDirective(sketch), sketch).prompt.length,
  };
}
