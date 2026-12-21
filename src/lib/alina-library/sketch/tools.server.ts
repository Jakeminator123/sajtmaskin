import { z } from "zod";
import { libraryItemId, type LibraryItemRef, type LibraryItemSource } from "../contract";
import type { LibraryFunctionTool, LibraryToolContext, LibraryToolProvider, LibraryToolResult } from "../tool-provider";
import { compileSketchDirective } from "./compile";
import { detectSourceEffects, suggestPartKind } from "./effects";
import { SKETCH_LIMITS, type LibrarySketch, type SketchEffectState, type SketchOp, type SketchPart, type SketchPhase } from "./model";
import { applySketchOp, sketchChildren, sketchRouteLooseParts, sketchRouteSections, sketchSiteParts } from "./operations";
import { parseSketch, sketchOpSchema } from "./schema";
import { sketchBuildReadiness, sketchPhaseStatus, sortEffects } from "./sequence";

/** The sketch tools, plus the sketch as it stands after the calls made so far. */
export interface SketchToolProvider extends LibraryToolProvider {
  current(): LibrarySketch;
}

export interface SketchToolDependencies {
  /** Reads an item's real source so the effects in it can be marked when it is put on the sketch. */
  readSource?: (ref: LibraryItemRef, signal: AbortSignal) => Promise<LibraryItemSource | null>;
  /**
   * A Swedish reason when this caller never puts `ref` on the sketch, else
   * `null`. The operation is refused like any other: the call stops there and
   * keeps what was applied before it. Absent: every source, as before.
   */
  refuseSource?: (ref: LibraryItemRef) => string | null;
}

/** The library item an operation puts on the sketch, if any. */
function opSource(op: SketchOp): LibraryItemRef | null {
  return (op.op === "add_part" || op.op === "update_part") && op.source ? op.source : null;
}

const READ = "sketch_read";
const APPLY = "sketch_apply";
const COMPILE = "sketch_compile_directive";

