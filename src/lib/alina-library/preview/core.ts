/**
 * Pure module-graph helpers for the registry item preview.
 *
 * `createPreviewCore` is SELF-CONTAINED on purpose: the preview shell embeds
 * its source with `createPreviewCore.toString()` and runs the very same code in
 * the sandboxed iframe, while the tests call the exported instance. Inside the
 * factory: no imports, no references to module-level values, no `import(` /
 * `require` / `process` / `import.meta` (bundlers rewrite those). Types are
 * fine (erased). `core.test.ts` evaluates the stringified factory to catch a
 * leak.
 */

export type PreviewFileKind = "script" | "css" | "json" | "asset" | "other";
export type PreviewEntryKind = "page" | "demo" | "block" | "component";

export interface PreviewInputFile {
  path: string;
  content: string;
  /** True for the item's own files, false for registry dependencies. */
  own: boolean;
  /** Registry file type such as `registry:ui`, when known. */
  type?: string | null;
}

export interface PreviewEntry {
  path: string;
  kind: PreviewEntryKind;
}

export interface PlanFile {
  path: string;
  own: boolean;
  /** Transformed JavaScript for scripts, raw text for css/json. Null when the transform failed. */
  code: string | null;
  error?: string | null;
}

export interface PlanInput {
  files: PlanFile[];
  entryPath: string;
  /** Packages the item declares, optionally `name@version`. */
  npm: string[];
  /** Baseline pins of the customer project (`name` → exact version). */
  pins: Record<string, string>;
}

export interface PlanModule {
  /** Import-map key, e.g. `@/registry/new-york-v4/ui/button` or `@/__sm__/utils`. */
  key: string;
  code: string;
  /** Source path for local files, null for built-in modules. */
  path: string | null;
}

export interface PlanMissing {
  specifier: string;
  from: string;
}

export interface PreviewPlan {
  modules: PlanModule[];
  /** Bare specifier → CDN URL. */
  remote: Record<string, string>;
  entryKey: string;
  /** Export names of the entry module in source order (`default` included). */
  entryExports: string[];
  /** Concatenated item CSS for the Tailwind browser build. */
  css: string;
  missing: PlanMissing[];
  /** Files that failed to transform but are imported; they render as placeholders. */
  failed: { path: string; message: string }[];
  /** Specifiers whose namespaces carry `MotionConfig` / `MotionGlobalConfig`. */
  motionSpecifiers: string[];
  /** npm CSS imports and similar that the preview skips. */
  ignored: string[];
  /** Set when nothing can render (e.g. the entry itself failed). */
  fatal: string | null;
}

