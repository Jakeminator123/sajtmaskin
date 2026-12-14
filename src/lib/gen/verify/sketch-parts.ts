/**
 * The sketch receipt's static check (L4 PR G, Leverans 4 §5 A): for a version
 * built from a confirmed sketch, whether each part the sketch promised is in
 * the built files AND used where the sketch put it, whether each effect can
 * be switched, and whether each clicked function's component is used.
 *
 * "Used" follows the import chain: a part counts on a page when a file with
 * its marker (`data-sajtmaskin-part="p3"`, or only the library item's
 * `data-sajtmaskin-item`) is the page's own file, one of its layouts, or
 * reached from them through imports. A component that exists as a file but
 * that no page imports is `file_only` (the night's paid build, 2026-12-14:
 * `components/gallery-lightbox.tsx` was written and never imported).
 *
 * No model call, no I/O, and it NEVER throws: a failure gives a receipt whose
 * rows say `unverified` (`checked: false`), never a stopped build (SM-214).
 * It reports; it decides nothing about the verifier or the build.
 *
 * Limits (antaganden): reaching a file through imports is not proof that it
 * renders; a component inside its section is not checked across files; a
 * dynamic marker (`data-sajtmaskin-part={part.id}`) counts when the file has
 * the part's id as a literal. The rendered check is product-postcheck's (§5 B).
 *
 * Client-safe (no Node imports).
 */
