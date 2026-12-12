/**
 * Operations on the sketch: pure functions that never mutate their input.
 *
 * Every change goes through `applySketchOp`, which asks the sequence rules
 * (`./sequence`) first, bumps the revision, writes a Swedish log line and
 * keeps `parts` in canonical order:
 * routes in `routes` order; per route its sections in page order, each
 * section directly followed by its children (in their own order); then the
 * route's loose parts; site-wide parts (`*`) last.
 *
 * Client-safe.
 */

import {
  SKETCH_EFFECTS,
  SKETCH_LIMITS,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchOp,
  type SketchOpResult,
  type SketchPart,
  type SketchPhase,
  type SketchRoute,
} from "./model";
import {
  TOKEN_WORDS,
  cleanSketchTitle,
  countWord,
  groupMembers,
  resolveSketchOp,
  sketchKindNoun,
  sortEffects,
  swedishList,
  type ResolvedPosition,
  type SketchOpPlan,
} from "./sequence";
import { DEFAULT_SKETCH_TOKENS } from "./tokens";

export function createEmptySketch(name?: string): LibrarySketch {
  return {
    version: 1,
    name: cleanSketchTitle(name ?? ""),
    routes: [{ path: "/", title: "Startsida" }],
    parts: [],
    tokens: { ...DEFAULT_SKETCH_TOKENS },
    revision: 0,
    nextPartNumber: 1,
    log: [],
  };
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

export function sketchPart(sketch: LibrarySketch, id: string): SketchPart | null {
  return sketch.parts.find((part) => part.id === id) ?? null;
}

/** Sections of a route in page order. */
export function sketchRouteSections(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.kind === "section" && part.route === route);
}

/** Everything in a section (components, charts, modals, effects, functions), in order. */
export function sketchChildren(sketch: LibrarySketch, parentId: string): SketchPart[] {
  return sketch.parts.filter((part) => part.parentId === parentId);
}

/** Parts on a route that are not sections and sit in no section. */
export function sketchRouteLooseParts(sketch: LibrarySketch, route: string): SketchPart[] {
  return sketch.parts.filter((part) => part.route === route && part.kind !== "section" && part.parentId === null);
}

/** Parts for the whole site (route `*`). */
export function sketchSiteParts(sketch: LibrarySketch): SketchPart[] {
  return sketch.parts.filter((part) => part.route === SKETCH_SITE_ROUTE);
}

/**
 * Puts parts in canonical order, keeping the relative order inside each group.
 * A part that fits nowhere (only possible in broken input) keeps its place at
 * the end rather than being dropped.
 */
export function canonicalizeParts(routes: SketchRoute[], parts: SketchPart[]): SketchPart[] {
  const out: SketchPart[] = [];
  const seen = new Set<string>();
  const push = (part: SketchPart) => {
    if (seen.has(part.id)) return;
    seen.add(part.id);
    out.push(part);
  };
  const children = new Map<string, SketchPart[]>();
  for (const part of parts) {
    if (!part.parentId) continue;
    const list = children.get(part.parentId) ?? [];
    list.push(part);
    children.set(part.parentId, list);
  }
  for (const route of routes) {
    for (const part of parts) {
      if (part.kind !== "section" || part.route !== route.path || part.parentId !== null) continue;
      push(part);
      for (const child of children.get(part.id) ?? []) push(child);
    }
    for (const part of parts) {
      if (part.route === route.path && part.kind !== "section" && part.parentId === null) push(part);
    }
  }
  for (const part of parts) if (part.route === SKETCH_SITE_ROUTE && part.parentId === null) push(part);
  for (const part of parts) push(part);
  return out;
}

/* ------------------------------------------------------------------ */
/* Applying                                                            */
/* ------------------------------------------------------------------ */

function place(
  sketch: LibrarySketch,
  parts: SketchPart[],
  part: SketchPart,
  members: SketchPart[],
  position: ResolvedPosition,
): SketchPart[] {
  const rest = parts.filter((item) => item.id !== part.id);
  const group = members.filter((item) => item.id !== part.id);
  let index: number;
  if (position === "start") index = group.length ? rest.indexOf(group[0]) : rest.length;
  else if (position === "end") index = group.length ? rest.indexOf(group[group.length - 1]) + 1 : rest.length;
  else index = rest.findIndex((item) => item.id === position.after) + 1;
  rest.splice(index, 0, part);
  return canonicalizeParts(sketch.routes, rest);
}