export function createPreviewCore() {
  const SCRIPT_EXT = /\.(?:tsx|ts|jsx|js|mjs|cjs|mts|cts)$/i;
  const ASSET_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mp3|wav|woff2?|ttf|otf)$/i;
  const GENERIC_BASENAMES = ["index", "utils", "types", "constants", "config", "data", "page", "layout", "styles"];
  const BUILTIN = "@/__sm__/";
  const REACT_EXTERNALS = "react,react-dom";
  const ESM = "https://esm.sh/";
  const MOTION_SHIMMED = ["motion/react", "framer-motion"];

  function normalizePath(path: string): string {
    const out: string[] = [];
    for (const part of String(path).replace(/\\/g, "/").split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        out.pop();
        continue;
      }
      out.push(part);
    }
    return out.join("/");
  }

  function dirname(path: string): string {
    const normal = normalizePath(path);
    const at = normal.lastIndexOf("/");
    return at < 0 ? "" : normal.slice(0, at);
  }

  function basename(path: string): string {
    const normal = normalizePath(path);
    return normal.slice(normal.lastIndexOf("/") + 1);
  }

  function fileKind(path: string): PreviewFileKind {
    if (SCRIPT_EXT.test(path)) return /\.d\.ts$/i.test(path) ? "other" : "script";
    if (/\.css$/i.test(path)) return "css";
    if (/\.json$/i.test(path)) return "json";
    if (ASSET_EXT.test(path)) return "asset";
    return "other";
  }

  function stripScriptExtension(path: string): string {
    return path.replace(SCRIPT_EXT, "");
  }

  /** `registry/x/ui/button.tsx` → `@/registry/x/ui/button`; `lib/index.ts` → `@/lib`. */
  function moduleKeyForPath(path: string): string {
    let normal = normalizePath(path);
    if (fileKind(normal) === "script") normal = stripScriptExtension(normal).replace(/(^|\/)index$/, "");
    return "@/" + normal;
  }

  /** Sucrase transforms for a file name. */
  function transformsFor(path: string): string[] {
    if (/\.(?:ts|mts|cts)$/i.test(path)) return ["typescript"];
    if (/\.tsx$/i.test(path)) return ["typescript", "jsx"];
    return ["jsx"];
  }

  function isLocalSpecifier(spec: string): boolean {
    return (
      spec === "cn" ||
      spec === "." ||
      spec === ".." ||
      spec.startsWith("./") ||
      spec.startsWith("../") ||
      spec.startsWith("@/") ||
      spec.startsWith("~/")
    );
  }

  function isUrlSpecifier(spec: string): boolean {
    return /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(spec) && !/^node:/i.test(spec);
  }

  /** `@scope/pkg/sub` → `@scope/pkg`; `pkg/sub` → `pkg`. */
  function packageNameOf(spec: string): string {
    const parts = spec.split("/");
    return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  }

  // Statement-level static imports/exports. The clause may span lines but holds no quotes.
  const STATIC_FROM = /(^|[\n;}])(\s*(?:import|export)\b[^;'"`]*?\bfrom\s*)(["'])([^"'\n]+)\3/g;
  const SIDE_EFFECT = /(^|[\n;}])(\s*import\s*)(["'])([^"'\n]+)\3/g;
  const DYNAMIC = /(\bimport\s*\(\s*)(["'])([^"'\n]+)\2(\s*\))/g;

  function findImportSpecifiers(code: string): string[] {
    const seen: string[] = [];
    const add = (spec: string) => {
      if (seen.indexOf(spec) < 0) seen.push(spec);
    };
    let match: RegExpExecArray | null;
    STATIC_FROM.lastIndex = 0;
    while ((match = STATIC_FROM.exec(code))) add(match[4]);
    SIDE_EFFECT.lastIndex = 0;
    while ((match = SIDE_EFFECT.exec(code))) add(match[4]);
    DYNAMIC.lastIndex = 0;
    while ((match = DYNAMIC.exec(code))) add(match[3]);
    return seen;
  }

  function rewriteImportSpecifiers(code: string, map: Record<string, string>): string {
    const swap = (spec: string) => (Object.prototype.hasOwnProperty.call(map, spec) ? map[spec] : spec);
    return code
      .replace(STATIC_FROM, (_all, lead, clause, quote, spec) => lead + clause + quote + swap(spec) + quote)
      .replace(SIDE_EFFECT, (_all, lead, clause, quote, spec) => lead + clause + quote + swap(spec) + quote)
      .replace(DYNAMIC, (_all, open, quote, spec, close) => open + quote + swap(spec) + quote + close);
  }

  interface ImportedNames {
    hasDefault: boolean;
    namespace: boolean;
    named: string[];
  }

  /** Names one module imports from `spec` (used to build placeholder modules). */
  function findImportedNames(code: string, spec: string): ImportedNames {
    const result: ImportedNames = { hasDefault: false, namespace: false, named: [] };
    const re = /(^|[\n;}])\s*(import|export)\b([^;'"`]*?)\bfrom\s*(["'])([^"'\n]+)\4/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code))) {
      if (match[5] !== spec) continue;
      let clause = match[3].trim().replace(/^type\s+/, "");
      const isExport = match[2] === "export";
      const braces = /\{([^}]*)\}/.exec(clause);
      if (braces) {
        for (const raw of braces[1].split(",")) {
          const item = raw.trim().replace(/^type\s+/, "");
          if (!item) continue;
          const name = item.split(/\s+as\s+/)[0].trim();
          if (name === "default") result.hasDefault = true;
          else if (/^[A-Za-z_$][\w$]*$/.test(name) && result.named.indexOf(name) < 0) result.named.push(name);
        }
        clause = clause.replace(braces[0], "");
      }
      if (/\*/.test(clause)) result.namespace = true;
      const head = clause.replace(/\*\s*as\s+[\w$]+/, "").replace(/,/g, " ").trim();
      if (!isExport && /^[A-Za-z_$][\w$]*$/.test(head)) result.hasDefault = true;
    }
    return result;
  }

  /** Export names in source order; `default` marks a default export. */
  function listExportNames(code: string): string[] {
    const found: { at: number; name: string }[] = [];
    const push = (at: number, name: string) => {
      if (!found.some((entry) => entry.name === name)) found.push({ at, name });
    };
    let match: RegExpExecArray | null;
    const defaults = /(^|[\n;}])\s*export\s+default\b/g;
    while ((match = defaults.exec(code))) push(match.index, "default");
    const decls = /(^|[\n;}])\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
    while ((match = decls.exec(code))) push(match.index, match[2]);
    const lists = /(^|[\n;}])\s*export\s*\{([^}]*)\}/g;
    while ((match = lists.exec(code))) {
      for (const raw of match[2].split(",")) {
        const item = raw.trim().replace(/^type\s+/, "");
        if (!item) continue;
        const parts = item.split(/\s+as\s+/);
        const name = (parts[1] || parts[0]).trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) push(match.index, name);
      }
    }
    found.sort((a, b) => a.at - b.at);
    return found.map((entry) => entry.name);
  }

  function isPascalCase(name: string): boolean {
    return /^[A-Z][A-Za-z0-9_$]*$/.test(name);
  }

  function entryKind(path: string, type?: string | null): PreviewEntryKind {
    const normal = normalizePath(path).toLowerCase();
    const base = stripScriptExtension(basename(normal));
    const kind = String(type || "").toLowerCase();
    if (base === "page") return "page";
    if (/-demo(?:-|$)/.test(base) || /(^|\/)(?:examples?|demos?)\//.test(normal) || kind === "registry:example") return "demo";
    if (/(^|\/)(?:blocks|charts)\//.test(normal) || kind === "registry:block" || kind === "registry:page") return "block";
    return "component";
  }

  /** Picks the file to render among the item's own files. */
  function pickEntry(files: { path: string; type?: string | null }[]): PreviewEntry | null {
    let best: PreviewEntry | null = null;
    let bestScore = 0;
    for (const file of files) {
      if (fileKind(file.path) !== "script") continue;
      const normal = normalizePath(file.path).toLowerCase();
      const kind = entryKind(file.path, file.type);
      const isMarkup = /\.(?:tsx|jsx)$/.test(normal);
      let score: number;
      if (kind === "page") score = 100;
      else if (kind === "demo") score = 90;
      else if (kind === "block") score = isMarkup ? 80 : 20;
      else if (!isMarkup) score = 10;
      else if (/(^|\/)(?:ui|hooks|lib)\//.test(normal)) score = 40;
      else score = 50;
      if (score > bestScore) {
        best = { path: normalizePath(file.path), kind };
        bestScore = score;
      }
    }
    return best;
  }

  function commonPrefix(a: string[], b: string[]): number {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  }

  /**
   * Resolves a local import against the provided files: exact path first, then
   * the longest matching path suffix (`@/components/ui/button` finds
   * `registry/new-york-v4/ui/button.tsx`). A bare basename match is accepted
   * only for distinctive names. Returns a module key or null.
   */
  function resolveLocalImport(spec: string, fromPath: string, keys: string[]): string | null {
    let target: string;
    if (spec === "cn") target = "lib/utils";
    else if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../")) {
      target = normalizePath(dirname(fromPath) + "/" + spec);
    } else if (spec.startsWith("@/") || spec.startsWith("~/")) target = normalizePath(spec.slice(2));
    else return null;
    const selfKey = moduleKeyForPath(fromPath);
    const stem = fileKind(target) === "script" ? stripScriptExtension(target) : target;
    for (const candidate of ["@/" + stem, "@/" + stem.replace(/(^|\/)index$/, "")]) {
      if (candidate !== selfKey && keys.indexOf(candidate) >= 0) return candidate;
    }
    const want = stem.replace(/(^|\/)index$/, "").split("/").filter(Boolean);
    if (!want.length) return null;
    const fromDir = dirname(fromPath).split("/");
    let best: string | null = null;
    let bestScore = 0;
    let bestTie = -1;
    for (const key of keys) {
      if (key === selfKey || key.startsWith(BUILTIN)) continue;
      const segs = key.slice(2).split("/");
      let n = 0;
      while (n < want.length && n < segs.length && want[want.length - 1 - n] === segs[segs.length - 1 - n]) n++;
      if (!n) continue;
      const tie = commonPrefix(segs, fromDir);
      if (n > bestScore || (n === bestScore && tie > bestTie)) {
        best = key;
        bestScore = n;
        bestTie = tie;
      }
    }
    if (!best) return null;
    if (bestScore === 1 && want.length > 1) {
      const name = want[want.length - 1].replace(/\.[a-z0-9]+$/i, "");
      if (GENERIC_BASENAMES.indexOf(name) >= 0) return null;
    }
    return best;
  }

  /** `["recharts@3.8.0", "@scope/x@^1"]` → `{recharts: "3.8.0", "@scope/x": "^1"}`. */
  function declaredVersions(npm: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const raw of npm || []) {
      const entry = String(raw).trim();
      const at = entry.lastIndexOf("@");
      if (at > 0) out[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return out;
  }

  /** CDN URL for a bare specifier. React is pinned so there is exactly one copy. */
  function npmModuleUrl(spec: string, declared: Record<string, string>, pins: Record<string, string>): string {
    const name = packageNameOf(spec);
    const sub = spec.slice(name.length);
    const isReact = name === "react" || name === "react-dom";
    const version = isReact ? pins[name] || "" : declared[name] || pins[name] || "";
    const versioned = name + (version ? "@" + encodeURI(version) : "") + sub;
    if (name === "react") return ESM + versioned;
    if (name === "react-dom") return ESM + versioned + "?external=react";
    return ESM + versioned + "?external=" + REACT_EXTERNALS;
  }

  function jsString(value: string): string {
    return JSON.stringify(value).replace(/</g, "\\u003c");
  }

  function placeholderModule(label: string, names: ImportedNames): string {
    const lines = [
      'import * as React from "react";',
      "function make(name) {",
      "  const Placeholder = function (props) {",
      '    return React.createElement("span", { "data-sm-missing": name, style: { display: "inline-block", border: "1px dashed #d97706", borderRadius: 6, padding: "4px 8px", color: "#b45309", font: "12px/1.4 system-ui, sans-serif" } }, "Saknas: " + name, props && props.children != null ? React.createElement("span", { style: { display: "block" } }, props.children) : null);',
      "  };",
      "  Placeholder.displayName = name;",
      "  return Placeholder;",
      "}",
      "export default make(" + jsString(label) + ");",
    ];
    for (const name of names.named) {
      lines.push(
        isPascalCase(name)
          ? "export const " + name + " = make(" + jsString(name) + ");"
          : "export const " + name + ' = function () { return ""; };',
      );
    }
    return lines.join("\n");
  }

  function fontModule(names: ImportedNames): string {
    const lines = ["const font = (family) => () => ({ className: \"\", variable: \"\", style: { fontFamily: family + \", ui-sans-serif, system-ui, sans-serif\" } });"];
    for (const name of names.named) lines.push("export const " + name + " = font(" + jsString(name.replace(/_/g, " ")) + ");");
    lines.push('export default font("system-ui");');
    return lines.join("\n");
  }

  const NEXT_SHIMS: Record<string, string> = {
    "next/link": [
      'import * as React from "react";',
      "const Link = React.forwardRef(function Link(props, ref) {",
      "  const { href, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, children, ...rest } = props;",
      '  const url = typeof href === "string" ? href : href && typeof href === "object" ? (href.pathname || "#") : "#";',
      '  return React.createElement("a", { ...rest, href: url, ref }, children);',
      "});",
      "export default Link;",
    ].join("\n"),
    "next/image": [
      'import * as React from "react";',
      "const Image = React.forwardRef(function Image(props, ref) {",
      "  const { src, alt, width, height, fill, priority, quality, placeholder, blurDataURL, loader, unoptimized, overrideSrc, style, ...rest } = props;",
      '  const url = src && typeof src === "object" ? (src.default ? src.default.src : src.src) : src;',
      '  const sized = fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style;',
      '  return React.createElement("img", { ...rest, ref, src: url, alt: alt || "", width: fill ? undefined : width, height: fill ? undefined : height, loading: priority ? "eager" : "lazy", decoding: "async", style: sized });',
      "});",
      "export default Image;",
      "export function getImageProps(props) { return { props }; }",
    ].join("\n"),
    "next/navigation": [
      "const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() { return Promise.resolve(); } };",
      "export function useRouter() { return router; }",
      'export function usePathname() { return "/"; }',
      "export function useSearchParams() { return new URLSearchParams(); }",
      "export function useParams() { return {}; }",
      "export function useSelectedLayoutSegment() { return null; }",
      "export function useSelectedLayoutSegments() { return []; }",
      'export function redirect(to) { throw new Error("redirect(" + to + ") stöds inte i förhandsvisningen"); }',
      "export const permanentRedirect = redirect;",
      'export function notFound() { throw new Error("notFound() stöds inte i förhandsvisningen"); }',
      'export function forbidden() { throw new Error("forbidden() stöds inte i förhandsvisningen"); }',
      'export function unauthorized() { throw new Error("unauthorized() stöds inte i förhandsvisningen"); }',
      "export default { useRouter, usePathname };",
    ].join("\n"),
    "next/dynamic": [
      'import * as React from "react";',
      "export default function dynamic(loader, options) {",
      "  const Lazy = React.lazy(() => Promise.resolve(loader()).then((m) => ({ default: (m && m.default) || m })));",
      "  const Loading = options && options.loading;",
      "  return function Dynamic(props) {",
      "    return React.createElement(React.Suspense, { fallback: Loading ? React.createElement(Loading) : null }, React.createElement(Lazy, props));",
      "  };",
      "}",
    ].join("\n"),
    "next/head": "export default function Head() { return null; }",
    "next/script": "export default function Script() { return null; }",
    "next/font/local": 'export default function localFont() { return { className: "", variable: "", style: {} }; }',
    "server-only": "export {};",
    "client-only": "export {};",
  };
  const NEXT_ALIASES: Record<string, string> = {
    "next/legacy/image": "next/image",
    "next/router": "next/navigation",
  };

  const UTILS_MODULE = [
    'import { clsx } from "clsx";',
    'import { twMerge } from "tailwind-merge";',
    "export function cn(...inputs) { return twMerge(clsx(inputs)); }",
  ].join("\n");

  function motionShimModule(realUrl: string): string {
    return [
      "import * as real from " + jsString(realUrl) + ";",
      "export * from " + jsString(realUrl) + ";",
      "function still() { return real.useMotionValue(0); }",
      "export function useScroll(options) {",
      "  const flags = globalThis.__smPreviewFlags;",
      "  if (flags && flags.parallax === false) {",
      "    const scrollX = still(), scrollY = still(), scrollXProgress = still(), scrollYProgress = still();",
      "    return { scrollX, scrollY, scrollXProgress, scrollYProgress };",
      "  }",
      "  return real.useScroll(options);",
      "}",
      "export const useViewportScroll = useScroll;",
    ].join("\n");
  }

  /** Sucrase prefixes "Error transforming <path>: "; the caller already names the file. */
  function transformError(error: string | null | undefined): string {
    return String(error || "kunde inte omvandlas").replace(/^Error transforming [^:]*: /, "");
  }

  /** Strips directives the Tailwind browser build cannot follow. */
  function sanitizeItemCss(css: string): string {
    return String(css)
      .replace(/^\s*@(?:import|plugin|source|config|reference)\b[^;]*;\s*$/gm, "")
      .trim();
  }

  /**
   * Builds the module graph reachable from the entry: rewrites local imports to
   * canonical keys, maps npm specifiers to CDN URLs, swaps framework imports
   * for shims and unresolved local imports for placeholders.
   */
  function planPreview(input: PlanInput): PreviewPlan {
    const plan: PreviewPlan = {
      modules: [],
      remote: {},
      entryKey: "",
      entryExports: [],
      css: "",
      missing: [],
      failed: [],
      motionSpecifiers: [],
      ignored: [],
      fatal: null,
    };
    const byKey: Record<string, PlanFile> = {};
    const keys: string[] = [];
    const ordered = input.files.filter((f) => f.own).concat(input.files.filter((f) => !f.own));
    for (const file of ordered) {
      const kind = fileKind(file.path);
      if (kind === "css") {
        if (file.code) plan.css += (plan.css ? "\n\n" : "") + "/* " + normalizePath(file.path).replace(/\*\//g, "") + " */\n" + sanitizeItemCss(file.code);
        continue;
      }
      if (kind !== "script" && kind !== "json") continue;
      const key = moduleKeyForPath(file.path);
      if (byKey[key]) continue;
      byKey[key] = file;
      keys.push(key);
    }
    const entryKey = moduleKeyForPath(input.entryPath);
    const entry = byKey[entryKey];
    if (!entry) {
      plan.fatal = "Startfilen " + input.entryPath + " saknas bland filerna.";
      return plan;
    }
    if (entry.code == null) {
      plan.fatal = "Fel i " + normalizePath(entry.path) + ": " + transformError(entry.error);
      return plan;
    }
    plan.entryKey = entryKey;
    plan.entryExports = listExportNames(entry.code);

    const declared = declaredVersions(input.npm);
    const builtins: Record<string, string> = {};
    const missingByKey: Record<string, { spec: string; names: ImportedNames }> = {};
    const fontNames: ImportedNames = { hasDefault: false, namespace: false, named: [] };
    const mergeNames = (target: ImportedNames, more: ImportedNames) => {
      target.hasDefault = target.hasDefault || more.hasDefault;
      target.namespace = target.namespace || more.namespace;
      for (const name of more.named) if (target.named.indexOf(name) < 0) target.named.push(name);
    };
    const addRemote = (spec: string) => {
      if (!plan.remote[spec]) plan.remote[spec] = npmModuleUrl(spec, declared, input.pins);
    };
    const utilsModuleKey = () => {
      builtins[BUILTIN + "utils"] = UTILS_MODULE;
      addRemote("clsx");
      addRemote("tailwind-merge");
      return BUILTIN + "utils";
    };
    const placeholderFor = (spec: string, code: string, fromPath: string) => {
      const target = spec.startsWith(".") ? normalizePath(dirname(fromPath) + "/" + spec) : spec.replace(/^[@~]\//, "");
      const key = BUILTIN + "missing/" + stripScriptExtension(target).replace(/[^A-Za-z0-9/_-]/g, "_");
      if (!missingByKey[key]) missingByKey[key] = { spec, names: { hasDefault: false, namespace: false, named: [] } };
      mergeNames(missingByKey[key].names, findImportedNames(code, spec));
      if (!plan.missing.some((m) => m.specifier === spec)) plan.missing.push({ specifier: spec, from: normalizePath(fromPath) });
      return key;
    };

    const queue = [entryKey];
    const visited: Record<string, boolean> = {};
    while (queue.length) {
      const key = queue.shift() as string;
      if (visited[key]) continue;
      visited[key] = true;
      const file = byKey[key];
      if (fileKind(file.path) === "json") {
        plan.modules.push({ key, path: normalizePath(file.path), code: "export default " + (file.code || "null") + ";" });
        continue;
      }
      const code = file.code as string;
      const rewrites: Record<string, string> = {};
      for (const spec of findImportSpecifiers(code)) {
        if (isLocalSpecifier(spec)) {
          const kind = fileKind(spec);
          if (kind === "css") {
            builtins[BUILTIN + "empty"] = "export {};";
            rewrites[spec] = BUILTIN + "empty";
            continue;
          }
          if (kind === "asset") {
            builtins[BUILTIN + "asset"] = 'export default "";';
            rewrites[spec] = BUILTIN + "asset";
            continue;
          }
          const resolved = resolveLocalImport(spec, file.path, keys);
          if (resolved && byKey[resolved].code != null) {
            rewrites[spec] = resolved;
            queue.push(resolved);
            continue;
          }
          if (resolved) {
            const broken = byKey[resolved];
            if (!plan.failed.some((f) => f.path === normalizePath(broken.path))) {
              plan.failed.push({ path: normalizePath(broken.path), message: transformError(broken.error) });
            }
            rewrites[spec] = placeholderFor(spec, code, file.path);
            continue;
          }
          const stem = spec === "cn" ? "lib/utils" : normalizePath(spec.replace(/^[@~]\//, ""));
          if (/(^|\/)lib\/utils$/.test(stripScriptExtension(stem))) {
            rewrites[spec] = utilsModuleKey();
            continue;
          }
          rewrites[spec] = placeholderFor(spec, code, file.path);
          continue;
        }
        if (isUrlSpecifier(spec)) continue;
        const shimName = NEXT_ALIASES[spec] || spec;
        if (shimName === "next/font/google") {
          mergeNames(fontNames, findImportedNames(code, spec));
          rewrites[spec] = BUILTIN + "next/font/google";
          continue;
        }
        if (NEXT_SHIMS[shimName]) {
          builtins[BUILTIN + shimName] = NEXT_SHIMS[shimName];
          rewrites[spec] = BUILTIN + shimName;
          continue;
        }
        if (/^next(?:\/|$)/.test(spec) || /^node:/.test(spec)) {
          rewrites[spec] = placeholderFor(spec, code, file.path);
          continue;
        }
        if (/\.css$/i.test(spec)) {
          builtins[BUILTIN + "empty"] = "export {};";
          rewrites[spec] = BUILTIN + "empty";
          if (plan.ignored.indexOf(spec) < 0) plan.ignored.push(spec);
          continue;
        }
        if (MOTION_SHIMMED.indexOf(spec) >= 0) {
          const shimKey = BUILTIN + "motion/" + spec.replace(/\//g, "-");
          builtins[shimKey] = motionShimModule(npmModuleUrl(spec, declared, input.pins));
          rewrites[spec] = shimKey;
          if (plan.motionSpecifiers.indexOf(shimKey) < 0) plan.motionSpecifiers.push(shimKey);
          continue;
        }
        addRemote(spec);
      }
      plan.modules.push({ key, path: normalizePath(file.path), code: rewriteImportSpecifiers(code, rewrites) });
    }

    if (fontNames.named.length || fontNames.hasDefault) builtins[BUILTIN + "next/font/google"] = fontModule(fontNames);
    for (const key of Object.keys(missingByKey)) {
      builtins[key] = placeholderModule(missingByKey[key].spec, missingByKey[key].names);
    }
    for (const key of Object.keys(builtins)) plan.modules.push({ key, path: null, code: builtins[key] });
    for (const spec of ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client"]) addRemote(spec);
    plan.remote["react/"] = npmModuleUrl("react", declared, input.pins) + "/";
    plan.remote["react-dom/"] = npmModuleUrl("react-dom", declared, input.pins).replace("?external=react", "") + "/";
    return plan;
  }

  /** Swedish notes for a preview that rendered with gaps. */
  function describePlanGaps(plan: PreviewPlan): string | null {
    const notes: string[] = [];
    if (plan.missing.length) {
      notes.push("Saknade filer visas som platshållare: " + plan.missing.map((m) => m.specifier).join(", ") + ".");
    }
    if (plan.failed.length) {
      notes.push("Kunde inte omvandla: " + plan.failed.map((f) => f.path + " (" + f.message + ")").join("; ") + ".");
    }
    if (plan.ignored.length) notes.push("Hoppade över CSS från paket: " + plan.ignored.join(", ") + ".");
    return notes.length ? notes.join(" ") : null;
  }

  return {
    normalizePath,
    fileKind,
    moduleKeyForPath,
    transformsFor,
    isLocalSpecifier,
    packageNameOf,
    findImportSpecifiers,
    rewriteImportSpecifiers,
    findImportedNames,
    listExportNames,
    isPascalCase,
    entryKind,
    pickEntry,
    resolveLocalImport,
    declaredVersions,
    npmModuleUrl,
    sanitizeItemCss,
    planPreview,
    describePlanGaps,
  };
}

export type PreviewCore = ReturnType<typeof createPreviewCore>;

export const previewCore: PreviewCore = createPreviewCore();