import { detectSourceEffects } from "@/lib/alina-library/sketch/effects";
import { ITEM_ATTRIBUTE, PART_ATTRIBUTE, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import type { SketchBuildInput } from "@/lib/builder/preparation/to-create-request";
import type {
  SketchBuildReceiptV1,
  SketchEffectStatus,
  SketchPartStatic,
  SketchPartUse,
  SketchReceiptEffect,
  SketchReceiptFunction,
  SketchReceiptPart,
  SketchFunctionUse,
} from "./sketch-receipt";

type ProjectFile = { path: string; content: string };
type Expect = SketchBuildInput["expect"];

/** A clicked function to check: its dossier and the component files it installs. */
export type SketchFunctionCheck = { id: string; label: string; componentPaths: readonly string[] };

/** Effects the switch cannot reach: site-wide or external (Leverans 4 §5 A, förval). */
const NOT_SWITCHABLE: ReadonlySet<string> = new Set(["page-transition", "smooth-scroll", "three-d"]);

const CODE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".mdx"];
const PAGE_FILE = /^(?:src\/)?app\/(?:(.*)\/)?page\.(?:tsx|ts|jsx|js|mdx)$/;
const LAYOUT_FILE = /^(?:src\/)?app\/(?:(.*)\/)?(?:layout|template)\.(?:tsx|ts|jsx|js)$/;
const IMPORT_SPEC = /(?:\bimport\s+(?:type\s+)?[^"'`;]*?\bfrom\s*|\bexport\s+[^"'`;]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;
const REDUCED_MOTION = /\buseReducedMotion\b|prefers-reduced-motion|\bmatchMedia\s*\(/;
/** `effectEnabled(` whose first or second argument is not a string literal. */
const DYNAMIC_GATE = /\beffectEnabled\s*\(\s*(?:[^"'`\s)]|["'`][^"'`\n]*["'`]\s*,\s*[^"'`\s)])/;
const DYNAMIC_PART_MARKER = new RegExp(`${PART_ATTRIBUTE}\\s*=\\s*\\{(?!\\s*["'\`])`);
/** Bounded work: the check reads at most this many files and characters per file. */
const MAX_FILES = 4_000;
const MAX_FILE_CHARS = 400_000;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A string literal of exactly `value` in any quote, as capture group `group` (for the closing quote). */
const literal = (value: string, group = 1) => `(["'\`])${escapeRegExp(value)}\\${group}`;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function normalizeRoute(route: string): string {
  const trimmed = route.trim().toLowerCase().replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed || "/" : `/${trimmed}`;
}

/** `app/(site)/meny/page.tsx` → `/meny`; route groups and parallel slots are not part of the address. */
function routeOfDir(dir: string): string {
  const segments = dir.split("/").filter((segment) => segment && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
  return normalizeRoute(`/${segments.join("/")}`);
}

function dirname(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function joinPath(base: string, relative: string): string {
  const out: string[] = base ? base.split("/") : [];
  for (const segment of relative.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}

/** Block comments and whole-line comments out, so a commented import or marker never counts. */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, "");
}

/** The built project as an import graph: pages, layouts and what each file reaches. */
class ProjectGraph {
  readonly files = new Map<string, string>();
  private readonly imports = new Map<string, string[]>();
  private readonly closures = new Map<string, Set<string>>();
  /** Route → the files that page uses (its page file, its layouts, and their imports). */
  readonly routes = new Map<string, Set<string>>();
  /** Every file any page uses. */
  readonly site = new Set<string>();

  constructor(files: readonly ProjectFile[]) {
    for (const file of files.slice(0, MAX_FILES)) {
      if (typeof file?.path !== "string" || typeof file.content !== "string") continue;
      this.files.set(normalizePath(file.path), stripComments(file.content.slice(0, MAX_FILE_CHARS)));
    }
    const layouts = [...this.files.keys()].flatMap((path) => {
      const match = LAYOUT_FILE.exec(path);
      return match ? [{ path, dir: match[1] ?? "" }] : [];
    });
    for (const path of this.files.keys()) {
      const match = PAGE_FILE.exec(path);
      if (!match) continue;
      const dir = match[1] ?? "";
      const entries = [path, ...layouts.filter((layout) => layout.dir === "" || dir === layout.dir || dir.startsWith(`${layout.dir}/`)).map((layout) => layout.path)];
      const reach = new Set<string>();
      for (const entry of entries) for (const file of this.closure(entry)) reach.add(file);
      const route = routeOfDir(dir);
      const earlier = this.routes.get(route);
      this.routes.set(route, earlier ? new Set([...earlier, ...reach]) : reach);
      for (const file of reach) this.site.add(file);
    }
  }

  /** The project file an import names, or null for a package or a file not in the project. */
  resolve(from: string, spec: string): string | null {
    let bases: string[];
    if (spec.startsWith("@/")) bases = [spec.slice(2), `src/${spec.slice(2)}`];
    else if (spec.startsWith("./") || spec.startsWith("../")) bases = [joinPath(dirname(from), spec)];
    else return null;
    for (const base of bases.map(normalizePath)) {
      for (const candidate of [base, ...CODE_EXTENSIONS.map((ext) => `${base}${ext}`), ...CODE_EXTENSIONS.map((ext) => `${base}/index${ext}`)]) {
        if (this.files.has(candidate)) return candidate;
      }
    }
    return null;
  }

  importsOf(path: string): string[] {
    const cached = this.imports.get(path);
    if (cached) return cached;
    const content = this.files.get(path) ?? "";
    const found = new Set<string>();
    for (const match of content.matchAll(IMPORT_SPEC)) {
      const target = this.resolve(path, match[1]);
      if (target && target !== path) found.add(target);
    }
    const list = [...found];
    this.imports.set(path, list);
    return list;
  }

  /** The file and everything it reaches through imports. */
  closure(start: string): Set<string> {
    const cached = this.closures.get(start);
    if (cached) return cached;
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length) {
      for (const next of this.importsOf(queue.shift()!)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    this.closures.set(start, seen);
    return seen;
  }

  filesMatching(pattern: RegExp, extra?: (content: string) => boolean): string[] {
    const out: string[] = [];
    for (const [path, content] of this.files) {
      if (path === SITE_EFFECTS_PATH || path === `src/${SITE_EFFECTS_PATH}`) continue;
      if (pattern.test(content) || (extra?.(content) ?? false)) out.push(path);
    }
    return out;
  }
}

function partUseOn(graph: ProjectGraph, evidence: readonly string[], route: string | null): SketchPartUse {
  if (!evidence.length) return "missing";
  if (route === null) return evidence.some((file) => graph.site.has(file)) ? "on_page" : "file_only";
  const page = graph.routes.get(normalizeRoute(route));
  if (page && evidence.some((file) => page.has(file))) return "on_page";
  return evidence.some((file) => graph.site.has(file)) ? "other_page" : "file_only";
}

function markerFiles(graph: ProjectGraph, partId: string): string[] {
  const exact = new RegExp(`${PART_ATTRIBUTE}\\s*=\\s*(?:\\{\\s*)?${literal(partId)}`);
  const idLiteral = new RegExp(literal(partId));
  return graph.filesMatching(exact, (content) => DYNAMIC_PART_MARKER.test(content) && idLiteral.test(content));
}

function itemFiles(graph: ProjectGraph, item: string | null): string[] {
  if (!item) return [];
  return graph.filesMatching(new RegExp(`${ITEM_ATTRIBUTE}\\s*=\\s*(?:\\{\\s*)?${literal(item)}`));
}

function checkPart(graph: ProjectGraph, part: Expect["parts"][number]): SketchReceiptPart & { evidence: string[] } {
  const marked = markerFiles(graph, part.id);
  const items = marked.length ? [] : itemFiles(graph, part.item);
  const statik: SketchPartStatic = marked.length ? "marked" : items.length ? "item_only" : "unmarked";
  const evidence = marked.length ? marked : items;
  const route = part.mount ? part.mount.route : part.route === "*" ? null : part.route;
  return {
    id: part.id,
    kind: part.kind,
    title: part.title,
    route: part.route,
    item: part.item,
    static: statik,
    use: part.deferredBecause ? "deferred" : partUseOn(graph, evidence, route),
    deferredBecause: part.deferredBecause,
    evidence,
  };
}

function importsSiteEffects(graph: ProjectGraph, file: string): boolean {
  return graph.importsOf(file).some((target) => target === SITE_EFFECTS_PATH || target === `src/${SITE_EFFECTS_PATH}`);
}

function checkEffect(
  graph: ProjectGraph,
  effect: Expect["effects"][number],
  partEvidence: ReadonlyMap<string, string[]>,
): SketchReceiptEffect {
  const row = (status: SketchEffectStatus, reducedMotion = false): SketchReceiptEffect =>
    ({ part: effect.part, effect: effect.effect, enabled: effect.enabled, status, reducedMotion });
  if (effect.deferred) return row("deferred");
  const gate = new RegExp(`\\beffectEnabled\\s*\\(\\s*${literal(effect.part, 1)}\\s*,\\s*${literal(effect.effect, 2)}\\s*\\)`);
  const gated = graph.filesMatching(gate);
  const fixed = NOT_SWITCHABLE.has(effect.effect);
  if (gated.length) {
    if (fixed) return row("not_switchable");
    const wired = gated.filter((file) => importsSiteEffects(graph, file));
    if (!wired.length) return row("ungated");
    return row("switchable", wired.some((file) => REDUCED_MOTION.test(graph.files.get(file) ?? "")));
  }
  const partId = new RegExp(literal(effect.part));
  const effectId = new RegExp(literal(effect.effect));
  if (graph.filesMatching(DYNAMIC_GATE).some((file) => {
    const content = graph.files.get(file) ?? "";
    return partId.test(content) || effectId.test(content);
  })) return row("unverified");
  // The effect's own code without the gate: in the part's files and what they import, or anywhere a page reaches.
  const evidence = partEvidence.get(effect.part) ?? [];
  const scope = new Set<string>();
  for (const file of evidence) for (const reached of graph.closure(file)) scope.add(reached);
  const files = [...(scope.size ? scope : graph.site)]
    .filter((path) => path !== SITE_EFFECTS_PATH && path !== `src/${SITE_EFFECTS_PATH}`)
    .map((path) => ({ path, content: graph.files.get(path) ?? "", type: null }));
  const detected = detectSourceEffects({ files, dependencyFiles: [], npm: [] }).some((found) => found.id === effect.effect);
  if (!detected) return row("missing");
  return row(fixed ? "not_switchable" : "ungated");
}

function checkFunction(graph: ProjectGraph, fn: SketchFunctionCheck): SketchReceiptFunction {
  const present = fn.componentPaths.flatMap((path) => {
    const normalized = normalizePath(path);
    const stem = normalized.replace(/\.(?:tsx|ts|jsx|js)$/, "");
    return [normalized, `src/${normalized}`, ...CODE_EXTENSIONS.map((ext) => `${stem}${ext}`), ...CODE_EXTENSIONS.map((ext) => `src/${stem}${ext}`)]
      .filter((candidate, index, all) => all.indexOf(candidate) === index && graph.files.has(candidate));
  });
  const use: SketchFunctionUse = !present.length ? "missing" : present.some((file) => graph.site.has(file)) ? "used" : "file_only";
  return { id: fn.id, label: fn.label, use };
}

/** Parts and effects against the built files. Pure; may throw on malformed input (the receipt catches). */
export function checkSketchParts(files: readonly ProjectFile[], expect: Expect): Pick<SketchBuildReceiptV1, "parts" | "effects"> {
  const graph = new ProjectGraph(files);
  const checked = expect.parts.map((part) => checkPart(graph, part));
  const evidence = new Map(checked.map((part) => [part.id, part.evidence]));
  return {
    parts: checked.map(({ evidence: _evidence, ...part }) => part),
    effects: expect.effects.map((effect) => checkEffect(graph, effect, evidence)),
  };
}

/** The clicked functions' components against the built files. Pure. */
export function checkSketchFunctions(files: readonly ProjectFile[], functions: readonly SketchFunctionCheck[]): SketchReceiptFunction[] {
  const graph = new ProjectGraph(files);
  return functions.filter((fn) => fn.componentPaths.length > 0).map((fn) => checkFunction(graph, fn));
}

/**
 * The client component files a dossier installs (`files[].role` client, `.tsx`/`.jsx`):
 * what has to be used on a page for the function to be on the site. Empty for a
 * dossier without one (a hook, a server route): it is then not checked.
 */
export function dossierComponentPaths(entry: { files?: readonly { path: string; role: string }[] }): string[] {
  return (entry.files ?? []).filter((file) => file.role === "client" && /\.(?:tsx|jsx)$/.test(file.path)).map((file) => file.path);
}

export type SketchReceiptInput = {
  files: readonly ProjectFile[];
  build: SketchBuildInput;
  /** The clicked functions, or a function giving them: read inside the receipt's guard, so a failing catalogue read cannot throw. */
  functions?: readonly SketchFunctionCheck[] | (() => readonly SketchFunctionCheck[]);
  pinned?: readonly { path: string; digest: string; restored: boolean }[];
};

function functionsOf(input: SketchReceiptInput): readonly SketchFunctionCheck[] {
  const functions = input.functions;
  return typeof functions === "function" ? functions() : functions ?? [];
}

function unverifiedReceipt(input: SketchReceiptInput, functions: readonly SketchFunctionCheck[]): SketchBuildReceiptV1 {
  const expect = input?.build?.expect;
  const parts = Array.isArray(expect?.parts) ? expect.parts : [];
  const effects = Array.isArray(expect?.effects) ? expect.effects : [];
  return {
    v: 1,
    preparation: {
      id: String(input?.build?.preparation?.id ?? ""),
      revision: Number(input?.build?.preparation?.revision ?? 0),
      digest: String(input?.build?.preparation?.digest ?? ""),
    },
    checked: false,
    parts: parts.map((part) => ({
      id: String(part?.id ?? ""), kind: String(part?.kind ?? "section"), title: String(part?.title ?? ""),
      route: String(part?.route ?? "/"), item: typeof part?.item === "string" ? part.item : null,
      static: "unmarked", use: part?.deferredBecause ? "deferred" : "unverified", deferredBecause: part?.deferredBecause ?? null,
    })),
    effects: effects.map((effect) => ({
      part: String(effect?.part ?? ""), effect: String(effect?.effect ?? ""), enabled: effect?.enabled !== false,
      status: effect?.deferred ? "deferred" : "unverified", reducedMotion: false,
    })),
    functions: functions.filter((fn) => fn?.componentPaths?.length)
      .map((fn) => ({ id: String(fn.id), label: String(fn.label), use: "unverified" })),
    pinned: [...(input?.pinned ?? [])],
    sourcesDigest: input?.build?.sourcesDigest ?? null,
  };
}

/**
 * The receipt for a version built from a sketch. Never throws: a failing
 * check gives every row `unverified` and `checked: false`; a failure while
 * building even that gives an empty receipt.
 */
export function buildSketchBuildReceipt(input: SketchReceiptInput): SketchBuildReceiptV1 {
  let functions: readonly SketchFunctionCheck[] = [];
  try {
    functions = functionsOf(input);
    const { parts, effects } = checkSketchParts(input.files, input.build.expect);
    return {
      v: 1,
      preparation: { ...input.build.preparation },
      checked: true,
      parts,
      effects,
      functions: checkSketchFunctions(input.files, functions),
      pinned: (input.pinned ?? []).map(({ path, digest, restored }) => ({ path, digest, restored })),
      sourcesDigest: input.build.sourcesDigest ?? null,
    };
  } catch {
    try {
      return unverifiedReceipt(input, Array.isArray(functions) ? functions : []);
    } catch {
      return { v: 1, preparation: { id: "", revision: 0, digest: "" }, checked: false, parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null };
    }
  }
}