function quoted(title: string): string {
  return `«${title}»`;
}

function pageTitle(sketch: LibrarySketch, path: string): string {
  return quoted(sketch.routes.find((route) => route.path === path)?.title ?? path);
}

function positionPhrase(sketch: LibrarySketch, position: ResolvedPosition, others: number): string {
  if (position === "start") return others > 0 ? " först" : "";
  if (position === "end") return "";
  const target = sketchPart(sketch, position.after);
  return target ? ` efter ${quoted(target.title)}` : "";
}

function levelPhrase(level: number | null | undefined): string {
  if (level === undefined) return "";
  return level === null ? ", standardstyrka" : `, styrka ${Math.round(level * 100)} %`;
}

type Applied = { name: string; parts: SketchPart[]; routes: SketchRoute[]; label: string; removed: string[]; nextPartNumber: number; tokens: LibrarySketch["tokens"] };

function carryOut(sketch: LibrarySketch, plan: SketchOpPlan, by: "alina" | "customer"): Applied {
  const base: Applied = {
    name: sketch.name,
    parts: sketch.parts,
    routes: sketch.routes,
    label: "",
    removed: [],
    nextPartNumber: sketch.nextPartNumber,
    tokens: sketch.tokens,
  };
  switch (plan.op) {
    case "add_route":
      return { ...base, routes: [...sketch.routes, plan.route], label: `Lade till sidan ${quoted(plan.route.title)} (${plan.route.path})` };
    case "remove_route": {
      const removed = new Set(plan.removed);
      const routes = sketch.routes.filter((route) => route.path !== plan.route.path);
      return {
        ...base,
        routes,
        parts: canonicalizeParts(routes, sketch.parts.filter((part) => !removed.has(part.id))),
        removed: plan.removed,
        label: `Tog bort sidan ${quoted(plan.route.title)} (${plan.route.path})${plan.removed.length ? ` med ${countWord(plan.removed.length, "del", "delar")}` : ""}`,
      };
    }
    case "add_part": {
      const part: SketchPart = { id: `p${sketch.nextPartNumber}`, ...plan.part, addedBy: by };
      const group = part.kind === "section"
        ? { kind: "sections" as const, route: part.route }
        : plan.parent ? { kind: "children" as const, parent: plan.parent } : { kind: "loose" as const, route: part.route };
      const members = groupMembers(sketch, group);
      const where = positionPhrase(sketch, plan.after, members.length);
      const noun = part.kind === "capability" && part.hard ? "kopplingen" : sketchKindNoun(part.kind);
      let label: string;
      if (part.kind === "section") label = `Lade till ${noun} ${quoted(part.title)}${where} på sidan ${pageTitle(sketch, part.route)}`;
      else if (part.kind === "effect") {
        label = `Lade till ${noun} ${quoted(part.title)} ${plan.parent ? `på ${quoted(plan.parent.title)}` : "på hela sajten"}`;
      } else if (plan.parent) label = `Lade till ${noun} ${quoted(part.title)} i ${quoted(plan.parent.title)}${where}`;
      else label = `Lade till ${noun} ${quoted(part.title)} ${part.route === SKETCH_SITE_ROUTE ? "på hela sajten" : `på sidan ${pageTitle(sketch, part.route)}`}`;
      return {
        ...base,
        parts: place(sketch, sketch.parts, part, members, plan.after),
        nextPartNumber: sketch.nextPartNumber + 1,
        label,
      };
    }
    case "remove_part": {
      const removed = new Set(plan.removed);
      const inside = plan.removed.length - 1;
      return {
        ...base,
        parts: sketch.parts.filter((part) => !removed.has(part.id)),
        removed: plan.removed,
        label: `Tog bort ${sketchKindNoun(plan.part.kind)} ${quoted(plan.part.title)}${inside > 0 ? ` och ${countWord(inside, "del", "delar")} i den` : ""}`,
      };
    }
    case "move_part": {
      const part = plan.part;
      const parent = part.parentId ? sketchPart(sketch, part.parentId) : null;
      const group = part.kind === "section"
        ? { kind: "sections" as const, route: part.route }
        : parent ? { kind: "children" as const, parent } : { kind: "loose" as const, route: part.route };
      const members = groupMembers(sketch, group);
      const where = plan.after === "end" ? " sist" : positionPhrase(sketch, plan.after, members.length - 1) || " först";
      return { ...base, parts: place(sketch, sketch.parts, part, members, plan.after), label: `Flyttade ${quoted(part.title)}${where}` };
    }
    case "update_part":
      return {
        ...base,
        parts: sketch.parts.map((part) => (part.id === plan.part.id ? plan.next : part)),
        label: `Ändrade ${quoted(plan.next.title)}: ${swedishList(plan.changed)}`,
      };
    case "set_effect": {
      const ids = new Set(plan.targets.map((target) => target.part.id));
      const parts = sketch.parts.map((part) => {
        if (!ids.has(part.id)) return part;
        const own = part.effects.find((effect) => effect.id === plan.effect);
        const effects = own
          ? part.effects.map((effect) => effect.id !== plan.effect ? effect : {
              ...effect,
              enabled: plan.enabled,
              level: plan.level === undefined ? effect.level : plan.level,
            })
          : sortEffects([...part.effects, { id: plan.effect, enabled: plan.enabled, level: plan.level ?? null, origin: "added" as const }]);
        return { ...part, effects };
      });
      const name = quoted(SKETCH_EFFECTS[plan.effect].label);
      const where = plan.targets.length === 1 ? quoted(plan.targets[0].part.title) : countWord(plan.targets.length, "del", "delar");
      const [first] = plan.targets;
      let label: string;
      if (plan.targets.length === 1 && first.added) {
        label = `Lade till ${name} på ${where}${plan.enabled ? "" : ", avstängd"}${levelPhrase(plan.level)}`;
      } else {
        const unchanged = plan.targets.every(({ part }) =>
          part.effects.find((effect) => effect.id === plan.effect)?.enabled === plan.enabled);
        label = unchanged && plan.level !== undefined
          ? `Ändrade styrkan för ${name} på ${where}${levelPhrase(plan.level)}`
          : `${plan.enabled ? "Slog på" : "Stängde av"} ${name} på ${where}${levelPhrase(plan.level)}`;
      }
      return { ...base, parts, label };
    }
    case "set_tokens":
      return { ...base, tokens: plan.tokens, label: `Ändrade stilen: ${swedishList(plan.changed.map((key) => TOKEN_WORDS[key]))}` };
    case "set_name":
      return { ...base, name: plan.name, label: `Döpte skissen till ${quoted(plan.name)}` };
  }
}

