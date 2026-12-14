/**
 * The sketch's place in the build basis. A stub in PR A: the sketch does not
 * reach the basis yet, so the schema accepts only `null` and the sketch adds
 * nothing to the capacity report. PR B replaces this whole file (`parseSketch`
 * and the metrics for routes, parts, effects and hard connections).
 */
import { z } from "zod/v4";

export const sketchBasisSchema = z.null();
export type SketchBasis = z.infer<typeof sketchBasisSchema>;

/** What the sketch asks of a build, by class. Ids only; the capacity policy decides the outcome. */
export type SketchCapacityInput = {
  /** Routes the sketch lays out, in its own order (the first ones are built first). */
  routes: string[];
  /** Capability or dossier ids without `hard`. */
  soft: string[];
  /** Capability ids marked `hard`: they need the customer's own account and are connected later. */
  hard: string[];
  /** Site effects; one with a `capabilityId` also counts once among the functions. */
  effects: { id: string; capabilityId?: string | null }[];
  /** Registry components the sketch wants as models. */
  components: string[];
};

export function sketchCapacityInput(_sketch: SketchBasis): SketchCapacityInput {
  return { routes: [], soft: [], hard: [], effects: [], components: [] };
}