/** The operation schema as plain JSON Schema for the gateway (no `$schema` key). */
function opJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(sketchOpSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

function tools(): LibraryFunctionTool[] {
  return [
    {
      type: "function",
      function: {
        name: READ,
        description:
          "Read the sketch on the workbench: pages, parts in page order (id, kind, title, library source, effects on/off, note), design tokens, the phase status and whether the sketch is ready to build. Read it before you change it.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
    },
    {
      type: "function",
      function: {
        name: APPLY,
        description: [
          `Change the sketch with 1-${SKETCH_LIMITS.opsPerCall} operations, applied in order; the call stops at the first refused one and keeps what was applied before it.`,
          "Site creation has an order: pages, then sections (on a page), then components, charts and modals (always inside a section: parentId), then style tokens, effects and functions.",
          "An effect with section scope needs the section (parentId); a site-wide effect (smooth-scroll, page-transition) goes on route *. A function that needs the customer's own account or keys is hard: true and is kept apart; it never blocks the design.",
          "Ids are p1, p2 ...; position with after: \"start\", \"end\" or the id to come after. set_effect switches an effect on or off without removing it; set_name renames the sketch. A refusal gives a Swedish reason and the phase that must come first.",
          "Effects in a library item's own code are marked for you when the item is placed; the effects you list are ones you add, and origin is ignored.",
        ].join(" "),
        parameters: {
          type: "object",
          properties: {
            ops: { type: "array", minItems: 1, maxItems: SKETCH_LIMITS.opsPerCall, items: opJsonSchema() },
            label: { type: "string", maxLength: 120, description: "Short Swedish line for the customer about the change" },
          },
          required: ["ops"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: COMPILE,
        description:
          "Compile the sketch into the build directive (steps in site-creation order, deferred connections) and show it to the customer. Only when the customer has agreed and the start page has at least one section.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
    },
  ];
}

function effectList(effects: SketchEffectState[]): string[] {
  return sortEffects(effects).map((effect) =>
    `${effect.id}:${effect.enabled ? "on" : "off"}${effect.level === null ? "" : `@${effect.level}`}`);
}

function partView(part: SketchPart): Record<string, unknown> {
  const view: Record<string, unknown> = { id: part.id, kind: part.kind, title: part.title };
  if (part.source) view.source = libraryItemId(part.source);
  if (part.slot) view.slot = part.slot;
  if (part.capabilityId) view.capability = part.capabilityId;
  if (part.hard) view.hard = true;
  if (part.effects.length > 0) view.effects = effectList(part.effects);
  if (Object.keys(part.tokens).length > 0) view.tokens = part.tokens;
  if (part.note) view.note = part.note;
  return view;
}

function sketchView(sketch: LibrarySketch): Record<string, unknown> {
  return {
    name: sketch.name,
    revision: sketch.revision,
    pages: sketch.routes.map((route) => {
      const loose = sketchRouteLooseParts(sketch, route.path);
      return {
        route: route.path,
        title: route.title,
        sections: sketchRouteSections(sketch, route.path).map((section) => {
          const children = sketchChildren(sketch, section.id);
          return { ...partView(section), ...(children.length > 0 && { children: children.map(partView) }) };
        }),
        ...(loose.length > 0 && { loose: loose.map(partView) }),
      };
    }),
    site: sketchSiteParts(sketch).map(partView),
    tokens: sketch.tokens,
    phases: sketchPhaseStatus(sketch).map(({ phase, state, count, hint }) => ({ phase, state, count, hint })),
    readiness: sketchBuildReadiness(sketch),
  };
}

/**
 * The effects of a new part: what the code holds is marked as found there, and
 * anything else Alina names is an effect she adds, so it must fit its scope.
 * Only the code reading may say that an effect is in the code.
 */
function mergeEffects(own: SketchOp & { op: "add_part" }, found: SketchEffectState[]): SketchOp {
  const given = own.effects ?? [];
  const merged = [
    ...found.map((effect) => {
      const mine = given.find((entry) => entry.id === effect.id);
      return { id: effect.id, enabled: mine?.enabled ?? true, level: mine?.level ?? null, origin: "source" as const };
    }),
    ...given
      .filter((entry) => !found.some((effect) => effect.id === entry.id))
      .map((entry) => ({ ...entry, origin: "added" as const })),
  ];
  return { ...own, effects: merged };
}

function sameRef(a: LibraryItemRef | null, b: LibraryItemRef | null): boolean {
  if (!a || !b) return a === b;
  return a.registry === b.registry && a.name === b.name && (a.style ?? null) === (b.style ?? null);
}

/**
 * Marks the effects found in a part's new code. An effect the part already
 * carries keeps its switch and strength: the customer's "off" outlives the read.
 */
function withFoundEffects(sketch: LibrarySketch, partId: string, found: SketchEffectState[]): LibrarySketch {
  if (found.length === 0) return sketch;
  return {
    ...sketch,
    parts: sketch.parts.map((part) => {
      if (part.id !== partId || part.hard) return part;
      const merged = found.map((effect) => {
        const own = part.effects.find((entry) => entry.id === effect.id);
        return own ? { ...own, origin: "source" as const } : effect;
      });
      const rest = part.effects.filter((entry) => !found.some((effect) => effect.id === entry.id));
      return { ...part, effects: sortEffects([...rest, ...merged]) };
    }),
  };
}

async function readQuietly(
  read: NonNullable<SketchToolDependencies["readSource"]>,
  ref: LibraryItemRef,
  signal: AbortSignal,
): Promise<LibraryItemSource | null> {
  try {
    return await read(ref, signal);
  } catch {
    return null;
  }
}

/**
 * Tools that let Alina read and change the sketch on the workbench.
 * `input` is the raw `sketch` field of the chat request; an absent or invalid
 * sketch gives no provider. The provider keeps the sketch between calls of one
 * turn and emits it to the lab after every change. Calls run one at a time in
 * the order they were made: the loop starts a round's calls together, and a
 * component must not be placed before the section it goes into.
 */
export function createSketchToolProvider(
  input: unknown,
  dependencies: SketchToolDependencies = {},
): SketchToolProvider | null {
  const parsed = parseSketch(input);
  if (!parsed) return null;
  let sketch: LibrarySketch = parsed;
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.catch(() => undefined);
    return result;
  };

  async function apply(args: Record<string, unknown>, { signal, emit }: LibraryToolContext): Promise<LibraryToolResult> {
    const raw = args.ops;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > SKETCH_LIMITS.opsPerCall) {
      return {
        ok: false,
        value: { error: `ops must be a list of 1-${SKETCH_LIMITS.opsPerCall} operations.` },
        summary: "Ogiltiga ändringar på skissen",
      };
    }
    const ops: SketchOp[] = [];
    for (const [index, op] of raw.entries()) {
      const result = sketchOpSchema.safeParse(op);
      if (!result.success) {
        const issue = result.error.issues[0];
        return {
          ok: false,
          value: { error: `Operation ${index} is malformed: ${issue?.path.join(".") || "op"} ${issue?.message ?? ""}`.trim(), index },
          summary: `Ändring ${index + 1} gick inte att läsa`,
        };
      }
      ops.push(result.data as SketchOp);
    }

    // Mark the effects found in the library item's own code, and say which kind the item looks like.
    const suggestions: { index: number; kind: string; suggested: string }[] = [];
    const read = dependencies.readSource;
    const refusals = new Map<number, string>();
    for (const [index, op] of ops.entries()) {
      const ref = opSource(op);
      const reason = ref ? dependencies.refuseSource?.(ref) ?? null : null;
      if (reason) refusals.set(index, reason);
    }
    const sources = new Map<number, LibraryItemSource | null>();
    if (read) {
      await Promise.all(ops.map(async (op, index) => {
        const ref = opSource(op);
        // A refused source is never read.
        if (ref && !refusals.has(index)) sources.set(index, await readQuietly(read, ref, signal));
      }));
    }
    const prepared = ops.map((op, index) => {
      if (op.op !== "add_part") return op;
      const source = sources.get(index);
      if (source) {
        const suggested = suggestPartKind(source);
        if (suggested !== op.kind) suggestions.push({ index, kind: op.kind, suggested });
      }
      // A connection is built later in its own step and carries no effects, so its code is not read for them.
      const connection = op.kind === "capability" && op.hard === true;
      return mergeEffects(op, source && !connection ? detectSourceEffects(source) : []);
    });

    // One operation at a time, so a new source's effects are marked before the next operation switches one.
    const before = new Set(sketch.parts.map((part) => part.id));
    const result: {
      sketch: LibrarySketch;
      applied: { label: string; removed: string[] }[];
      failed: { index: number; reason: string; needs: SketchPhase | null } | null;
    } = { sketch, applied: [], failed: null };
    for (const [index, op] of prepared.entries()) {
      const refused = refusals.get(index);
      if (refused) {
        result.failed = { index, reason: refused, needs: null };
        break;
      }
      const step = applySketchOp(result.sketch, op, "alina");
      if (!step.ok) {
        result.failed = { index, reason: step.reason, needs: step.needs };
        break;
      }
      let next = step.sketch;
      const source = sources.get(index);
      if (op.op === "update_part" && source) {
        const was = result.sketch.parts.find((part) => part.id === op.id)?.source ?? null;
        const now = next.parts.find((part) => part.id === op.id)?.source ?? null;
        // The same source again leaves the part's effects, and their switches, alone.
        if (!sameRef(was, now)) next = withFoundEffects(next, op.id, detectSourceEffects(source));
      }
      result.sketch = next;
      result.applied.push({ label: step.label, removed: step.removed });
    }

    const applied = result.applied.map((item) => item.label);
    if (applied.length) {
      sketch = result.sketch;
      const label = typeof args.label === "string" && args.label.trim() ? args.label.trim().slice(0, 120) : applied.join(" · ").slice(0, 200);
      emit({ type: "sketch", sketch, label });
    }
    const created = sketch.parts.filter((part) => !before.has(part.id)).map((part) => part.id);
    const summary = result.failed
      ? applied.length
        ? `${applied.length} av ${ops.length} ändringar gjordes. Stopp: ${result.failed.reason}`
        : `Ingen ändring: ${result.failed.reason}`
      : `Ändrade skissen: ${applied.length === 1 ? applied[0] : `${applied.length} ändringar`}`;
    return {
      ok: result.failed === null,
      value: {
        applied,
        created,
        removed: result.applied.flatMap((item) => item.removed),
        failed: result.failed,
        ...(suggestions.length > 0 && { kindSuggestions: suggestions }),
        revision: sketch.revision,
        phases: sketchPhaseStatus(sketch).map(({ phase, state, count, hint }) => ({ phase, state, count, hint })),
      },
      summary,
    };
  }

  return {
    id: "sketch",
    async tools() {
      return tools();
    },
    current() {
      return sketch;
    },
    run(name, args, context) {
      return inOrder(async (): Promise<LibraryToolResult> => {
      if (name === READ) {
        const parts = sketch.parts.length;
        return {
          ok: true,
          value: sketchView(sketch),
          summary: `Läste skissen: ${sketch.routes.length === 1 ? "1 sida" : `${sketch.routes.length} sidor`}, ${parts === 1 ? "1 del" : `${parts} delar`}`,
        };
      }
      if (name === APPLY) return apply(args ?? {}, context);
      if (name === COMPILE) {
        const readiness = sketchBuildReadiness(sketch);
        if (!readiness.ready) {
          return { ok: false, value: { ready: false, reason: readiness.reason }, summary: `Inte redo att bygga: ${readiness.reason}` };
        }
        const directive = compileSketchDirective(sketch);
        context.emit({ type: "directive", directive });
        return {
          ok: true,
          value: { ready: true, summary: directive.summary, steps: directive.steps.length, deferred: directive.deferred.length, revision: sketch.revision },
          summary: `Byggdirektiv med ${directive.steps.length} steg från skissen`,
        };
      }
      return { ok: false, value: { error: `Unknown tool ${name}.` }, summary: `Okänt verktyg: ${name}` };
      });
    },
  };
}