/**
 * Applies one operation. Pure: the input sketch is never changed. A refused
 * operation gives the Swedish reason and, when an earlier phase is missing,
 * that phase.
 */
export function applySketchOp(sketch: LibrarySketch, op: SketchOp, by: "alina" | "customer"): SketchOpResult {
  const resolved = resolveSketchOp(sketch, op);
  if (!resolved.ok) return resolved;
  const applied = carryOut(sketch, resolved.plan, by);
  const revision = sketch.revision + 1;
  return {
    ok: true,
    label: applied.label,
    removed: applied.removed,
    sketch: {
      ...sketch,
      name: applied.name,
      routes: applied.routes,
      parts: applied.parts,
      tokens: applied.tokens,
      nextPartNumber: applied.nextPartNumber,
      revision,
      log: [...sketch.log, { revision, by, label: applied.label }].slice(-SKETCH_LIMITS.logEntries),
    },
  };
}

/** Applies operations in order and stops at the first refused one, keeping what was applied before it. */
export function applySketchOps(
  sketch: LibrarySketch,
  ops: SketchOp[],
  by: "alina" | "customer",
): {
  sketch: LibrarySketch;
  applied: { label: string; removed: string[] }[];
  failed: { index: number; reason: string; needs: SketchPhase | null } | null;
} {
  let current = sketch;
  const applied: { label: string; removed: string[] }[] = [];
  for (const [index, op] of ops.entries()) {
    const result = applySketchOp(current, op, by);
    if (!result.ok) return { sketch: current, applied, failed: { index, reason: result.reason, needs: result.needs } };
    current = result.sketch;
    applied.push({ label: result.label, removed: result.removed });
  }
  return { sketch: current, applied, failed: null };
}
