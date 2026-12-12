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
            // The file's rules are in `plan.css` with their own class names, so
            // `styles.card` from a CSS module answers with the plain name.
            builtins[BUILTIN + "styles"] =
              'export default new Proxy({}, { get: function (target, key) { return typeof key === "string" ? key : undefined; } });';
            rewrites[spec] = BUILTIN + "styles";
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

  // ---- Sample props: read the entry's own props type and fill required members.
  // A tiny token scanner plus a recursive-descent reader for TS type syntax. Linear
  // scanning, capped input, capped depth and a step budget; any surprise yields null.

  const SAMPLE_MAX_SOURCE = 150000;
  const SAMPLE_MAX_RELATED = 8;
  const SAMPLE_MAX_STEPS = 400000;
  const SAMPLE_MAX_PARSE_DEPTH = 24;
  const SAMPLE_MAX_VALUE_DEPTH = 12;
  const SAMPLE_MAX_VALUES = 600;
  const SAMPLE_ITEMS = 3;
  const SAMPLE_OPTIONAL_TEXT = ["description", "eyebrow", "subtitle"];
  const SAMPLE_IMAGE =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 10'%3E%3Crect width='16' height='10' fill='%23cbd5e1'/%3E%3C/svg%3E";
  const SAMPLE_POOLS: Record<string, string[]> = {
    id: ["exempel-1", "exempel-2", "exempel-3"],
    href: ["#", "#", "#"],
    image: [SAMPLE_IMAGE, SAMPLE_IMAGE, SAMPLE_IMAGE],
    short: ["Nyhet", "Populär", "Utvald"],
    question: ["Hur fungerar det?", "Vad kostar det?", "Hur snabbt kan vi börja?"],
    answer: [
      "Du berättar vad du behöver, och vi tar hand om resten.",
      "Priset beror på omfattningen. Du får alltid ett fast pris innan vi börjar.",
      "Oftast redan samma vecka som du hör av dig.",
    ],
    title: ["Rubrik för sektionen", "En andra rubrik", "En tredje rubrik"],
    text: [
      "En kort text som visar hur innehållet tar plats.",
      "Ännu en kort text med lite annat innehåll.",
      "En tredje text som fyller ut exemplet.",
    ],
    price: ["495 kr", "895 kr", "1 495 kr"],
    name: ["Exempel", "Exempel två", "Exempel tre"],
    email: ["namn@exempel.se", "info@exempel.se", "hej@exempel.se"],
    phone: ["08-123 45 67", "08-234 56 78", "08-345 67 89"],
    value: ["98 %", "24/7", "3 min"],
    date: ["12 december 2026", "13 december 2026", "14 december 2026"],
  };
  const SAMPLE_NODE_TEXT = ["short", "question", "answer", "title", "text", "price", "name", "value"];

  type SampleKind =
    | "str"
    | "num"
    | "bool"
    | "node"
    | "el"
    | "fn"
    | "nil"
    | "unknown"
    | "lit"
    | "arr"
    | "obj"
    | "union"
    | "inter"
    | "ref"
    | "comp";

  interface SampleNode {
    k: SampleKind;
    v?: string | number | boolean;
    of?: SampleNode | null;
    members?: SampleMember[];
    parts?: SampleNode[];
    name?: string;
    scan?: SampleScan;
  }

  interface SampleMember {
    name: string;
    optional: boolean;
    type: SampleNode;
  }

  /** Tokens as parallel arrays: kind 0 identifier, 1 string, 2 number, 3 punctuation. */
  interface SampleScan {
    kinds: number[];
    vals: string[];
    match: number[];
    decls: Record<string, number>;
    cache: Record<string, SampleNode>;
  }

  interface SampleRun {
    steps: number;
    values: number;
    entry: SampleScan;
    related: string[];
    /** Scanned lazily, only when a type name is not declared in the entry. */
    relatedScans: SampleScan[];
    /** Props the component gives a default itself (`{ items = DEFAULTS }`): left to the component. */
    defaulted: string[];
  }

  interface SampleRead {
    node: SampleNode;
    next: number;
  }

  const SAMPLE_UNKNOWN: SampleNode = { k: "unknown" };
  const SAMPLE_FN: SampleNode = { k: "fn" };

  function sampleNoop(): undefined {
    return undefined;
  }

  function sampleTick(run: SampleRun): void {
    run.steps += 1;
    if (run.steps > SAMPLE_MAX_STEPS) throw new Error("sample budget");
  }

  function isSampleIdentChar(c: string, first: boolean): boolean {
    if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$") return true;
    return !first && c >= "0" && c <= "9";
  }

  function sampleScan(src: string): SampleScan {
    const kinds: number[] = [];
    const vals: string[] = [];
    const n = src.length;
    let i = 0;
    while (i < n) {
      const c = src.charAt(i);
      if (c <= " ") {
        i += 1;
        continue;
      }
      const d = src.charAt(i + 1);
      if (c === "/" && d === "/") {
        const end = src.indexOf("\n", i + 2);
        i = end < 0 ? n : end + 1;
        continue;
      }
      if (c === "/" && d === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        let j = i + 1;
        while (j < n) {
          const e = src.charAt(j);
          if (e === "\\") {
            j += 2;
            continue;
          }
          if (e === c || (c !== "`" && e === "\n")) break;
          j += 1;
        }
        kinds.push(1);
        vals.push(src.slice(i + 1, Math.min(j, n)));
        i = j + 1;
        continue;
      }
      if (isSampleIdentChar(c, true) || (c >= "0" && c <= "9")) {
        let j = i + 1;
        while (j < n && (isSampleIdentChar(src.charAt(j), false) || (c >= "0" && c <= "9" && src.charAt(j) === "."))) j += 1;
        kinds.push(isSampleIdentChar(c, true) ? 0 : 2);
        vals.push(src.slice(i, j));
        i = j;
        continue;
      }
      if (c === "=" && d === ">") {
        kinds.push(3);
        vals.push("=>");
        i += 2;
        continue;
      }
      if (c === "." && d === "." && src.charAt(i + 2) === ".") {
        kinds.push(3);
        vals.push("...");
        i += 3;
        continue;
      }
      kinds.push(3);
      vals.push(c);
      i += 1;
    }

    // Bracket pairs in one pass; a stray closer is ignored, an unclosed opener keeps -1.
    const match: number[] = [];
    const stack: number[] = [];
    for (let t = 0; t < kinds.length; t += 1) {
      match.push(-1);
      if (kinds[t] !== 3) continue;
      const v = vals[t];
      if (v === "(" || v === "[" || v === "{") stack.push(t);
      else if (v === ")" || v === "]" || v === "}") {
        const open = stack.length ? stack[stack.length - 1] : -1;
        const want = v === ")" ? "(" : v === "]" ? "[" : "{";
        if (open >= 0 && vals[open] === want) {
          stack.pop();
          match[open] = t;
          match[t] = open;
        }
      }
    }

    const scan: SampleScan = {
      kinds,
      vals,
      match,
      decls: Object.create(null) as Record<string, number>,
      cache: Object.create(null) as Record<string, SampleNode>,
    };

    // `type Name<..> = ...` and `interface Name<..> extends .. { ... }`; the first declaration wins.
    for (let t = 0; t + 1 < kinds.length; t += 1) {
      if (kinds[t] !== 0 || kinds[t + 1] !== 0) continue;
      const word = vals[t];
      if (word !== "type" && word !== "interface") continue;
      if (t > 0 && kinds[t - 1] === 3 && vals[t - 1] === ".") continue;
      const name = vals[t + 1];
      if (name in scan.decls) continue;
      const p = sampleSkipAnglesQuick(scan, t + 2);
      if (word === "type") {
        if (sampleIsPunct(scan, p, "=")) scan.decls[name] = p + 1;
        continue;
      }
      for (let q = p; q < kinds.length && q < p + 64; q += 1) {
        if (sampleIsPunct(scan, q, "{")) {
          scan.decls[name] = q;
          break;
        }
        if (sampleIsPunct(scan, q, ";") || sampleIsPunct(scan, q, "}")) break;
      }
    }
    return scan;
  }

  function sampleIsPunct(scan: SampleScan, p: number, v: string): boolean {
    return scan.kinds[p] === 3 && scan.vals[p] === v;
  }

  function sampleIsWord(scan: SampleScan, p: number, v: string): boolean {
    return scan.kinds[p] === 0 && scan.vals[p] === v;
  }

  /** Index after a bracket group (or after one token). */
  function sampleSkipOne(scan: SampleScan, p: number): number {
    const close = scan.match[p];
    return close > p ? close + 1 : p + 1;
  }

  /** Skips `<...>` with a short fixed window; returns `p` when there is no balanced group. */
  function sampleSkipAnglesQuick(scan: SampleScan, p: number): number {
    if (!sampleIsPunct(scan, p, "<")) return p;
    let depth = 0;
    let q = p;
    for (let guard = 0; guard < 256 && q < scan.kinds.length; guard += 1) {
      if (sampleIsPunct(scan, q, "<")) depth += 1;
      else if (sampleIsPunct(scan, q, ">")) {
        depth -= 1;
        if (depth === 0) return q + 1;
      } else if (sampleIsPunct(scan, q, ";")) return p;
      q = scan.kinds[q] === 3 && scan.match[q] > q ? scan.match[q] + 1 : q + 1;
    }
    return p;
  }

  function sampleResync(scan: SampleScan, run: SampleRun, p: number, close: number): number {
    let q = p;
    while (q < close) {
      sampleTick(run);
      if (sampleIsPunct(scan, q, ";") || sampleIsPunct(scan, q, ",")) return q + 1;
      q = sampleSkipOne(scan, q);
    }
    return close;
  }

  /** `<A, B>` → the parsed arguments, or null when the list is not well formed. */
  function sampleTypeArgs(scan: SampleScan, run: SampleRun, p: number, depth: number): { args: SampleNode[]; next: number } | null {
    if (!sampleIsPunct(scan, p, "<")) return null;
    const args: SampleNode[] = [];
    let a = p + 1;
    for (;;) {
      sampleTick(run);
      const r = sampleReadType(scan, run, a, depth + 1);
      if (r.next === a) return null;
      args.push(r.node);
      a = r.next;
      if (sampleIsPunct(scan, a, ",")) {
        a += 1;
        continue;
      }
      return sampleIsPunct(scan, a, ">") ? { args, next: a + 1 } : null;
    }
  }

  function sampleNamedType(name: string, args: SampleNode[], scan: SampleScan): SampleNode {
    const bare = name.indexOf("React.") === 0 ? name.slice(6) : name;
    const first = args.length ? args[0] : null;
    switch (bare) {
      case "string":
      case "String":
        return { k: "str" };
      case "number":
      case "bigint":
        return { k: "num" };
      case "boolean":
        return { k: "bool" };
      case "null":
      case "undefined":
      case "void":
      case "never":
        return { k: "nil" };
      case "ReactNode":
      case "ReactChild":
      case "ReactText":
      case "ReactFragment":
        return { k: "node" };
      case "JSX.Element":
      case "ReactElement":
      case "ReactPortal":
        return { k: "el" };
      case "Function":
        return SAMPLE_FN;
      case "Array":
      case "ReadonlyArray":
        return first ? { k: "arr", of: first } : SAMPLE_UNKNOWN;
      case "Readonly":
      case "Required":
      case "NonNullable":
      case "PropsWithChildren":
        return first || SAMPLE_UNKNOWN;
      case "Partial":
      case "Record":
        return { k: "obj", members: [] };
      case "FC":
      case "FunctionComponent":
      case "VFC":
      case "VoidFunctionComponent":
      case "NamedExoticComponent":
      case "MemoExoticComponent":
      case "ForwardRefExoticComponent":
        return { k: "comp", of: first };
    }
    if (name.indexOf(".") >= 0) return SAMPLE_UNKNOWN;
    return { k: "ref", name, scan };
  }

  function sampleReadPrimary(scan: SampleScan, run: SampleRun, p: number, depth: number): SampleRead {
    sampleTick(run);
    const kind = scan.kinds[p];
    const v = scan.vals[p];
    if (kind === undefined) return { node: SAMPLE_UNKNOWN, next: p };
    if (kind === 1) return { node: { k: "lit", v }, next: p + 1 };
    if (kind === 2) return { node: { k: "lit", v: Number(v) }, next: p + 1 };
    if (kind === 3) {
      if (v === "-" && scan.kinds[p + 1] === 2) return { node: { k: "lit", v: -Number(scan.vals[p + 1]) }, next: p + 2 };
      if (v === "{") return sampleReadObject(scan, run, p, depth + 1);
      if (v === "(") {
        const close = scan.match[p];
        if (close < 0) return { node: SAMPLE_UNKNOWN, next: p + 1 };
        if (sampleIsPunct(scan, close + 1, "=>")) {
          const ret = sampleReadType(scan, run, close + 2, depth + 1);
          return { node: SAMPLE_FN, next: ret.next };
        }
        const inner = sampleReadType(scan, run, p + 1, depth + 1);
        return { node: inner.node, next: close + 1 };
      }
      if (v === "<") {
        const after = sampleSkipAnglesQuick(scan, p);
        if (after > p && sampleIsPunct(scan, after, "(")) return sampleReadPrimary(scan, run, after, depth + 1);
        return { node: SAMPLE_UNKNOWN, next: p + 1 };
      }
      if (v === "[") return { node: SAMPLE_UNKNOWN, next: sampleSkipOne(scan, p) };
      return { node: SAMPLE_UNKNOWN, next: p };
    }
    if (v === "true" || v === "false") return { node: { k: "lit", v: v === "true" }, next: p + 1 };
    if (v === "typeof") {
      let q = p + 1;
      while (scan.kinds[q] === 0) {
        q += 1;
        if (!sampleIsPunct(scan, q, ".")) break;
        q += 1;
      }
      return { node: SAMPLE_UNKNOWN, next: sampleSkipAnglesQuick(scan, q) };
    }
    if (v === "new" || v === "abstract") {
      let q = p + 1;
      if (sampleIsWord(scan, q, "new")) q += 1;
      const r = sampleReadPrimary(scan, run, sampleSkipAnglesQuick(scan, q), depth + 1);
      return { node: SAMPLE_UNKNOWN, next: r.next };
    }
    let name = v;
    let q = p + 1;
    while (sampleIsPunct(scan, q, ".") && scan.kinds[q + 1] === 0) {
      name += "." + scan.vals[q + 1];
      q += 2;
    }
    let args: SampleNode[] = [];
    if (sampleIsPunct(scan, q, "<")) {
      const list = sampleTypeArgs(scan, run, q, depth);
      if (!list) return { node: SAMPLE_UNKNOWN, next: Math.max(sampleSkipAnglesQuick(scan, q), q + 1) };
      args = list.args;
      q = list.next;
    }
    return { node: sampleNamedType(name, args, scan), next: q };
  }

  function sampleReadPostfix(scan: SampleScan, run: SampleRun, p: number, depth: number): SampleRead {
    while (sampleIsWord(scan, p, "readonly") || sampleIsWord(scan, p, "unique")) p += 1;
    if (sampleIsWord(scan, p, "keyof")) {
      const r = sampleReadPostfix(scan, run, p + 1, depth + 1);
      return { node: SAMPLE_UNKNOWN, next: r.next };
    }
    const r = sampleReadPrimary(scan, run, p, depth);
    let node = r.node;
    let q = r.next;
    while (q > p && sampleIsPunct(scan, q, "[")) {
      sampleTick(run);
      if (sampleIsPunct(scan, q + 1, "]")) {
        node = { k: "arr", of: node };
        q += 2;
        continue;
      }
      node = SAMPLE_UNKNOWN;
      q = sampleSkipOne(scan, q);
    }
    return { node, next: q };
  }

  function sampleReadSeries(scan: SampleScan, run: SampleRun, p: number, depth: number, op: string): SampleRead {
    const parts: SampleNode[] = [];
    let r = op === "|" ? sampleReadSeries(scan, run, p, depth, "&") : sampleReadPostfix(scan, run, p, depth);
    parts.push(r.node);
    let q = r.next;
    while (q > p && sampleIsPunct(scan, q, op)) {
      sampleTick(run);
      r = op === "|" ? sampleReadSeries(scan, run, q + 1, depth, "&") : sampleReadPostfix(scan, run, q + 1, depth);
      parts.push(r.node);
      q = r.next;
    }
    if (parts.length === 1) return { node: parts[0], next: q };
    return { node: { k: op === "|" ? "union" : "inter", parts }, next: q };
  }

  /** Reads one type expression starting at token `p`. */
  function sampleReadType(scan: SampleScan, run: SampleRun, p: number, depth: number): SampleRead {
    sampleTick(run);
    if (depth > SAMPLE_MAX_PARSE_DEPTH) return { node: SAMPLE_UNKNOWN, next: sampleSkipOne(scan, p) };
    if (sampleIsPunct(scan, p, "|") || sampleIsPunct(scan, p, "&")) p += 1;
    return sampleReadSeries(scan, run, p, depth, "|");
  }

  function sampleReadObject(scan: SampleScan, run: SampleRun, open: number, depth: number): SampleRead {
    const close = scan.match[open];
    if (close < 0) return { node: SAMPLE_UNKNOWN, next: open + 1 };
    if (depth > SAMPLE_MAX_PARSE_DEPTH) return { node: SAMPLE_UNKNOWN, next: close + 1 };
    const members: SampleMember[] = [];
    let p = open + 1;
    while (p < close) {
      sampleTick(run);
      if (sampleIsPunct(scan, p, ";") || sampleIsPunct(scan, p, ",")) {
        p += 1;
        continue;
      }
      if (sampleIsWord(scan, p, "readonly") && (scan.kinds[p + 1] === 0 || scan.kinds[p + 1] === 1)) p += 1;
      const kind = scan.kinds[p];
      if (kind === 0 || kind === 1 || kind === 2) {
        const name = scan.vals[p];
        let q = p + 1;
        const optional = sampleIsPunct(scan, q, "?");
        if (optional) q += 1;
        if (sampleIsPunct(scan, q, ":")) {
          const r = sampleReadType(scan, run, q + 1, depth + 1);
          if (r.next > close) break;
          members.push({ name, optional, type: r.node });
          p = r.next > q + 1 ? r.next : sampleResync(scan, run, q + 1, close);
          continue;
        }
        if (sampleIsPunct(scan, q, "(") || sampleIsPunct(scan, q, "<")) {
          members.push({ name, optional, type: SAMPLE_FN });
          let m = sampleSkipAnglesQuick(scan, q);
          if (sampleIsPunct(scan, m, "(") && scan.match[m] > m && scan.match[m] < close) {
            m = scan.match[m] + 1;
            if (sampleIsPunct(scan, m, ":")) m = sampleReadType(scan, run, m + 1, depth + 1).next;
          }
          p = m > q && m <= close ? m : sampleResync(scan, run, q, close);
          continue;
        }
      }
      p = sampleResync(scan, run, p, close);
    }
    return { node: { k: "obj", members }, next: close + 1 };
  }

  /** Names with a default value in the destructuring pattern `{ a, b = 1, c: d = 2 }` that opens at token `open`. */
  function sampleDefaulted(scan: SampleScan, run: SampleRun, open: number): string[] {
    const names: string[] = [];
    const close = scan.match[open];
    let p = open + 1;
    while (p < close) {
      sampleTick(run);
      const name = scan.kinds[p] === 0 ? scan.vals[p] : null;
      let hasDefault = false;
      while (p < close && !sampleIsPunct(scan, p, ",")) {
        sampleTick(run);
        if (sampleIsPunct(scan, p, "=")) hasDefault = true;
        p = sampleSkipOne(scan, p);
      }
      if (name && hasDefault) names.push(name);
      p += 1;
    }
    return names;
  }

  /** Props type of `(first, ...)` at the `(` token, when the first parameter is annotated. */
  function sampleParamsAt(scan: SampleScan, run: SampleRun, open: number): SampleNode | null {
    let q = open + 1;
    if (sampleIsPunct(scan, q, "{") || sampleIsPunct(scan, q, "[")) {
      if (scan.match[q] < q) return null;
      run.defaulted = sampleIsPunct(scan, q, "{") ? sampleDefaulted(scan, run, q) : [];
      q = scan.match[q] + 1;
    } else if (scan.kinds[q] === 0) q += 1;
    else return null;
    if (sampleIsPunct(scan, q, "?")) q += 1;
    if (!sampleIsPunct(scan, q, ":")) return null;
    return sampleReadType(scan, run, q + 1, 0).node;
  }

  /** `[async] function [*] [Name] [<T>] (` at token `p`. */
  function sampleFunctionAt(scan: SampleScan, run: SampleRun, p: number): SampleNode | null {
    if (sampleIsWord(scan, p, "async")) p += 1;
    if (!sampleIsWord(scan, p, "function")) return null;
    p += 1;
    if (sampleIsPunct(scan, p, "*")) p += 1;
    if (scan.kinds[p] === 0) p += 1;
    p = sampleSkipAnglesQuick(scan, p);
    return sampleIsPunct(scan, p, "(") ? sampleParamsAt(scan, run, p) : null;
  }

  /** Props type of a component initializer: arrow, function, `forwardRef<El, P>(...)`, `memo(...)`. */
  function sampleInitializerAt(scan: SampleScan, run: SampleRun, p: number, annotation: SampleNode | null): SampleNode | null {
    let fallback: SampleNode | null = annotation && annotation.k === "comp" ? annotation.of || null : null;
    for (let hops = 0; hops < 4; hops += 1) {
      if (sampleIsWord(scan, p, "async") && !sampleIsPunct(scan, p + 1, "=>")) p += 1;
      if (sampleIsWord(scan, p, "function")) return sampleFunctionAt(scan, run, p) || fallback;
      if (sampleIsPunct(scan, p, "(") || sampleIsPunct(scan, p, "<")) {
        const q = sampleSkipAnglesQuick(scan, p);
        return (sampleIsPunct(scan, q, "(") ? sampleParamsAt(scan, run, q) : null) || fallback;
      }
      if (scan.kinds[p] !== 0) return fallback;
      let callee = scan.vals[p];
      let q = p + 1;
      while (sampleIsPunct(scan, q, ".") && scan.kinds[q + 1] === 0) {
        callee = scan.vals[q + 1];
        q += 2;
      }
      if (callee !== "forwardRef" && callee !== "memo") return fallback;
      const list = sampleTypeArgs(scan, run, q, 0);
      if (list) {
        const generic = callee === "forwardRef" ? list.args[1] : list.args[0];
        if (generic) fallback = generic;
        q = list.next;
      }
      if (!sampleIsPunct(scan, q, "(")) return fallback;
      p = q + 1;
    }
    return fallback;
  }

  /** Finds the props type node of `exportName` (`default` included) in the entry source. */
  function sampleSignature(scan: SampleScan, run: SampleRun, exportName: string): SampleNode | null {
    const kinds = scan.kinds;
    const vals = scan.vals;
    let target = exportName;
    if (exportName === "default") {
      for (let t = 0; t + 2 < kinds.length; t += 1) {
        if (!sampleIsWord(scan, t, "export") || !sampleIsWord(scan, t + 1, "default")) continue;
        const p = t + 2;
        if (sampleIsWord(scan, p, "function") || sampleIsWord(scan, p, "async")) return sampleFunctionAt(scan, run, p);
        if (sampleIsWord(scan, p, "class")) return null;
        if (kinds[p] === 0 && !sampleIsPunct(scan, p + 1, "(") && !sampleIsPunct(scan, p + 1, ".") && !sampleIsPunct(scan, p + 1, "<")) {
          target = vals[p];
          break;
        }
        return sampleInitializerAt(scan, run, p, null);
      }
      if (target === "default") return null;
    }
    for (let t = 0; t + 1 < kinds.length; t += 1) {
      if (kinds[t] !== 0 || kinds[t + 1] !== 0 || vals[t + 1] !== target) continue;
      if (vals[t] === "function") return sampleFunctionAt(scan, run, t);
      if (vals[t] === "const" || vals[t] === "let" || vals[t] === "var") {
        let p = t + 2;
        let annotation: SampleNode | null = null;
        if (sampleIsPunct(scan, p, ":")) {
          const r = sampleReadType(scan, run, p + 1, 0);
          annotation = r.node;
          p = r.next;
        }
        if (!sampleIsPunct(scan, p, "=")) return null;
        return sampleInitializerAt(scan, run, p + 1, annotation);
      }
    }
    return null;
  }

  /** Declared type for a name: the referencing file first, then the entry, then related files. */
  function sampleResolve(node: SampleNode, run: SampleRun): SampleNode | null {
    const name = node.name || "";
    const tried: SampleScan[] = [];
    const lookup = (scan: SampleScan | null | undefined): SampleNode | null => {
      if (!scan || tried.indexOf(scan) >= 0) return null;
      tried.push(scan);
      if (!(name in scan.decls)) return null;
      if (!(name in scan.cache)) {
        scan.cache[name] = SAMPLE_UNKNOWN;
        scan.cache[name] = sampleReadType(scan, run, scan.decls[name], 0).node;
      }
      return scan.cache[name];
    };
    const own = lookup(node.scan) || lookup(run.entry);
    if (own) return own;
    for (let i = 0; i < run.related.length; i += 1) {
      if (run.relatedScans[i] === undefined) run.relatedScans[i] = sampleScan(run.related[i]);
      const found = lookup(run.relatedScans[i]);
      if (found) return found;
    }
    return null;
  }

  function sampleCategory(name: string): string {
    const lower = name.toLowerCase();
    const has = (part: string) => lower.indexOf(part) >= 0;
    const ends = (part: string) => lower.length >= part.length && lower.slice(lower.length - part.length) === part;
    if (lower === "id" || lower === "key" || lower === "slug" || (name.length > 2 && name.slice(-2) === "Id")) return "id";
    if (ends("alt")) return "name";
    if (has("image") || has("img") || has("avatar") || has("logo") || has("photo") || has("thumbnail") || has("poster") || ends("src")) {
      return "image";
    }
    if (ends("href") || ends("url") || lower === "link" || lower === "to") return "href";
    if (has("question")) return "question";
    if (has("answer")) return "answer";
    if (has("subtitle") || has("eyebrow") || has("badge") || has("tagline") || has("kicker") || lower === "tag") return "short";
    if (has("title") || has("heading") || has("headline")) return "title";
    if (
      has("description") ||
      has("text") ||
      has("body") ||
      has("content") ||
      has("summary") ||
      has("excerpt") ||
      has("quote") ||
      has("bio") ||
      has("message") ||
      has("detail") ||
      has("caption")
    ) {
      return "text";
    }
    if (has("price") || has("cost") || has("amount")) return "price";
    if (has("email")) return "email";
    if (has("phone") || lower === "tel") return "phone";
    if (has("date")) return "date";
    if (lower === "value" || ends("value") || lower === "stat") return "value";
    return "name";
  }

  function sampleText(name: string, index: number): string {
    return SAMPLE_POOLS[sampleCategory(name)][index % SAMPLE_ITEMS];
  }

  function sampleNumber(name: string, index: number): number {
    const lower = name.toLowerCase();
    if (lower.indexOf("rating") >= 0 || lower.indexOf("stars") >= 0) return 5;
    if (lower.indexOf("year") >= 0) return 2026;
    if (lower.indexOf("price") >= 0 || lower.indexOf("cost") >= 0 || lower.indexOf("amount") >= 0) return [495, 895, 1495][index % SAMPLE_ITEMS];
    if (lower.indexOf("percent") >= 0 || lower.indexOf("progress") >= 0) return 60;
    if (lower.indexOf("count") >= 0 || lower.indexOf("quantity") >= 0 || lower.indexOf("total") >= 0) return 3;
    return index + 1;
  }

  function sampleIsText(node: SampleNode): boolean {
    if (node.k === "str" || node.k === "node") return true;
    if (node.k !== "union" || !node.parts) return false;
    let text = false;
    for (const part of node.parts) {
      if (part.k === "str" || part.k === "node") text = true;
      else if (part.k !== "nil") return false;
    }
    return text;
  }

  function sampleIsPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function sampleValue(node: SampleNode, name: string, index: number, depth: number, run: SampleRun): unknown {
    sampleTick(run);
    run.values += 1;
    if (run.values > SAMPLE_MAX_VALUES || depth > SAMPLE_MAX_VALUE_DEPTH) {
      return node.k === "arr" ? [] : node.k === "obj" ? {} : undefined;
    }
    switch (node.k) {
      case "str":
        return sampleText(name, index);
      case "num":
        return sampleNumber(name, index);
      case "bool":
        return false;
      case "lit":
        return node.v;
      case "node": {
        const category = sampleCategory(name);
        return SAMPLE_NODE_TEXT.indexOf(category) >= 0 ? SAMPLE_POOLS[category][index % SAMPLE_ITEMS] : "Exempel";
      }
      case "el":
        return "Exempel";
      case "fn":
        return sampleNoop;
      case "arr": {
        const items: unknown[] = [];
        for (let i = 0; i < SAMPLE_ITEMS && node.of; i += 1) {
          const item = sampleValue(node.of, name, i, depth + 1, run);
          if (item === undefined) break;
          items.push(item);
        }
        return items;
      }
      case "obj": {
        const out: Record<string, unknown> = {};
        for (const member of node.members || []) {
          if (member.name === "__proto__") continue;
          if (member.optional && !(SAMPLE_OPTIONAL_TEXT.indexOf(member.name) >= 0 && sampleIsText(member.type))) continue;
          const value = sampleValue(member.type, member.name, index, depth + 1, run);
          if (value !== undefined) out[member.name] = value;
        }
        return out;
      }
      case "union": {
        for (const part of node.parts || []) {
          if (part.k === "nil") continue;
          const value = sampleValue(part, name, index, depth + 1, run);
          if (value !== undefined) return value;
        }
        return undefined;
      }
      case "inter": {
        let merged: Record<string, unknown> | null = null;
        let other: unknown = undefined;
        for (const part of node.parts || []) {
          const value = sampleValue(part, name, index, depth + 1, run);
          if (sampleIsPlainObject(value)) merged = Object.assign(merged || {}, value);
          else if (value !== undefined && other === undefined) other = value;
        }
        return merged || other;
      }
      case "ref": {
        const target = sampleResolve(node, run);
        return target ? sampleValue(target, name, index, depth + 1, run) : undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * Sample props for the component exported as `exportName` (`default` for a
   * default export), read from its props type in `source`. Required members
   * get Swedish sample values, arrays three items, callbacks a no-op; members
   * of unknown (e.g. imported) types are left out, arrays of them stay empty,
   * and a prop the component gives a default itself is left to the component.
   * `related` are other files of the item searched for referenced type names.
   * Returns null when nothing useful is found. Never throws.
   */
  function sampleProps(source: string, exportName: string, related?: string[] | null): Record<string, unknown> | null {
    try {
      if (typeof source !== "string" || !source || source.length > SAMPLE_MAX_SOURCE) return null;
      const others = (Array.isArray(related) ? related : [])
        .filter((text) => typeof text === "string" && text !== source && text.length <= SAMPLE_MAX_SOURCE)
        .slice(0, SAMPLE_MAX_RELATED);
      const entry = sampleScan(source);
      const run: SampleRun = { steps: 0, values: 0, entry, related: others, relatedScans: [], defaulted: [] };
      const propsType = sampleSignature(entry, run, String(exportName || "default"));
      if (!propsType) return null;
      const value = sampleValue(propsType, "", 0, 0, run);
      if (!sampleIsPlainObject(value)) return null;
      for (const name of run.defaulted) delete value[name];
      return Object.keys(value).length ? value : null;
    } catch {
      return null;
    }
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
    sampleProps,
  };
}

export type PreviewCore = ReturnType<typeof createPreviewCore>;

export const previewCore: PreviewCore = createPreviewCore();
