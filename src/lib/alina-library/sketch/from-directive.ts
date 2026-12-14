/**
 * «Alina skrev» into the sketch (L4 PR D): a build directive Alina wrote
 * freely in the conversation becomes sketch operations BEFORE the customer
 * confirms. The build is compiled only from the frozen sketch, so both
 * origins (the workbench and Alina's text) take one way; a free directive is
 * never a build basis of its own.
 *
 * - `add` → `add_part`: a component when `placement` (or `part`) names a
 *   section on that page as the place («i Hero»), a section right after or
 *   before it when the placement says so («efter Meny», «före Meny»), else a
 *   section last on the page;
 * - `effect` → `set_effect` on `part`, or an effect part on the section that
 *   `placement` names (site-wide for a site effect);
 * - `capability` → a function part, only with a structured `capabilityId`
 *   (the step's own or its part's): free text never adds a function;
 * - `replace` / `restyle` → `update_part` on `part`;
 * - `deferred` with a capability id → a hard connection part.
 *
 * A step the sketch cannot take is listed in `unmapped` with a Swedish reason:
 * an unknown part or page, an unknown effect, no capability id, or an
 * instruction longer than a note holds (`SKETCH_LIMITS.noteChars`). Nothing
 * is cut. Every returned operation has been run through `applySketchOps` in
 * order, so the list applies to `sketch` as it is. Step 0 is the directive
 * itself (design and deferred items).
 *
 * Client-safe.
 */
import type { LibraryBuildDirective, LibraryDirectiveStep } from "../contract";
import {
  SKETCH_EFFECTS,
  SKETCH_EFFECT_IDS,
  SKETCH_LIMITS,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchEffectId,
  type SketchOp,
  type SketchPart,
  type SketchTokens,
} from "./model";
import { applySketchOps, sketchPart, sketchRouteSections } from "./operations";

export interface DirectiveToSketchResult {
  ops: SketchOp[];
  unmapped: { step: number; reason: string }[];
}

const TOKEN_KEYS = ["mode", "primary", "accent", "background", "radius", "fontHeading", "fontBody", "density", "motion"] as const;

function isEffectId(id: string): id is SketchEffectId {
  return (SKETCH_EFFECT_IDS as readonly string[]).includes(id);
}

