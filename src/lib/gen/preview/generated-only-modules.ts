/**
 * Which "Cannot find module" diagnostics the pre-VM typecheck is allowed to
 * trust.
 *
 * The warm cache reuses THIS repo's `node_modules` (a symlink, see
 * `scripts/provision-warm-cache.ts`), but a generated site gets its SDKs from
 * the dossier manifests' `dependencies` — packages the platform does not
 * install. So `tsc` in the cache reports `TS2307` for perfectly valid generated
 * code (`import * as Ably from "ably"`, `@supabase/ssr`, `mongodb`, …) and the
 * repair loop is handed a diagnostic that describes the CACHE, not the code:
 * the LLM fixer can "fix" a correct import away, and the round costs time and
 * money for nothing.
 *
 * The install status of those packages is simply not decidable here — the VM
 * installs them later from the generated `package.json`. So they are dropped
 * before the repair loop instead of being guessed at, and the VM build
 * (`ReleaseGate`) stays authoritative for whether a dependency really resolves.
 *
 * Why dropping is safe: a dropped package is one the export/dependency layer
 * can pin (`resolveExportableVersion` — the curated allowlist incl. individual
 * Radix primitives, then a dossier manifest's own pin). `dep-completer.ts`
 * writes that pin into the generated `package.json` whenever the code imports
 * the package, so a dropped `TS2307` can never mean "nobody will install
 * this". Exempting only dossier-declared SDKs left ~45 allowlisted packages
 * (e.g. `@tanstack/react-query`, which the prompt advertises) as false errors
 * that the repair loop could "fix" away.
 *
 * A package nothing can pin (a typo, an invented name) stays a real error, and
 * its message says why, so the repair round fixes the import instead of
 * guessing.
 *
 * Chosen over the alternatives on the 2026-07-25 bug-swarm row: installing the
 * SDKs into the cache means a heavy cache plus version drift against the
 * manifests, and per-package stubs cannot work at all — a stub narrower than
 * the real SDK just trades `TS2307` for `TS2305`, which is the same false
 * diagnostic in a different code (verified: the `@clerk/nextjs` stub from #603
 * made valid `useUser()` code fail with
 * `Module '"@clerk/nextjs"' has no exported member 'useUser'`).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  isBuiltinPackage,
  normalizePackageName,
  resolveExportableVersion,
} from "@/lib/gen/autofix/dep-completer";

/** tsc's unresolved-module diagnostic under `moduleResolution: bundler`. */
const UNRESOLVED_MODULE_CODE = "TS2307";

/** Both TS2307 message forms start with `Cannot find module '<specifier>'`. */
const UNRESOLVED_MODULE_SPECIFIER_RE = /Cannot find module '([^']+)'/;

export interface UndecidableModuleDiagnostic {
  code: string;
  message: string;
}

export interface PartitionedModuleDiagnostics<T> {
  /** Diagnostics the pre-VM pass may act on. */
  kept: T[];
  /** Package names whose unresolved-module diagnostics were dropped. */
  suppressedModules: string[];
}

/**
 * True when the generated project will receive `pkg` from its own
 * `package.json`: the export path can pin a version for it and the preview
 * runtime does not already ship it.
 */
export function isGeneratedProjectPackage(pkg: string): boolean {
  return !isBuiltinPackage(pkg) && resolveExportableVersion(pkg) !== undefined;
}

/**
 * Split diagnostics into the ones the warm cache can decide and the ones it
 * cannot. A `TS2307` is dropped only when the specifier's package is one the
 * export layer pins AND absent from the cache's `node_modules` — a bad SUBPATH
 * of an installed package (`"stripe/nope"`) is a real error and stays. An
 * unresolvable package that nothing can pin is kept with an explanation.
 */
export function partitionUndecidableModuleDiagnostics<T extends UndecidableModuleDiagnostic>(
  diagnostics: readonly T[],
  cacheDir: string,
): PartitionedModuleDiagnostics<T> {
  const kept: T[] = [];
  const suppressed = new Set<string>();

  for (const diagnostic of diagnostics) {
    if (diagnostic.code !== UNRESOLVED_MODULE_CODE) {
      kept.push(diagnostic);
      continue;
    }
    const specifier = diagnostic.message.match(UNRESOLVED_MODULE_SPECIFIER_RE)?.[1];
    if (!specifier || /^(?:\.|\/|@\/|~\/)/.test(specifier)) {
      kept.push(diagnostic);
      continue;
    }
    const pkg = normalizePackageName(specifier);
    if (isPackageInstalled(cacheDir, pkg)) {
      kept.push(diagnostic);
      continue;
    }
    if (isGeneratedProjectPackage(pkg)) {
      suppressed.add(pkg);
      continue;
    }
    kept.push({
      ...diagnostic,
      message: `${diagnostic.message} Package "${pkg}" is not installed and Sajtmaskin cannot pin a version for it: check the spelling or import an available package instead.`,
    });
  }

  return { kept, suppressedModules: [...suppressed].sort() };
}

function isPackageInstalled(cacheDir: string, pkg: string): boolean {
  try {
    return existsSync(join(cacheDir, "node_modules", ...pkg.split("/")));
  } catch {
    return false;
  }
}
