/**
 * Dossier validator — CI entry point.
 *
 * Runs the canonical AJV validator (src/lib/gen/dossiers/validate-manifest.ts)
 * against every manifest under data/dossiers/{hard,soft}/ and the cross-dossier
 * invariants:
 *
 *   1. defaultForCapability: true must be unique per capability
 *   1b. key-less fallback invariant: every hard dossier that declares env keys
 *      must describe its key-less behaviour in `demoDescription`, and every hard
 *      capability needs a resolvable default — see findMissingDemoDescriptions
 *   2. instructions.md headings: the REQUIRED canonical H1 headings block (fail),
 *      the RECOMMENDED ones warn only — see REQUIRED_INSTRUCTIONS_HEADINGS /
 *      RECOMMENDED_INSTRUCTIONS_HEADINGS in validate-manifest.ts
 *   3. every file declared with injectionMode: "verbatim" must exist on disk
 *   4. no dossier constructs an env-dependent SDK client at module scope
 *   5. every manifest states verificationStatus, and "accepted" has a
 *      well-formed evidence record in data/dossiers/_evidence/<id>.json
 *      (a content-hash mismatch only warns here; the scheduled freshness
 *      check reports it as changed-after-verification)
 *   6. locked files of connected blocks whose provider no package can prove
 *      match their fingerprints (unproven-provider-cores.ts)
 *
 * Exits 1 on any failure. Keep output human-readable — backoffice tails this.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  findDuplicateDefaults,
  findMissingInstructionsHeadingsPartitioned,
  findMissingDemoDescriptions,
  findModuleLevelSdkConstructions,
  RECOMMENDED_INSTRUCTIONS_HEADINGS,
  REQUIRED_INSTRUCTIONS_HEADINGS,
  validateDossierImportClosure,
  validateDossierManifest,
} from "../../src/lib/gen/dossiers/validate-manifest";
import type { DossierClass, DossierFile } from "../../src/lib/gen/dossiers/types";
import { landingPageManifest } from "../../src/lib/gen/scaffolds/landing-page/manifest";
import { getPreGenerationContractsConfigFromManifest } from "../../src/lib/ai-models/load-manifest";
import { checkUnprovenProviderCores } from "./unproven-provider-cores";
import { checkDossierEvidence } from "../../src/lib/gen/dossiers/verification-evidence.mjs";

const REPO_ROOT = resolve(process.cwd());
const ROOT = resolve(REPO_ROOT, "data", "dossiers");
const CLASSES: readonly DossierClass[] = ["hard", "soft"] as const;
// Import closure is validated against the landing-page scaffold as the
// BASELINE file set: a dossier may import a file that exists in the landing-page
// baseline (the common scaffold surface) or inside the dossier itself. Dossiers
// are scaffold-agnostic, so we deliberately validate against this single
// baseline rather than the union of all scaffolds — the union would let a
// dossier depend on a file that only exists in e.g. the dashboard scaffold and
// still pass.
const BASELINE_SCAFFOLD_FILE_SET = new Set(landingPageManifest.files.map((f) => f.path));

interface ValidRow {
  id: string;
  class: DossierClass;
  capability: string;
  defaultForCapability: boolean;
  envVarCount: number;
  demoDescription?: string;
  dir: string;
  files: DossierFile[];
  dependencies: string[];
  defaultInjectionMode: "verbatim" | "rewritable";
  manifest: Record<string, unknown>;
}

function listDossierDirs(klass: DossierClass): Array<{ id: string; dir: string }> {
  const classRoot = join(ROOT, klass);
  if (!existsSync(classRoot)) return [];
  return readdirSync(classRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
    .map((d) => ({ id: d.name, dir: join(classRoot, d.name) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function main(): void {
  const validRows: ValidRow[] = [];
  let schemaFailures = 0;
  let importClosureFailures = 0;

  for (const klass of CLASSES) {
    for (const { id, dir } of listDossierDirs(klass)) {
      const manifestPath = join(dir, "manifest.json");
      if (!existsSync(manifestPath)) {
        console.error(`✗ ${klass}/${id}: manifest.json missing`);
        schemaFailures++;
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
      } catch (err) {
        console.error(
          `✗ ${klass}/${id}: invalid JSON — ${err instanceof Error ? err.message : String(err)}`,
        );
        schemaFailures++;
        continue;
      }
      const result = validateDossierManifest(parsed, { expectedId: id, class: klass });
      if (!result.valid) {
        console.error(`✗ ${klass}/${id}`);
        for (const e of result.errors) console.error(`    ${e}`);
        schemaFailures++;
        continue;
      }
      const closureIssues = validateDossierImportClosure(result.data, dir, BASELINE_SCAFFOLD_FILE_SET);
      if (closureIssues.length > 0) {
        console.error(`✗ ${klass}/${id}: import closure`);
        for (const issue of closureIssues) {
          console.error(
            `    ${issue.dossierFile}: "${issue.missingImport}" (${issue.reason})`,
          );
        }
        importClosureFailures += closureIssues.length;
        // Hoppa över denna dossier helt — den ska inte räknas som "valid"
        // i nedströms cross-cutting-checks (defaults, instructions.md,
        // verbatim) eftersom dess imports inte är slutna.
        continue;
      }
      console.log(`✓ ${klass}/${id}`);
      validRows.push({
        id,
        class: klass,
        capability: result.data.capability,
        defaultForCapability: result.data.defaultForCapability === true,
        envVarCount: (result.data.envVars ?? []).length,
        demoDescription: result.data.demoDescription,
        dir,
        files: result.data.files ?? [],
        dependencies: result.data.dependencies ?? [],
        defaultInjectionMode: result.data.codeFidelity,
        manifest: parsed as Record<string, unknown>,
      });
    }
  }

  console.log("");

  // Cross-cutting 1: defaultForCapability uniqueness
  const defaultErrors = findDuplicateDefaults(validRows);
  if (defaultErrors.length > 0) {
    console.error("✗ defaultForCapability uniqueness");
    for (const e of defaultErrors) console.error(`    ${e}`);
  } else {
    console.log("✓ defaultForCapability uniqueness (each capability has ≤1 default)");
  }

  // Cross-cutting 1b: key-less fallback invariant — every hard dossier with
  // env keys describes what it does without them (`demoDescription`), and
  // every hard capability has a resolvable default. See
  // findMissingDemoDescriptions in validate-manifest.ts and
  // docs/contracts/dossier-system.md.
  const mockFallbackErrors = findMissingDemoDescriptions(validRows);
  if (mockFallbackErrors.length > 0) {
    console.error("✗ hard-dossier utan nyckel (demoDescription för varje hard-dossier med nycklar + upplösbar default per capability)");
    for (const e of mockFallbackErrors) console.error(`    ${e}`);
  } else {
    console.log(
      "✓ varje hard-dossier med nycklar beskriver beteendet utan nyckel + varje hard-capability har en upplösbar default",
    );
  }

  // Cross-cutting 2: instructions.md rubriker — required (blocker) vs
  // recommended (warning). See validate-manifest.ts for rationale.
  const headingErrors: string[] = [];
  const headingWarnings: string[] = [];
  for (const row of validRows) {
    const instrPath = join(row.dir, "instructions.md");
    if (!existsSync(instrPath)) {
      headingErrors.push(`${row.class}/${row.id}: instructions.md missing`);
      continue;
    }
    const { missingRequired, missingRecommended } = findMissingInstructionsHeadingsPartitioned(
      readFileSync(instrPath, "utf-8"),
    );
    if (missingRequired.length > 0) {
      headingErrors.push(
        `${row.class}/${row.id}: saknar obligatoriska rubriker: ${missingRequired.join(", ")}`,
      );
    }
    if (missingRecommended.length > 0) {
      headingWarnings.push(
        `${row.class}/${row.id}: saknar rekommenderade rubriker: ${missingRecommended.join(", ")}`,
      );
    }
  }
  if (headingErrors.length > 0) {
    console.error(
      `✗ instructions.md rubriker (obligatoriska: ${REQUIRED_INSTRUCTIONS_HEADINGS.join(", ")})`,
    );
    for (const e of headingErrors) console.error(`    ${e}`);
  } else {
    console.log(
      `✓ instructions.md har alla ${REQUIRED_INSTRUCTIONS_HEADINGS.length} obligatoriska H1-rubriker`,
    );
  }
  if (headingWarnings.length > 0) {
    console.warn(
      `⚠ instructions.md saknar rekommenderade rubriker (${RECOMMENDED_INSTRUCTIONS_HEADINGS.join(
        ", ",
      )}) — ej blocker, curator-signal:`,
    );
    for (const w of headingWarnings) console.warn(`    ${w}`);
  }

  // Cross-cutting 3: verbatim files must exist on disk
  const verbatimErrors: string[] = [];
  for (const row of validRows) {
    for (const f of row.files) {
      const effectiveMode = f.injectionMode ?? row.defaultInjectionMode;
      if (effectiveMode !== "verbatim") continue;
      const filePath = join(row.dir, f.path);
      let isFile = false;
      try {
        isFile = statSync(filePath).isFile();
      } catch {
        // missing
      }
      if (!isFile) {
        verbatimErrors.push(
          `${row.class}/${row.id}: verbatim file not found on disk: ${f.path}`,
        );
      }
    }
  }
  if (verbatimErrors.length > 0) {
    console.error("✗ verbatim-filer som saknas på disk");
    for (const e of verbatimErrors) console.error(`    ${e}`);
  } else {
    console.log("✓ alla verbatim-filer finns på disk");
  }

  if (importClosureFailures === 0) {
    console.log("✓ import closure (dossierfiler refererar bara till kända filer/runtime)");
  }

  // Cross-cutting 4: SDK-klienter får inte konstrueras på modulnivå
  // (B5-standard efter Codex P1 på #374: modulnivå-`new Stripe("")` kastar
  // vid import utan env-nyckel → env-guardens 503 blir onåbar).
  const sdkInitErrors: string[] = [];
  for (const row of validRows) {
    for (const issue of findModuleLevelSdkConstructions(
      { files: row.files, dependencies: row.dependencies },
      row.dir,
    )) {
      sdkInitErrors.push(
        `${row.class}/${row.id}: ${issue.dossierFile}:${issue.line} konstruerar ` +
          `"${issue.identifier}" (${issue.packageName}) på modulnivå — flytta in i ` +
          `handlern efter env-guarden (lazy init)`,
      );
    }
  }
  if (sdkInitErrors.length > 0) {
    console.error("✗ modulnivå-SDK-konstruktion (import-time crash utan env-nyckel)");
    for (const e of sdkInitErrors) console.error(`    ${e}`);
  } else {
    console.log("✓ inga SDK-klienter konstrueras på modulnivå (lazy init efter env-guard)");
  }

  // Cross-cutting 5 (H14): explicit verification status, and "accepted" only
  // with an evidence record from a real acceptance pass. A content-hash
  // mismatch is reported, not failed, so an ordinary PR stays green; the
  // scheduled freshness check counts it as changed-after-verification.
  const { errors: evidenceErrors, warnings: evidenceWarnings } = checkDossierEvidence(
    validRows,
    REPO_ROOT,
  );
  if (evidenceErrors.length > 0) {
    console.error("✗ verificationStatus och bevisposter");
    for (const e of evidenceErrors) console.error(`    ${e}`);
  } else {
    console.log("✓ varje dossier anger verificationStatus; \"accepted\" har en giltig bevispost");
  }
  if (evidenceWarnings.length > 0) {
    console.warn("⚠ accepterade dossiers som ändrats efter provet (ej blocker här, freshness räknar dem):");
    for (const w of evidenceWarnings) console.warn(`    ${w}`);
  }

  // Cross-cutting 6: locked files of connected blocks without package evidence.
  // A changed byte strands every site that already has the block behind
  // integration_migration_required; see unproven-provider-cores.ts.
  const rowDirs = new Map(validRows.map((row) => [row.id, row.dir]));
  const unprovenCoreErrors = checkUnprovenProviderCores({
    rows: validRows.map((row) => ({
      id: row.id,
      class: row.class,
      capability: row.capability,
      providers: Array.isArray(row.manifest.providers)
        ? row.manifest.providers.filter((provider): provider is string => typeof provider === "string")
        : [],
      dependencies: row.dependencies,
      verbatimFiles: row.files
        .filter((file) => (file.injectionMode ?? row.defaultInjectionMode) === "verbatim")
        .map((file) => file.path),
    })),
    rules: getPreGenerationContractsConfigFromManifest().providerRules,
    readFile: (id, relativePath) => {
      const filePath = join(rowDirs.get(id) ?? "", relativePath);
      return existsSync(filePath) ? readFileSync(filePath, "utf-8") : null;
    },
  });
  if (unprovenCoreErrors.length > 0) {
    console.error("✗ låsta filer i kopplade block utan paketbevis");
    for (const e of unprovenCoreErrors) console.error(`    ${e}`);
  } else {
    console.log("✓ låsta filer i kopplade block utan paketbevis är oförändrade");
  }

  const totalFailures =
    schemaFailures +
    importClosureFailures +
    defaultErrors.length +
    mockFallbackErrors.length +
    headingErrors.length +
    verbatimErrors.length +
    sdkInitErrors.length +
    evidenceErrors.length +
    unprovenCoreErrors.length;
  if (validRows.length === 0 && totalFailures === 0) {
    console.error("✗ no dossiers found under data/dossiers/{hard,soft}");
    process.exit(1);
  }
  if (totalFailures > 0) {
    console.error(
      `\n${totalFailures} validation error(s) across ${validRows.length} valid + ${schemaFailures} rejected dossier(s).`,
    );
    process.exit(1);
  }
  console.log(
    `\nAll ${validRows.length} dossier(s) across ${CLASSES.length} classes validated successfully.`,
  );
}

main();