function humanName(name: string): string {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** A short title: the library item's name, else the instruction's first clause when it fits a title, else `fallback`. */
function titleFor(step: LibraryDirectiveStep, fallback: string): string {
  if (step.source) return humanName(step.source.name) || fallback;
  const clause = step.instruction.split(/[.:;\n]/)[0]?.trim() ?? "";
  return clause && clause.length <= SKETCH_LIMITS.titleChars ? clause : fallback;
}

/** The note the part keeps: the instruction, the adaptations and the packages, whole. */
function noteFor(step: LibraryDirectiveStep): string {
  return [
    step.instruction.trim(),
    step.adaptations.length ? `Anpassa: ${step.adaptations.join("; ")}` : "",
    step.dependencies.length ? `Paket: ${step.dependencies.join(", ")}` : "",
  ].filter(Boolean).join("\n");
}

/** «efter Meny», «under Hero»: a new section next to the named one, not a part inside it. */
const AFTER_WORD = /(?:efter|after|under|below)\s+(?:sektionen\s+|the\s+section\s+|the\s+)?[«"']?$/;
const BEFORE_WORD = /(?:före|innan|ovanför|before|above)\s+(?:sektionen\s+|the\s+section\s+|the\s+)?[«"']?$/;

type Placed = { section: SketchPart; relation: "inside" | "after" | "before" };

/** The section on the route whose title the placement names (the longest match wins), and how the placement relates to it. */
function sectionInPlacement(sketch: LibrarySketch, route: string, placement: string): Placed | null {
  const text = placement.toLowerCase();
  const sections = route === SKETCH_SITE_ROUTE
    ? sketch.parts.filter((part) => part.kind === "section")
    : sketchRouteSections(sketch, route);
  const found = sections
    .map((section) => ({ section, at: section.title.trim() ? text.indexOf(section.title.trim().toLowerCase()) : -1 }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => b.section.title.length - a.section.title.length)[0];
  if (!found) return null;
  const before = text.slice(0, found.at);
  const relation = AFTER_WORD.test(before) ? "after" : BEFORE_WORD.test(before) ? "before" : "inside";
  return { section: found.section, relation };
}

/** The position for a new section next to `placed`. */
function sectionPosition(sketch: LibrarySketch, placed: Placed): string {
  if (placed.relation === "after") return placed.section.id;
  const siblings = sketchRouteSections(sketch, placed.section.route);
  const index = siblings.findIndex((section) => section.id === placed.section.id);
  return index > 0 ? siblings[index - 1].id : "start";
}

type StepOps = { ops: SketchOp[] } | { reason: string };

function stepOps(sketch: LibrarySketch, step: LibraryDirectiveStep, number: number): StepOps {
  const { route, placement, action } = step.target;
  const part = step.part ? sketchPart(sketch, step.part) : null;
  if (step.part && !part) return { reason: `Delen ${step.part} finns inte på skissen.` };
  if (route !== SKETCH_SITE_ROUTE && !sketch.routes.some((item) => item.path === route)) {
    return { reason: `Sidan ${route} finns inte på skissen. Lägg till sidan först.` };
  }
  const unknown = step.effects.filter((id) => !isEffectId(id));
  if (unknown.length) return { reason: `Effekten ${unknown.join(", ")} finns inte bland skissens effekter.` };
  const effects = step.effects as SketchEffectId[];
  const note = noteFor(step);
  if (note.length > SKETCH_LIMITS.noteChars) {
    return {
      reason: `Instruktionen är ${note.length} tecken, och en anteckning på skissen rymmer högst ${SKETCH_LIMITS.noteChars}. `
        + "Korta den eller dela upp steget.",
    };
  }

  switch (action) {
    case "add": {
      const placed: Placed | null = part?.kind === "section"
        ? { section: part, relation: "inside" }
        : sectionInPlacement(sketch, route, placement);
      const inside = placed?.relation === "inside" ? placed.section : null;
      if (!placed && route === SKETCH_SITE_ROUTE) return { reason: "Steget säger inte vilken sida delen ska ligga på." };
      const origin = step.source ? "source" as const : "added" as const;
      return {
        ops: [{
          op: "add_part",
          kind: inside ? "component" : "section",
          title: titleFor(step, `Del från Alina, steg ${number}`),
          ...(inside
            ? { parentId: inside.id }
            : placed
              ? { route: placed.section.route, after: sectionPosition(sketch, placed) }
              : { route }),
          source: step.source,
          effects: effects.map((id) => ({ id, origin })),
          note,
        }],
      };
    }
    case "effect": {
      if (!effects.length) return { reason: "Steget säger inte vilken effekt det gäller." };
      if (part) return { ops: effects.map((effect) => ({ op: "set_effect", partId: part.id, effect, enabled: true })) };
      const site = effects.every((id) => SKETCH_EFFECTS[id].scope === "site");
      const section = site ? null : sectionInPlacement(sketch, route, placement)?.section ?? null;
      if (!site && !section) return { reason: "Steget säger inte vilken sektion effekten ska ligga på." };
      return {
        ops: [{
          op: "add_part",
          kind: "effect",
          title: effects.map((id) => SKETCH_EFFECTS[id].label).join(", "),
          ...(section ? { parentId: section.id } : {}),
          effects: effects.map((id) => ({ id })),
          note,
        }],
      };
    }
    case "capability": {
      const capabilityId = step.capabilityId ?? part?.capabilityId ?? null;
      if (!capabilityId) {
        return { reason: "Steget säger inte vilken funktion det gäller. Välj funktionen i skissen; en fri text lägger aldrig till en funktion." };
      }
      const placed = sectionInPlacement(sketch, route, placement);
      const section = part?.kind === "section" ? part : placed?.relation === "inside" ? placed.section : null;
      return {
        ops: [{
          op: "add_part",
          kind: "capability",
          title: titleFor(step, capabilityId),
          capabilityId,
          ...(section ? { parentId: section.id } : { route }),
          source: step.source,
          note,
        }],
      };
    }
    case "replace":
    case "restyle": {
      if (!part) return { reason: "Steget säger inte vilken del på skissen som ska ändras." };
      return {
        ops: [
          { op: "update_part", id: part.id, note, ...(action === "replace" && step.source ? { source: step.source } : {}) },
          ...effects.map((effect) => ({ op: "set_effect" as const, partId: part.id, effect, enabled: true })),
        ],
      };
    }
    default:
      return { reason: "Okänd sorts steg." };
  }
}

function designOps(directive: LibraryBuildDirective): { ops: SketchOp[]; unmapped: string[] } {
  const unmapped: string[] = [];
  const tokens: Partial<SketchTokens> = {};
  for (const [key, value] of Object.entries(directive.design.preset ?? {})) {
    if ((TOKEN_KEYS as readonly string[]).includes(key) && (typeof value === "string" || value === null)) {
      (tokens as Record<string, unknown>)[key] = value;
    } else {
      unmapped.push(`Designvalet «${key}» finns inte på skissen. Ändra stilen i skissen.`);
    }
  }
  if (directive.design.notes?.trim()) {
    unmapped.push(`Alinas designanteckning följer inte med av sig själv: «${directive.design.notes.trim()}». Ändra stilen i skissen.`);
  }
  return { ops: Object.keys(tokens).length ? [{ op: "set_tokens", tokens }] : [], unmapped };
}

/**
 * The operations that put a free directive on the sketch, and what could not
 * be put there. Pure: `sketch` is not changed.
 */
export function directiveToSketchOps(directive: LibraryBuildDirective, sketch: LibrarySketch): DirectiveToSketchResult {
  const ops: SketchOp[] = [];
  const unmapped: DirectiveToSketchResult["unmapped"] = [];
  let current = sketch;
  const take = (step: number, candidate: SketchOp[]) => {
    const result = applySketchOps(current, candidate, "alina");
    if (result.failed) {
      unmapped.push({ step, reason: result.failed.reason });
      return;
    }
    ops.push(...candidate);
    current = result.sketch;
  };

  directive.steps.forEach((step, index) => {
    const planned = stepOps(current, step, index + 1);
    if ("reason" in planned) unmapped.push({ step: index + 1, reason: planned.reason });
    else take(index + 1, planned.ops);
  });

  for (const item of directive.deferred) {
    if (!item.capabilityId) {
      unmapped.push({ step: 0, reason: `Kopplingen «${item.title}» säger inte vilken funktion det gäller. Lägg till den i skissen.` });
      continue;
    }
    take(0, [{ op: "add_part", kind: "capability", title: item.title, capabilityId: item.capabilityId, hard: true }]);
  }

  const design = designOps(directive);
  for (const reason of design.unmapped) unmapped.push({ step: 0, reason });
  if (design.ops.length) take(0, design.ops);

  return { ops, unmapped };
}
