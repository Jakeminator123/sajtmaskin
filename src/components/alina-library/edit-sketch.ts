import type { LibrarySketch, SketchOp } from "@/lib/alina-library/sketch/model";
import { applySketchOp } from "@/lib/alina-library/sketch/operations";
import type { LabAction } from "./lab-state";
import { SKETCH_LOCKED_TEXT } from "./lab-text";
import type { ApplyResult } from "./use-library-lab";

/** One atomic undo step, shared by the library and the customer's project. */
export function editSketch(sketch: LibrarySketch, locked: boolean, ops: SketchOp[], target: string, send: (action: LabAction) => void): ApplyResult {
  if (locked) {
    send({ type: "op-error", error: { target, reason: SKETCH_LOCKED_TEXT, needs: null } });
    return { ok: false, reason: SKETCH_LOCKED_TEXT, needs: null };
  }
  let working = sketch;
  const labels: string[] = [];
  let addedId: string | null = null;
  for (const op of ops) {
    const before = new Set(working.parts.map((p) => p.id));
    const result = applySketchOp(working, op, "customer");
    if (!result.ok) {
      send({ type: "op-error", error: { target, reason: result.reason, needs: result.needs } });
      return { ok: false, reason: result.reason, needs: result.needs };
    }
    if (op.op === "add_part") addedId = result.sketch.parts.find((p) => !before.has(p.id))?.id ?? addedId;
    working = result.sketch;
    if (result.label) labels.push(result.label);
  }
  if (working === sketch) return { ok: true, sketch: working, addedId };
  send({
    type: "sketch/commit",
    sketch: working,
    label: labels.join(", ") || "Ändrade skissen",
    by: "customer",
    highlight: addedId,
  });
  return { ok: true, sketch: working, addedId };
}
