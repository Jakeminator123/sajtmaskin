/**
 * Validerar `package.json`-dependencies mot npm-registret.
 *
 * Roll i autofix-pipelinen: körs SIST efter `dep-completer` mergat in
 * upptäckta paket. Den här passen säkerställer att varken LLM:en eller vår
 * egen `KNOWN_PACKAGES`-tabell kan smita igenom med en versionsspec som
 * `npm install` inte kan lösa.
 *
 * - En spec är giltig när ett semver-intervall matchar en publicerad version,
 *   eller när en dist-tag finns på paketet (se `isVersionSpecValid`).
 * - En ogiltig spec ersätts i den här ordningen: plattformens granskade
 *   intervall (`resolveExportableVersion`: `KNOWN_PACKAGES` eller dossierns
 *   pin) om det har en publicerad version, annars senaste publicerade version
 *   inom modellens major, och sist `^latest`. Ersättningen kan alltså vara en
 *   lägre major än modellen skrev; dossierkoden är byggd mot plattformens
 *   intervall.
 * - git-, URL-, file- och workspace-specar är aldrig giltiga i genererade
 *   sajter. De ersätts som ovan eller rapporteras.
 * - Ett paket som registret svarar 404 på behålls och rapporteras som issue,
 *   så att reparationen ser felet i stället för ett senare "Module not found".
 * - Är registret otillgängligt (timeout / nätfel) lämnas en registerspec orörd.
 * - Hanterar både `dependencies` och `devDependencies` separat.
 * - Baslinjens exakta pins (`project-scaffold.ts`) frågas aldrig mot registret.
 */

import { maxSatisfying, minVersion, validRange } from "semver";
import { getBaselinePackagePins } from "@/lib/gen/export/project-scaffold";
import { resolveExportableVersion } from "./dep-completer";
import {
  isRegistryVersionSpec,
  isVersionSpecValid,
  lookupRegistryPackage,
  type RegistryPackageMeta,
} from "./npm-registry";

type DepField = "dependencies" | "devDependencies";

export interface DepCorrection {
  pkg: string;
  from: string;
  to: string;
  reason: string;
  field: DepField;
}

/** A declared dependency the validator kept but `npm install` cannot resolve. */
export interface DepIssue {
  pkg: string;
  spec: string;
  field: DepField;
  /**
   * - `not-found`: the npm registry answered 404 for the package.
   * - `non-registry-spec`: a git/URL/file/workspace spec that could not be
   *   replaced with a published registry range.
   */
  reason: "not-found" | "non-registry-spec";
}

export interface DepValidationResult {
  /** Uppdaterad map över dependencies. */
  dependencies: Record<string, string>;
  /** Uppdaterad map över devDependencies. */
  devDependencies: Record<string, string>;
  /** Förändringar som faktiskt gjordes. Tom om inget behövde rättas. */
  corrections: DepCorrection[];
  /** Beroenden som behölls men som installationen inte kan lösa. */
  issues: DepIssue[];
}

/** `npm:<target>@<range>` installs another registry package under this name. */
const NPM_ALIAS_RE = /^npm:((?:@[^/@\s]+\/)?[^@\s]+)(?:@(.*))?$/;

type DependencyOutcome =
  | { kind: "keep" }
  | { kind: "replace"; to: string; reason: string }
  | { kind: "issue"; reason: DepIssue["reason"] };

function requestedMajor(spec: string): number | null {
  const range = validRange(spec.trim(), { loose: true });
  if (!range || range === "*") return null;
  return minVersion(range, { loose: true })?.major ?? null;
}

/** Published replacement range: reviewed range, then the model's major, then latest. */
function pickPublishedRange(
  spec: string,
  meta: RegistryPackageMeta,
  reviewedRange: string | undefined,
): { range: string; source: string } | null {
  if (reviewedRange && isVersionSpecValid(reviewedRange, meta)) {
    return { range: reviewedRange, source: "using the platform-reviewed range" };
  }
  const major = requestedMajor(spec);
  if (major !== null) {
    const best = maxSatisfying(meta.versions, `${major}.x`);
    if (best) return { range: `^${best}`, source: `using the newest published ${major}.x` };
  }
  return meta.latest ? { range: `^${meta.latest}`, source: "using registry latest" } : null;
}

