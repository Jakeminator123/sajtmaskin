/**
 * The sketch receipt's static check (L4 PR G, Leverans 4 §5 A): for a version
 * built from a confirmed sketch, whether each part the sketch promised is in
 * the built files AND used where the sketch put it, whether each effect can
 * be switched, and whether each clicked function's components are used.
 *
 * "Used" follows the import chain: a part counts on a page when a file with
 * its marker (`data-sajtmaskin-part="p3"`, or only the library item's
 * `data-sajtmaskin-item`) is the page's own file, one of its layouts, or
 * reached from them through runtime imports. A component that exists as a
 * file but that no page imports is `file_only` (the night's paid build,
 * 2026-12-14: `components/gallery-lightbox.tsx` was written and never imported).
 *
 * When the chain cannot be read with certainty the answer is `unverified`,
 * never a false "used": a type-only import (`import type`, `import { type X }`)
 * is no use; a re-export (a barrel file) is followed only for the names the
 * importer takes from it, and `export *` or a namespace import through a
 * barrel is uncertain; an import inside a `//` comment is no import.
 *
 * No model call, no I/O, and it NEVER throws: a failure gives a receipt whose
 * rows say `unverified` (`checked: false`), never a stopped build (SM-214).
 * Every pattern is linear in the file's length (a pathological file must not
 * hold finalize); the project is read once per receipt. It reports; it
 * decides nothing about the verifier or the build.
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
import type { SketchPartKind } from "@/lib/alina-library/sketch/model";
import type { SketchBuildInput } from "@/lib/builder/preparation/to-create-request";
import {
  readSketchBuildReceipt,
  sketchReceiptPart,
  type SketchBuildReceiptV1,
  type SketchEffectStatus,
  type SketchFunctionUse,
  type SketchPartStatic,
  type SketchPartUse,
  type SketchReceiptEffect,
  type SketchReceiptFunction,
  type SketchReceiptPart,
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
/**
 * A static `import … from "x"` / `export … from "x"` statement at the start of
 * a line or after a `;` (`"use client"; import …`), so never inside a trailing
 * `//` comment; the clause is bounded, so a run of unterminated `import` words
 * stays linear.
 */
