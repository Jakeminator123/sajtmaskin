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
 *   sajter. De ersätts som ovan (är registret nere: med det granskade
 *   intervallet); annars tas beroendet bort. En varning räcker inte, eftersom
 *   bara finalize-förfasen läser `preview-blocking`-markören och
 *   reparationsvägarna bara behåller den rättade koden.
 * - Ett paket som registret svarar 404 på behålls och rapporteras som issue,
 *   så att reparationen ser felet i stället för ett senare "Module not found".
 * - Är registret otillgängligt (timeout / nätfel) lämnas en registerspec orörd.
 * - Hanterar både `dependencies` och `devDependencies` separat.
 * - Baslinjens exakta pins (`project-scaffold.ts`) frågas aldrig mot registret.
 * - Importerade repor körs aldrig hit: autofix hoppar över validatorn när
 *   anroparen skickar `verbatimRepo: true`.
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
  /** Replacement spec, or `null` when the dependency was removed. */
  to: string | null;
  reason: string;
  field: DepField;
}

/** A declared dependency the validator kept but `npm install` cannot resolve. */
export interface DepIssue {
  pkg: string;
  spec: string;
  field: DepField;
  /** The npm registry answered 404 for a registry range of the package. */
  reason: "not-found";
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
  | { kind: "remove"; reason: string }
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
  // The reviewed range belongs to the dependency name; an alias installs another package.
  const reviewedRange = alias ? undefined : resolveExportableVersion(pkg);
  const registrySpec = isRegistryVersionSpec(wanted);
  const nonRegistry = `${spec} is not an npm registry version`;
  // A git/URL/file spec never stays: npm would run its lifecycle scripts, and a
  // warning only blocks in the finalize pre-phase, not on the repair paths.
  const removeNonRegistry = (why: string): DependencyOutcome => ({
    kind: "remove",
    reason: `${nonRegistry}; ${why}`,
  });

  const lookup = await lookupRegistryPackage(target);
  if (lookup.status === "unavailable") {
    if (registrySpec) return { kind: "keep" };
    return reviewedRange
      ? {
          kind: "replace",
          to: reviewedRange,
          reason: `${nonRegistry}; registry unavailable, using the platform-reviewed range`,
        }
      : removeNonRegistry("registry unavailable and no reviewed range");
  }
  if (lookup.status === "not-found") {
    return registrySpec
      ? { kind: "issue", reason: "not-found" }
      : removeNonRegistry("the package does not exist on the npm registry");
  }
  if (isVersionSpecValid(wanted, lookup.meta)) return { kind: "keep" };

  const picked = pickPublishedRange(wanted, lookup.meta, reviewedRange);
  if (!picked) {
    return registrySpec ? { kind: "keep" } : removeNonRegistry("no published version replaces it");
  }
  const problem = registrySpec ? `no published version matches ${spec}` : nonRegistry;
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
        } else if (outcome.kind === "remove") {
          delete next[pkg];
          corrections.push({ pkg, from: spec, to: null, reason: outcome.reason, field });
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
 * Warning text for a kept dependency `npm install` cannot resolve. Only the
 * finalize autofix pre-phase (`runAutofixPrePhase`) reads the
 * `preview-blocking:` marker: it routes the warning to the verifier-blocking
 * findings, so the preview VM is not started and the repair diagnosis names
 * the package. Repair paths that call `runAutoFix` keep only `fixedContent`
 * and never block on it.
 */
export function describeDepIssue(issue: DepIssue): string {
  const declared = `${issue.field} "${issue.pkg}": "${issue.spec}"`;
  return `[package.json] preview-blocking: ${declared} does not exist on the npm registry (404), so npm install fails with E404. Use the real package name or remove the dependency and its imports.`;
}
