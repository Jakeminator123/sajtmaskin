/**
 * Tier-3 SDK deny-list loader.
 *
 * Reads `config/integrations/tier3-sdk-deny.json` (single source of truth) and
 * exposes:
 *
 *  - `loadTier3DenyList()`       → categorised structure (mtime-cached)
 *  - `listTier3SdkModules()`     → flat module specifier list
 *                                  (consumed by `tier3-sdk-guard-fixer`)
 *  - `renderTier3F2DenyBlockLines()` → markdown bullet lines, one per
 *                                  category, used inside the dynamic
 *                                  "F2 / Design Stage Contract (HARD)" block
 *                                  in `system-prompt.ts`.
 *
 * Adding a new tier-3 SDK happens in one place (the JSON). Both the
 * autofix matcher and the LLM-facing prompt block update automatically.
 *
 * The loader uses `require()` for `node:fs` to keep Turbopack's static
 * analyser out of the file-system path, mirroring `static-core-loader.ts`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const PROJECT_ROOT = join(/* turbopackIgnore: true */ process.cwd());

function getDenyListPath(): string {
  return join(
    /* turbopackIgnore: true */ PROJECT_ROOT,
    "config",
    "integrations",
    "tier3-sdk-deny.json",
  );
}

export interface Tier3DenyCategory {
  label: string;
  modules: readonly string[];
}

export interface Tier3DenyList {
  categories: readonly Tier3DenyCategory[];
  /** Flat module list aggregated from all categories, preserving order. */
  modules: readonly string[];
  /** O(1) membership check for the flat module list. Built once per file load. */
  moduleSet: ReadonlySet<string>;
  /** Subset of `modules` that start with `@` (scoped packages). */
  scopedModules: readonly string[];
}

interface RawDenyJson {
  categories?: unknown;
}

interface RawCategory {
  label?: unknown;
  modules?: unknown;
}

type Cache = { mtimeMs: number; data: Tier3DenyList } | null;
let _cache: Cache = null;

function parseDenyJson(raw: string, sourcePath: string): Tier3DenyList {
  let parsed: RawDenyJson;
  try {
    parsed = JSON.parse(raw) as RawDenyJson;
  } catch {
    throw new Error(`[sajtmaskin] Invalid JSON: ${sourcePath}`);
  }

  const rawCategories = parsed.categories;
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
    throw new Error(
      `[sajtmaskin] Tier-3 deny list at ${sourcePath} must contain a non-empty 'categories' array`,
    );
  }

  const categories: Tier3DenyCategory[] = [];
  const modules: string[] = [];
  const seen = new Set<string>();

  for (const entry of rawCategories as RawCategory[]) {
    const label = typeof entry.label === "string" ? entry.label.trim() : "";
    const rawModules = entry.modules;
    if (!label) {
      throw new Error(
        `[sajtmaskin] Tier-3 deny list category missing label in ${sourcePath}`,
      );
    }
    if (!Array.isArray(rawModules) || rawModules.length === 0) {
      throw new Error(
        `[sajtmaskin] Tier-3 deny list category '${label}' has no modules in ${sourcePath}`,
      );
    }
    const categoryModules: string[] = [];
    for (const mod of rawModules) {
      if (typeof mod !== "string" || !mod.trim()) {
        throw new Error(
          `[sajtmaskin] Tier-3 deny list category '${label}' contains a non-string/empty module in ${sourcePath}`,
        );
      }
      const normalized = mod.trim();
      if (seen.has(normalized)) {
        throw new Error(
          `[sajtmaskin] Tier-3 deny list contains duplicate module '${normalized}' in ${sourcePath}`,
        );
      }
      seen.add(normalized);
      categoryModules.push(normalized);
      modules.push(normalized);
    }
    categories.push({ label, modules: categoryModules });
  }

  const moduleSet = new Set(modules);
  const scopedModules = modules.filter((mod) => mod.startsWith("@"));
  return { categories, modules, moduleSet, scopedModules };
}

export function loadTier3DenyList(): Tier3DenyList {
  const path = getDenyListPath();
  if (!existsSync(/* turbopackIgnore: true */ path)) {
    throw new Error(
      `[sajtmaskin] Missing tier-3 deny list at ${path}. Expected JSON with a 'categories' array.`,
    );
  }
  const mtimeMs = statSync(/* turbopackIgnore: true */ path).mtimeMs;
  if (_cache && _cache.mtimeMs === mtimeMs) {
    return _cache.data;
  }
  const raw = readFileSync(/* turbopackIgnore: true */ path, "utf8");
  const data = parseDenyJson(raw, path);
  _cache = { mtimeMs, data };
  return data;
}

/** Flat list of every tier-3 SDK module specifier (consumed by autofix). */
export function listTier3SdkModules(): readonly string[] {
  return loadTier3DenyList().modules;
}

/**
 * Match a module specifier against the deny-list. Returns true for either an
 * exact module match (`"stripe"`) or a package subpath import
 * (`"next-auth/react"` matches `"next-auth"`).
 *
 * Checks slash-delimited ancestors in the pre-built Set, so both scoped and
 * unscoped packages match without treating similarly prefixed names as subpaths.
 */
export function isTier3SdkModule(specifier: string): boolean {
  return tier3SdkModuleFor(specifier) !== null;
}

/**
 * The deny-list entry a specifier resolves to (`"@clerk/nextjs/server"` →
 * `"@clerk/nextjs"`), or `null` when the specifier is not a tier-3 SDK.
 */
export function tier3SdkModuleFor(specifier: string): string | null {
  const { moduleSet } = loadTier3DenyList();
  if (moduleSet.has(specifier)) return specifier;
  for (let slash = specifier.lastIndexOf("/"); slash > 0; slash = specifier.lastIndexOf("/", slash - 1)) {
    const candidate = specifier.slice(0, slash);
    if (moduleSet.has(candidate)) return candidate;
  }
  return null;
}

// Code-token regex (module specifiers), not human text: ASCII is correct here.
const MODULE_SPECIFIER_RE =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;

/**
 * Deny-listed SDK modules that a saved version already imports — the
 * integrations a previous "Bygg integrationer" (or model-built integration
 * code) wired into the project. A Design follow-up keeps these: the guard does
 * not strip their imports and the Design prompt tells the model to preserve
 * them, so a heading change never forces a new integration build. Sorted,
 * deduplicated deny-list entries.
 */
export function collectBuiltTier3SdkModules(
  files: ReadonlyArray<{ path: string; content: string }>,
): string[] {
  const built = new Set<string>();
  for (const file of files) {
    if (!CODE_FILE_RE.test(file.path) || typeof file.content !== "string") continue;
    for (const match of file.content.matchAll(MODULE_SPECIFIER_RE)) {
      const denied = tier3SdkModuleFor(match[1]!);
      if (denied) built.add(denied);
    }
  }
  return [...built].sort();
}

/**
 * Render the per-category bullet lines for the dynamic F2 deny-list block
 * in `system-prompt.ts`. Each line is one category, e.g.:
 *
 *   "  - Payments: `stripe`, `@stripe/stripe-js`, `@stripe/react-stripe-js`"
 *
 * The caller controls the surrounding narrative ("FORBIDDEN in F2 …"); this
 * function only emits the data rows so the prompt and the autofix can never
 * drift apart.
 */
export function renderTier3F2DenyBlockLines(): string[] {
  const { categories } = loadTier3DenyList();
  return categories.map((category) => {
    const formatted = category.modules.map((mod) => `\`${mod}\``).join(", ");
    return `  - ${category.label}: ${formatted}`;
  });
}