const STATIC_IMPORT = /(?:^|;)[ \t]*(import|export)\b([^"'`;]{0,1500}?)\bfrom[ \t]*["']([^"'\n]{1,300})["']/gm;
/** A side-effect import (`import "./x"`) at the start of a line or after a `;`: the module runs, nothing is named. */
const SIDE_EFFECT_IMPORT = /(?:^|;)[ \t]*import[ \t]*["']([^"'\n]{1,300})["']/gm;
/** `import("x")` or `require("x")`: used, whatever it names. Skipped when a `//` comment starts before it on its line. */
const DYNAMIC_IMPORT = /\b(?:import|require)[ \t]*\([ \t]*["']([^"'\n]{1,300})["'][ \t]*\)/g;
/** A local export list, `export { A, B as C }` with no `from` (N2 on #2263). */
const LOCAL_EXPORT_LIST = /(?:^|;)[ \t]*export[ \t]*\{([^{}]{0,2000})\}(?![ \t]*from\b)/gm;
const REDUCED_MOTION = /\buseReducedMotion\b|prefers-reduced-motion|\bmatchMedia\s*\(/;
/** `effectEnabled(` whose first or second argument is not a string literal. */
const DYNAMIC_GATE = /\beffectEnabled\s*\(\s*(?:[^"'`\s)]|["'`][^"'`\n]{0,200}["'`]\s*,\s*[^"'`\s)])/;
const DYNAMIC_PART_MARKER = new RegExp(`${PART_ATTRIBUTE}\\s*=\\s*\\{(?!\\s*["'\`])`);
/** Any literal part marker, with its id (group 2). */
const ANY_PART_MARKER = new RegExp(`${PART_ATTRIBUTE}\\s*=\\s*(?:\\{\\s*)?(["'\`])([^"'\`\\n]{1,80})\\1`, "g");
/** Bounded work: the check reads at most this many files and characters per file. */
const MAX_FILES = 4_000;
const MAX_FILE_CHARS = 400_000;
/** At most this many (file, names) visits per walk: a guard, never reached by a real project. */
const MAX_VISITS = 50_000;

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

/** Block comments out in one pass (an unclosed `/*` keeps the rest), then whole-line `//` comments. Linear. */
function stripComments(code: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = code.indexOf("/*", at);
    const close = open < 0 ? -1 : code.indexOf("*/", open + 2);
    if (close < 0) {
      out += code.slice(at);
      break;
    }
    out += `${code.slice(at, open)} `;
    at = close + 2;
  }
  // `[ \t]*`, not `\s*`: with `\s*` a long run of blank lines made this quadratic (F1 on #2263).
  return out.replace(/^[ \t]*\/\/.*$/gm, "");
}

/** The names an import or export clause takes: `*` for a namespace or `export *`, empty for types only. */
type Names = "*" | ReadonlySet<string>;

/** `{ A, type B, C as D }` → the source names, without type-only ones. Null when not a brace list. */
function braceNames(clause: string, side: "source" | "local"): Set<string> | null {
  const match = /\{([^}]*)\}/.exec(clause);
  if (!match) return null;
  const names = new Set<string>();
  for (const raw of match[1].split(",")) {
    const entry = raw.trim();
    if (!entry || /^type\s/.test(entry)) continue;
    const [source, local] = entry.split(/\s+as\s+/);
    names.add((side === "source" ? source : local ?? source).trim());
  }
  return names;
}

type Edge = { target: string; kind: "import" | "reexport"; names: Names; exported?: ReadonlyMap<string, string> | "*" };

function importEdge(clause: string): Names | null {
  const body = clause.trim();
  if (/^type\b/.test(body)) return null; // `import type …`
  if (/^\*\s+as\b/.test(body) || /,\s*\*\s+as\b/.test(body)) return "*";
  const names = new Set<string>();
  const braces = braceNames(body, "source");
  if (braces) for (const name of braces) names.add(name);
  const head = body.replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim();
  if (head) names.add("default");
  // `import { type A } from` names nothing at run time.
  return names.size ? names : null;
}

/** An import clause's local bindings → the names they take (`"*"` for a namespace). Empty for types only. */
function importBindings(clause: string): Map<string, string> {
  const body = clause.trim();
  const bindings = new Map<string, string>();
  if (/^type\b/.test(body)) return bindings;
  const namespace = /\*\s+as\s+([\w$]+)/.exec(body);
  if (namespace) bindings.set(namespace[1], "*");
  const match = /\{([^}]*)\}/.exec(body);
  if (match) {
    for (const raw of match[1].split(",")) {
      const entry = raw.trim();
      if (!entry || /^type\s/.test(entry)) continue;
      const [source, local] = entry.split(/\s+as\s+/);
      bindings.set((local ?? source).trim(), source.trim());
    }
  }
  const head = /^([\w$]+)/.exec(body.replace(/\*\s+as\s+[\w$]+/, "").replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim());
  if (head) bindings.set(head[1], "default");
  return bindings;
}

/**
 * Where a `//` comment starts on each line, outside string literals (N5 on
 * #2263: a URL in a string is no comment). One pass over the file.
 */
function commentStarts(code: string): Map<number, number> {
  const starts = new Map<number, number>();
  let lineStart = 0;
  let quote: string | null = null;
  let inComment = false;
  for (let at = 0; at < code.length; at++) {
    const char = code[at];
    if (char === "\n") {
      lineStart = at + 1;
      if (quote !== "`") quote = null;
      inComment = false;
      continue;
    }
    if (inComment) continue;
    if (quote) {
      if (char === "\\") at++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "/" && code[at + 1] === "/") {
      starts.set(lineStart, at);
      inComment = true;
    }
  }
  return starts;
}

function reexportEdge(clause: string):{ names: Names; exported: ReadonlyMap<string, string> | "*" } | null {
  const body = clause.trim();
  if (/^type\b/.test(body)) return null; // `export type { … } from`
  if (/^\*/.test(body)) {
    const alias = /^\*\s+as\s+([\w$]+)/.exec(body);
    return alias ? { names: "*", exported: new Map([[alias[1], "*"]]) } : { names: "*", exported: "*" };
  }
  const sources = braceNames(body, "source");
  const locals = braceNames(body, "local");
  if (!sources || !locals || !sources.size) return null;
  const exported = new Map<string, string>();
  const sourceList = [...sources];
  [...locals].forEach((local, index) => exported.set(local, sourceList[index] ?? local));
  return { names: new Set(sources), exported };
}

/** The built project as an import graph: pages, layouts and what each page uses, certainly or not. */
class ProjectGraph {
  readonly files = new Map<string, string>();
  private readonly edges = new Map<string, Edge[]>();
  private readonly walks = new Map<string, { certain: Set<string>; uncertain: Set<string> }>();
  private readonly detected = new Map<string, Set<string>>();
  /** Route → the files that page uses for certain (its page file, layouts and their runtime imports). */
  readonly routes = new Map<string, Set<string>>();
  /** Route → files reached only through an uncertain step (a barrel taken whole). */
  readonly routesUncertain = new Map<string, Set<string>>();
  readonly site = new Set<string>();
  readonly siteUncertain = new Set<string>();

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
      const route = routeOfDir(dir);
      const certain = this.routes.get(route) ?? new Set<string>();
      const uncertain = this.routesUncertain.get(route) ?? new Set<string>();
      for (const entry of entries) {
        const walk = this.walk(entry);
        for (const file of walk.certain) certain.add(file);
        for (const file of walk.uncertain) uncertain.add(file);
      }
      for (const file of certain) uncertain.delete(file);
      this.routes.set(route, certain);
      this.routesUncertain.set(route, uncertain);
      for (const file of certain) this.site.add(file);
      for (const file of uncertain) this.siteUncertain.add(file);
    }
    for (const file of this.site) this.siteUncertain.delete(file);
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

  edgesOf(path: string): Edge[] {
    const cached = this.edges.get(path);
    if (cached) return cached;
    const content = this.files.get(path) ?? "";
    const list: Edge[] = [];
    const add = (spec: string, edge: Omit<Edge, "target">) => {
      const target = this.resolve(path, spec);
      if (target && target !== path) list.push({ target, ...edge });
    };
    const statics = [...content.matchAll(STATIC_IMPORT)];
    // N2 on #2263: `import { A } from "./a"; export { A };` re-exports A. A binding the
    // file only re-exports is followed like `export { A } from "./a"`, so a page taking
    // another name from this file does not use it.
    const localExports = new Map<string, string[]>();
    for (const match of content.matchAll(LOCAL_EXPORT_LIST)) {
      for (const raw of match[1].split(",")) {
        const entry = raw.trim();
        if (!entry || /^type\s/.test(entry)) continue;
        const [local, exported] = entry.split(/\s+as\s+/);
        const name = local.trim();
        localExports.set(name, [...(localExports.get(name) ?? []), (exported ?? local).trim()]);
      }
    }
    // The identifiers the file uses outside its import and export lists, read once (R5 on #2263).
    let used: Set<string> | null = null;
    const onlyReexported = (local: string) => {
      if (!localExports.has(local)) return false;
      used ??= new Set(content.replace(STATIC_IMPORT, ";").replace(LOCAL_EXPORT_LIST, ";").match(/[\w$]+/g) ?? []);
      return !used.has(local);
    };
    for (const match of statics) {
      if (match[1] === "import") {
        const names = importEdge(match[2]);
        if (!names) continue;
        const bindings = localExports.size ? importBindings(match[2]) : new Map<string, string>();
        if (bindings.size && [...bindings.keys()].every(onlyReexported)) {
          const exported = new Map<string, string>();
          for (const [local, source] of bindings) for (const name of localExports.get(local) ?? []) exported.set(name, source);
          add(match[3], { kind: "reexport", names, exported });
        } else {
          add(match[3], { kind: "import", names });
        }
      } else {
        const reexport = reexportEdge(match[2]);
        if (reexport) add(match[3], { kind: "reexport", ...reexport });
      }
    }
    for (const match of content.matchAll(SIDE_EFFECT_IMPORT)) add(match[1], { kind: "import", names: new Set() });
    let comments: Map<number, number> | null = null;
    // Matches come in order: the line start moves forward only, so finding it stays linear.
    let lineStart = 0;
    let nextNewline = content.indexOf("\n");
    for (const match of content.matchAll(DYNAMIC_IMPORT)) {
      const at = match.index ?? 0;
      while (nextNewline !== -1 && nextNewline < at) {
        lineStart = nextNewline + 1;
        nextNewline = content.indexOf("\n", lineStart);
      }
      comments ??= commentStarts(content);
      const comment = comments.get(lineStart);
      if (comment !== undefined && comment < at) continue;
      add(match[1], { kind: "import", names: "*" });
    }
    this.edges.set(path, list);
    return list;
  }

  /**
   * What a file uses through runtime imports: `certain` follows imports and,
   * through a barrel, only the re-exports whose names were asked for;
   * `uncertain` is what a namespace import or `export *` may reach.
   */
  walk(start: string): { certain: Set<string>; uncertain: Set<string> } {
    const cached = this.walks.get(start);
    if (cached) return cached;
    const certain = new Set<string>();
    const uncertain = new Set<string>();
    const seen = new Set<string>();
    const queue: { file: string; names: Names; sure: boolean }[] = [{ file: start, names: "*", sure: true }];
    let visits = 0;
    while (queue.length && visits++ < MAX_VISITS) {
      const { file, names, sure } = queue.shift()!;
      const key = `${sure ? 1 : 0}|${file}|${names === "*" ? "*" : [...names].sort().join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      (sure ? certain : uncertain).add(file);
      for (const edge of this.edgesOf(file)) {
        if (edge.kind === "import") {
          queue.push({ file: edge.target, names: edge.names, sure });
          continue;
        }
        // A re-export: only the names asked for go on; `*` either side is uncertain.
        if (file === start || names === "*" || edge.exported === "*" || !edge.exported) {
          queue.push({ file: edge.target, names: "*", sure: false });
          continue;
        }
        const wanted = new Set<string>();
        for (const name of names) {
          const source = edge.exported.get(name);
          if (source) wanted.add(source);
        }
        if (!wanted.size) continue;
        queue.push({ file: edge.target, names: wanted.has("*") ? "*" : wanted, sure: sure && !wanted.has("*") });
      }
    }
    for (const file of certain) uncertain.delete(file);
    const result = { certain, uncertain };
    this.walks.set(start, result);
    return result;
  }

  /** The file and everything it may reach (certain or not): the scope an effect's code is looked for in. */
  closure(start: string): Set<string> {
    const { certain, uncertain } = this.walk(start);
    return new Set([...certain, ...uncertain]);
  }

  filesMatching(pattern: RegExp, extra?: (content: string) => boolean): string[] {
    const out: string[] = [];
    for (const [path, content] of this.files) {
      if (path === SITE_EFFECTS_PATH || path === `src/${SITE_EFFECTS_PATH}`) continue;
      if (pattern.test(content) || (extra?.(content) ?? false)) out.push(path);
    }
    return out;
  }

  /** Effect ids found in these files' code, once per set of files. */
  effectsIn(paths: readonly string[]): Set<string> {
    const key = [...paths].sort().join("\n");
    const cached = this.detected.get(key);
    if (cached) return cached;
    const files = paths
      .filter((path) => path !== SITE_EFFECTS_PATH && path !== `src/${SITE_EFFECTS_PATH}`)
      .map((path) => ({ path, content: this.files.get(path) ?? "", type: null }));
    const found = new Set(detectSourceEffects({ files, dependencyFiles: [], npm: [] }).map((effect) => effect.id as string));
    this.detected.set(key, found);
    return found;
  }
}

function partUseOn(graph: ProjectGraph, evidence: readonly string[], route: string | null): SketchPartUse {
  if (!evidence.length) return "missing";
  const has = (set: ReadonlySet<string> | undefined) => Boolean(set && evidence.some((file) => set.has(file)));
  if (route === null) return has(graph.site) ? "on_page" : has(graph.siteUncertain) ? "unverified" : "file_only";
  const key = normalizeRoute(route);
  if (has(graph.routes.get(key))) return "on_page";
  if (has(graph.routesUncertain.get(key))) return "unverified";
  if (has(graph.site)) return "other_page";
  return has(graph.siteUncertain) ? "unverified" : "file_only";
}

function markerFiles(graph: ProjectGraph, partId: string): string[] {
  const exact = new RegExp(`${PART_ATTRIBUTE}\\s*=\\s*(?:\\{\\s*)?${literal(partId)}`);
  const idLiteral = new RegExp(literal(partId));
  return graph.filesMatching(exact, (content) => DYNAMIC_PART_MARKER.test(content) && idLiteral.test(content));
}

/** How far around an item marker its tag is looked for: bounded, so many markers stay linear. */
const TAG_WINDOW = 2_000;

/** The opening tag around `at`: from the `<` before it to the first `>` after it that ends no `=>`. */
function tagAround(content: string, at: number): string {
  const from = Math.max(0, at - TAG_WINDOW);
  const lt = content.slice(from, at).lastIndexOf("<");
  const start = lt < 0 ? from : from + lt;
  const limit = Math.min(content.length, at + TAG_WINDOW);
  // Searched only up to `limit`, so many markers stay linear (R5 on #2263).
  const after = content.slice(at, limit);
  let end = 0;
  for (;;) {
    end = after.indexOf(">", end);
    if (end < 0) return content.slice(start, limit);
    if (content[at + end - 1] !== "=") return content.slice(start, at + end + 1);
    end += 1;
  }
}

/**
 * Files where the library item's marker sits on a tag that belongs to no other
 * part: a tag carrying another part's marker (or a dynamic one) is that part's,
 * so two parts built from the same item never answer for each other (F3 on
 * #2263). Checked per tag, not per file, so the item beside another part's
 * section in the same page file still counts (N3 on #2263).
 */
function itemFiles(graph: ProjectGraph, partId: string, item: string | null): string[] {
  if (!item) return [];
  const own = new RegExp(`${ITEM_ATTRIBUTE}\\s*=\\s*(?:\\{\\s*)?${literal(item)}`, "g");
  return graph.filesMatching(new RegExp(own.source)).filter((path) => {
    const content = graph.files.get(path) ?? "";
    for (const match of content.matchAll(own)) {
      const tag = tagAround(content, match.index ?? 0);
      if (DYNAMIC_PART_MARKER.test(tag)) continue;
      if ([...tag.matchAll(ANY_PART_MARKER)].some((marker) => marker[2] !== partId)) continue;
      return true;
    }
    return false;
  });
}

/**
 * `sharedItem`: another part in the plan is built from the same library item.
 * A hit on only the item's marker could then be the other part's (R1 on
 * #2263: an item marker on a child of the other part's root, a tag the window
 * cannot read), so it is never "used", only not certain.
 */
function checkPart(graph: ProjectGraph, part: Expect["parts"][number], sharedItem = false): SketchReceiptPart & { evidence: string[] } {
  const marked = markerFiles(graph, part.id);
  const items = marked.length ? [] : itemFiles(graph, part.id, part.item);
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
    use: part.deferredBecause ? "deferred"
      : statik === "item_only" && sharedItem ? "unverified"
      : partUseOn(graph, evidence, route),
    deferredBecause: part.deferredBecause,
    ...(part.dossierId && { dossierId: part.dossierId }),
    ...(part.content && { content: part.content }),
    evidence,
  };
}

function importsSiteEffects(graph: ProjectGraph, file: string): boolean {
  return graph.edgesOf(file).some((edge) => edge.target === SITE_EFFECTS_PATH || edge.target === `src/${SITE_EFFECTS_PATH}`);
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
  const files = [...(scope.size ? scope : new Set([...graph.site, ...graph.siteUncertain]))];
  if (!graph.effectsIn(files).has(effect.effect)) return row("missing");
  return row(fixed ? "not_switchable" : "ungated");
}

/**
 * Every client component of the function must be used for `used` (a provider
 * in the layout alone is not the function, F4 on #2263); some used is `partial`.
 */
function checkFunction(graph: ProjectGraph, fn: SketchFunctionCheck): SketchReceiptFunction {
  const found = fn.componentPaths.map((path) => {
    const normalized = normalizePath(path);
    const stem = normalized.replace(/\.(?:tsx|ts|jsx|js)$/, "");
    return [normalized, `src/${normalized}`, ...CODE_EXTENSIONS.map((ext) => `${stem}${ext}`), ...CODE_EXTENSIONS.map((ext) => `src/${stem}${ext}`)]
      .find((candidate) => graph.files.has(candidate)) ?? null;
  });
  const present = found.filter((path): path is string => path !== null);
  const used = present.filter((file) => graph.site.has(file));
  const unsure = present.filter((file) => !graph.site.has(file) && graph.siteUncertain.has(file));
  const use: SketchFunctionUse = !present.length ? "missing"
    : used.length === found.length ? "used"
    : unsure.length ? "unverified"
    : used.length ? "partial"
    : "file_only";
  return { id: fn.id, label: fn.label, use, paths: [...fn.componentPaths] };
}

function partsOnGraph(graph: ProjectGraph, expect: Expect): Pick<SketchBuildReceiptV1, "parts" | "effects"> {
  const itemCounts = new Map<string, number>();
  for (const part of expect.parts) if (part.item) itemCounts.set(part.item, (itemCounts.get(part.item) ?? 0) + 1);
  const checked = expect.parts.map((part) => checkPart(graph, part, Boolean(part.item && (itemCounts.get(part.item) ?? 0) > 1)));
  const evidence = new Map(checked.map((part) => [part.id, part.evidence]));
  return {
    parts: checked.map(({ evidence: _evidence, ...part }) => part),
    effects: expect.effects.map((effect) => checkEffect(graph, effect, evidence)),
  };
}

function functionsOnGraph(graph: ProjectGraph, functions: readonly SketchFunctionCheck[]): SketchReceiptFunction[] {
  return functions.filter((fn) => fn.componentPaths.length > 0).map((fn) => checkFunction(graph, fn));
}

/** Parts and effects against the built files. Pure; may throw on malformed input (the receipt catches). */
export function checkSketchParts(files: readonly ProjectFile[], expect: Expect): Pick<SketchBuildReceiptV1, "parts" | "effects"> {
  return partsOnGraph(new ProjectGraph(files), expect);
}

/** The clicked functions' components against the built files. Pure. */
export function checkSketchFunctions(files: readonly ProjectFile[], functions: readonly SketchFunctionCheck[]): SketchReceiptFunction[] {
  return functionsOnGraph(new ProjectGraph(files), functions);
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
      .map((fn) => ({ id: String(fn.id), label: String(fn.label), use: "unverified", paths: [...fn.componentPaths] })),
    pinned: [...(input?.pinned ?? [])],
    sourcesDigest: input?.build?.sourcesDigest ?? null,
  };
}

const EMPTY_RECEIPT: SketchBuildReceiptV1 = {
  v: 1, preparation: { id: "", revision: 0, digest: "" }, checked: false, parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null,
};

/**
 * The receipt for a version built from a sketch. Never throws: a failing
 * check gives every row `unverified` and `checked: false`; a failure while
 * building even that gives an empty receipt. The project is read once.
 */
export function buildSketchBuildReceipt(input: SketchReceiptInput): SketchBuildReceiptV1 {
  let functions: readonly SketchFunctionCheck[] = [];
  try {
    functions = functionsOf(input);
    const graph = new ProjectGraph(input.files);
    const { parts, effects } = partsOnGraph(graph, input.build.expect);
    return {
      v: 1,
      preparation: { ...input.build.preparation },
      checked: true,
      parts,
      effects,
      functions: functionsOnGraph(graph, functions),
      pinned: (input.pinned ?? []).map(({ path, digest, restored }) => ({ path, digest, restored })),
      sourcesDigest: input.build.sourcesDigest ?? null,
    };
  } catch {
    try {
      return unverifiedReceipt(input, Array.isArray(functions) ? functions : []);
    } catch {
      return { ...EMPTY_RECEIPT };
    }
  }
}

/** The expectations a stored receipt was checked against: exactly what the check reads of the plan. */
function expectOf(receipt: SketchBuildReceiptV1): Expect {
  return {
    parts: receipt.parts.map((part) => ({
      id: part.id,
      kind: part.kind as SketchPartKind,
      title: part.title,
      route: part.route,
      item: part.item,
      outcomeIfAbsent: part.deferredBecause ? "deferred" : "missing",
      deferredBecause: part.deferredBecause,
      mount: { route: part.route === "*" ? null : part.route, sectionId: null, shown: "inline" },
      capabilityId: null,
      dossierId: part.dossierId ?? null,
      ...(part.content && { content: part.content }),
    })),
    effects: receipt.effects.map((effect) => ({
      part: effect.part,
      effect: effect.effect as Expect["effects"][number]["effect"],
      enabled: effect.enabled,
      dossierId: null,
      deferred: effect.status === "deferred",
    })),
  };
}

/**
 * F5 on #2263: an in-place repair replaces a version's files and its message.
 * The receipt on the replaced message is read back and checked again against
 * the repaired files, so the version's message always describes its own
 * files. Null when the replaced message has no receipt. Never throws.
 */
export function refreshSketchReceiptPart(replacedUiParts: unknown, filesJson: string): Record<string, unknown> | null {
  try {
    const prior = readSketchBuildReceipt(replacedUiParts);
    if (!prior) return null;
    const files = parseFilesJson(filesJson);
    const input: SketchReceiptInput = {
      files: files ?? [],
      build: { preparation: prior.preparation, pinnedFiles: [], expect: expectOf(prior), sourcesDigest: prior.sourcesDigest },
      functions: prior.functions.flatMap((fn) => (fn.paths?.length ? [{ id: fn.id, label: fn.label, componentPaths: fn.paths }] : [])),
      pinned: prior.pinned,
    };
    // Unreadable repaired files: say it could not be checked, never "missing".
    // The new receipt carries no basis: the version writer stamps it (`sketch-receipt-basis.server.ts`).
    return sketchReceiptPart(files ? buildSketchBuildReceipt(input) : unverifiedReceipt(input, functionsOf(input)));
  } catch {
    return null;
  }
}

/** A version's `files_json` as files, or null when it cannot be read. */
export function parseFilesJson(filesJson: string): ProjectFile[] | null {
  try {
    const parsed: unknown = JSON.parse(filesJson);
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((entry) => entry && typeof entry === "object"
      && typeof (entry as ProjectFile).path === "string" && typeof (entry as ProjectFile).content === "string"
      ? [{ path: (entry as ProjectFile).path, content: (entry as ProjectFile).content }] : []);
  } catch {
    return null;
  }
}
