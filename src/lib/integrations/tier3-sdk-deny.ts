/**
 * Design-stage SDK deny-list.
 *
 * ONE boundary, two sources merged here:
 *
 *  - **Derived from the dossiers:** every runtime package a HARD dossier in an
 *    integration-step capability declares in `dependencies` (the capability is
 *    muted in Design: a dossier under it requires the integration build —
 *    `dossierRequiresF3()` — or it is policy-muted, `F2_MUTE_POLICY_ONLY_CAPABILITIES`).
 *    Type-only and tooling packages are not SDKs and stay allowed
 *    (`DERIVED_NOT_DENIED`). A new hard dossier is denied in Design the moment
 *    its manifest lands — no second list to update.
 *  - **Rest list** `config/integrations/tier3-sdk-deny.json`: SDKs of providers
 *    WITHOUT a dossier (Sentry, Sanity, Algolia, Auth0, …) plus client SDKs a
 *    dossier does not declare (`@stripe/stripe-js`). Model-built integrations
 *    for these providers stay supported; keep it to what no manifest owns.
 *
 * Exposes:
 *  - `loadTier3DenyList()`       → categorised structure (rest list + derived)
 *  - `listTier3SdkModules()`     → flat module specifier list (autofix)
 *  - `renderTier3F2DenyBlockLines()` → markdown bullet lines for the dynamic
 *    "F2 / Design Stage Contract (HARD)" block in `system-prompt/`.
 *
 * The loader uses `require()`-free `node:fs` reads with `turbopackIgnore` to
 * keep Turbopack's static analyser out of the file-system path, mirroring
 * `static-core-loader.ts`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { F2_MUTE_POLICY_ONLY_CAPABILITIES } from "@/lib/gen/dossiers/f2-mute";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { dossierRequiresF3, type DossierEntry } from "@/lib/gen/dossiers/types";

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

/** Rest list only (`tier3-sdk-deny.json`): SDKs no dossier manifest owns. */
export function loadTier3RestDenyList(): Tier3DenyList {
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

/**
 * Dossier dependencies that are not SDK imports and therefore never denied:
 * type packages (`@types/*`, by prefix), the `server-only` marker and
 * build-time tooling. Each entry needs a reason; keep it short.
 */
export const DERIVED_NOT_DENIED: Readonly<Record<string, string>> = {
  "server-only": "Import marker without provider access; harmless in Design.",
  "drizzle-kit": "CLI/config tooling; never imported by site code at runtime.",
};

export const DERIVED_DENY_CATEGORY_LABEL = "Integration-step building blocks";

function isDeniableDossierDependency(pkg: string): boolean {
  return !pkg.startsWith("@types/") && !Object.prototype.hasOwnProperty.call(DERIVED_NOT_DENIED, pkg);
}

/**
 * Runtime packages of the hard dossiers whose capability waits for the
 * Integrations step in Design. Pure over the dossier list (exported for tests).
 */
export function deriveIntegrationStepSdkModules(dossiers: readonly DossierEntry[]): string[] {
  const integrationStepCapabilities = new Set<string>(F2_MUTE_POLICY_ONLY_CAPABILITIES);
  for (const dossier of dossiers) {
    if (dossierRequiresF3(dossier)) integrationStepCapabilities.add(dossier.capability);
  }
  const modules = new Set<string>();
  for (const dossier of dossiers) {
    if (dossier.class !== "hard" || !integrationStepCapabilities.has(dossier.capability)) continue;
    for (const pkg of dossier.dependencies ?? []) {
      if (isDeniableDossierDependency(pkg)) modules.add(pkg);
    }
  }
  return [...modules].sort();
}

let _mergedCache: { rest: Tier3DenyList; dossiers: readonly DossierEntry[]; data: Tier3DenyList } | null =
  null;

/** Rest list + the dossier-derived category (see module doc). */
export function loadTier3DenyList(): Tier3DenyList {
  const rest = loadTier3RestDenyList();
  const dossiers = getAllDossiers();
  if (_mergedCache && _mergedCache.rest === rest && _mergedCache.dossiers === dossiers) {
    return _mergedCache.data;
  }
  const derived = deriveIntegrationStepSdkModules(dossiers).filter(
    (mod) => !rest.moduleSet.has(mod),
  );
  const categories: Tier3DenyCategory[] =
    derived.length > 0
      ? [{ label: DERIVED_DENY_CATEGORY_LABEL, modules: derived }, ...rest.categories]
      : [...rest.categories];
  const modules = categories.flatMap((category) => category.modules);
  const data: Tier3DenyList = {
    categories,
    modules,
    moduleSet: new Set(modules),
    scopedModules: modules.filter((mod) => mod.startsWith("@")),
  };
  _mergedCache = { rest, dossiers, data };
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
