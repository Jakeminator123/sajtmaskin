/**
 * Locked files of connected blocks whose provider cannot be proven by a package.
 *
 * An existing site keeps the locked (verbatim) files it was built with. For most
 * connected blocks a package in `package.json` plus its runtime import proves
 * the provider, so a site with an older copy is still recognised. A block that
 * calls its provider with `fetch` has no such package: its old copy is only
 * recognised while it is byte for byte the catalog's current file. Changing one
 * of those files therefore turns every site that already has the block into an
 * unproven, divergent core, and version promotion, repair and the Integrations
 * build stop with the non-retryable `integration_migration_required`
 * (`resolveExistingDossierCorePlan` in
 * `src/lib/gen/contract/provider-compatibility.ts`).
 *
 * Rule (docs/contracts/dossier-system.md § Låsta filer i block utan paketbevis):
 * do not change those files without a migration plan. `dossiers:validate-all`
 * enforces it with the fingerprints below; update a fingerprint only in the PR
 * that carries the plan.
 */
import { createHash } from "node:crypto";

import type { ProviderEvidenceRule } from "../../src/lib/gen/contract/project-provider-evidence";

export type UnprovenCoreRow = {
  id: string;
  class: "hard" | "soft";
  capability: string;
  providers: readonly string[];
  dependencies: readonly string[];
  verbatimFiles: readonly string[];
};

/** sha256 (LF line endings) of every locked file, per block, as shipped today. */
export const UNPROVEN_CORE_FINGERPRINTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "mailchimp-newsletter": {
    "components/api/newsletter-subscribe/route.ts":
      "bd398d462ca5f09eecf1ec12ce328d819162be4a79075b659d29aaf967a51970",
  },
  "visitor-counter": {
    "components/lib/visits/config.ts": "577cf84d672b23361ed3595221a405578297b664f2a532b459924ea56d7a5052",
    "components/lib/visits/server.ts": "a271ccece80bfeb835debf0fde3b95c09eb8df1f574489d0a9b3c15bd74e72cd",
    "components/api/visits/route.ts": "80ea1078e9b963ffa607231a250c9f8aa9c721cf7a2dd75a464f68c6bec25f68",
    "components/visit-beacon.tsx": "63fc496e490103052a6d1eab2a5fe886ec85ad9e31b67aa702db208687ab01cb",
    "components/visitor-stats.tsx": "e8a84c6922474a4c6ad7cfda7ce89076383ebf8aae788c92cbdf9b4c2d4cf21b",
  },
};

export function lockedFileFingerprint(content: string): string {
  return createHash("sha256").update(content.replace(/\r\n/g, "\n")).digest("hex");
}

/**
 * Connected blocks with locked files and no provider rule whose package the
 * block itself depends on, for its own capability. Mirrors what
 * `detectProjectProviderEvidence` can find in a built site.
 */
export function findUnprovenProviderCores(
  rows: readonly UnprovenCoreRow[],
  rules: readonly ProviderEvidenceRule[],
): string[] {
  return rows
    .filter((row) => row.class === "hard" && row.verbatimFiles.length > 0)
    .filter((row) => {
      const providers = new Set(row.providers.map((provider) => provider.toLowerCase()));
      const dependencies = new Set(row.dependencies);
      return !rules.some(
        (rule) =>
          providers.has(rule.providerKey.toLowerCase()) &&
          rule.dossierCapability?.toLowerCase() === row.capability.toLowerCase() &&
          (rule.packageRoots ?? []).some((root) => dependencies.has(root)),
      );
    })
    .map((row) => row.id)
    .sort();
}

const RULE_HINT =
  "Sajter som redan har blocket behåller den gamla filen, och leverantören kan inte bevisas med ett paket. " +
  "Versionsbyte, reparation och «Bygg integrationer» stannar då med integration_migration_required (inte retrybart). " +
  "Ändra bara med en migreringsplan: docs/contracts/dossier-system.md § Låsta filer i block utan paketbevis.";

/** Errors for `dossiers:validate-all`; empty when every locked file matches its fingerprint. */
export function checkUnprovenProviderCores(params: {
  rows: readonly UnprovenCoreRow[];
  rules: readonly ProviderEvidenceRule[];
  readFile: (id: string, relativePath: string) => string | null;
  fingerprints?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}): string[] {
  const fingerprints = params.fingerprints ?? UNPROVEN_CORE_FINGERPRINTS;
  const unproven = new Set(findUnprovenProviderCores(params.rows, params.rules));
  const errors: string[] = [];
  for (const row of params.rows) {
    if (!unproven.has(row.id)) continue;
    const pinned = fingerprints[row.id];
    if (!pinned) {
      errors.push(
        `${row.id}: kopplat block utan paketbevis saknar fingeravtryck för sina låsta filer. ` +
          `Lägg till dem i UNPROVEN_CORE_FINGERPRINTS (scripts/dossiers/unproven-provider-cores.ts). ${RULE_HINT}`,
      );
      continue;
    }
    for (const path of row.verbatimFiles) {
      const content = params.readFile(row.id, path);
      const actual = content === null ? "missing" : lockedFileFingerprint(content);
      const expected = pinned[path];
      if (!expected) {
        errors.push(`${row.id}: ny låst fil ${path} saknar fingeravtryck (${actual}).`);
      } else if (expected !== actual) {
        errors.push(`${row.id}: låst fil ${path} har ändrats (nu ${actual}). ${RULE_HINT}`);
      }
    }
    for (const path of Object.keys(pinned)) {
      if (!row.verbatimFiles.includes(path)) {
        errors.push(`${row.id}: fingeravtrycket för ${path} gäller ingen låst fil längre; ta bort det.`);
      }
    }
  }
  for (const id of Object.keys(fingerprints)) {
    if (!unproven.has(id)) {
      errors.push(
        `${id}: har fingeravtryck men är inte längre ett kopplat block utan paketbevis; ta bort posten.`,
      );
    }
  }
  return errors;
}