async function checkDependency(pkg: string, spec: string): Promise<DependencyOutcome> {
  const alias = spec.trim().match(NPM_ALIAS_RE);
  const target = alias ? alias[1]! : pkg;
  const wanted = alias ? (alias[2] ?? "") : spec;
  const registrySpec = isRegistryVersionSpec(wanted);
  const unresolved: DependencyOutcome = registrySpec
    ? { kind: "keep" }
    : { kind: "issue", reason: "non-registry-spec" };

  const lookup = await lookupRegistryPackage(target);
  if (lookup.status === "unavailable") return unresolved;
  if (lookup.status === "not-found") {
    return { kind: "issue", reason: registrySpec ? "not-found" : "non-registry-spec" };
  }
  if (isVersionSpecValid(wanted, lookup.meta)) return { kind: "keep" };

  // The reviewed range belongs to the dependency name; an alias installs another package.
  const picked = pickPublishedRange(
    wanted,
    lookup.meta,
    alias ? undefined : resolveExportableVersion(pkg),
  );
  if (!picked) return unresolved;
  const problem = registrySpec
    ? `no published version matches ${spec}`
    : `${spec} is not an npm registry version`;
  return {
    kind: "replace",
    to: alias ? `npm:${target}@${picked.range}` : picked.range,
    reason: `${problem}; ${picked.source}`,
  };
}

async function validateMap(
  field: DepField,
  input: Record<string, string>,
): Promise<{ next: Record<string, string>; corrections: DepCorrection[]; issues: DepIssue[] }> {
  const next: Record<string, string> = { ...input };
  const corrections: DepCorrection[] = [];
  const issues: DepIssue[] = [];
  const baselinePins = getBaselinePackagePins();

  await Promise.all(
    Object.entries(input).map(async ([pkg, spec]) => {
      // Exact baseline pins are verified offline (baseline-deps:verify).
      if (baselinePins[pkg] === spec) return;
      try {
        const outcome = await checkDependency(pkg, spec);
        if (outcome.kind === "replace") {
          next[pkg] = outcome.to;
          corrections.push({ pkg, from: spec, to: outcome.to, reason: outcome.reason, field });
        } else if (outcome.kind === "issue") {
          issues.push({ pkg, spec, field, reason: outcome.reason });
        }
      } catch {
        // Best-effort; on any unexpected error keep the original spec.
      }
    }),
  );

  return { next, corrections, issues };
}

/**
 * Validera och vid behov rätta dependencies/devDependencies.
 * Returnerar uppdaterade maps, gjorda rättningar och kvarvarande problem.
 */
export async function validateAndUpgradeDeps(input: {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}): Promise<DepValidationResult> {
  const deps = input.dependencies ?? {};
  const devDeps = input.devDependencies ?? {};

  const [depsResult, devDepsResult] = await Promise.all([
    validateMap("dependencies", deps),
    validateMap("devDependencies", devDeps),
  ]);

  return {
    dependencies: depsResult.next,
    devDependencies: devDepsResult.next,
    corrections: [...depsResult.corrections, ...devDepsResult.corrections],
    issues: [...depsResult.issues, ...devDepsResult.issues],
  };
}

/**
 * Warning text for a kept dependency `npm install` cannot resolve. The
 * `preview-blocking:` marker routes it to the verifier-blocking findings, so
 * the preview VM is not started for a manifest that cannot install and the
 * repair diagnosis names the package.
 */
export function describeDepIssue(issue: DepIssue): string {
  const declared = `${issue.field} "${issue.pkg}": "${issue.spec}"`;
  if (issue.reason === "not-found") {
    return `[package.json] preview-blocking: ${declared} does not exist on the npm registry (404), so npm install fails with E404. Use the real package name or remove the dependency and its imports.`;
  }
  return `[package.json] preview-blocking: ${declared} is not an npm registry version. Generated sites only install published npm versions; git, URL and file dependencies are rejected.`;
}
