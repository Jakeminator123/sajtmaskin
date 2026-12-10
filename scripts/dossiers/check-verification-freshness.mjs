/**
 * Enforces the dossier re-verification cadence owned by
 * config/dossier-verification-policy.json.
 *
 * `lastVerified` is evidence of a human acceptance pass, not a curation date.
 * Hard/provider-coupled dossiers age out sooner because provider APIs, SDKs and
 * webhook contracts drift faster than self-contained UI building blocks.
 *
 * An accepted dossier also needs an evidence record whose content hash matches
 * the dossier today. A later manifest or file change reports
 * `changed-after-verification` regardless of the date.
 *
 * The rule itself (`evaluateVerificationFreshness`, `listDossiers`) lives in
 * src/lib/gen/dossiers/verification-evidence.mjs, which `/admin/byggblock`
 * reads too; this file is only the CLI.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  computeDossierContentHashFromDir,
  evaluateVerificationFreshness,
  listDossiers,
} from "../../src/lib/gen/dossiers/verification-evidence.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function findDossierDir(root, id) {
  for (const klass of ["hard", "soft"]) {
    const dir = join(root, "data", "dossiers", klass, id);
    if (existsSync(join(dir, "manifest.json"))) return dir;
  }
  return null;
}

function validatePolicy(policy) {
  for (const key of ["hardMaxAgeDays", "softMaxAgeDays", "warningWindowDays"]) {
    if (!Number.isInteger(policy[key]) || policy[key] < 0) {
      throw new Error(`${key} must be a non-negative integer`);
    }
  }
  if (
    policy.warningWindowDays > policy.hardMaxAgeDays ||
    policy.warningWindowDays > policy.softMaxAgeDays
  ) {
    throw new Error("warningWindowDays cannot exceed a class max-age");
  }
}

function printRows(label, rows) {
  if (rows.length === 0) return;
  console.log(`\n${label}`);
  for (const row of rows) {
    if ("daysRemaining" in row) {
      console.log(
        `  - ${row.class}/${row.id}: ${row.lastVerified} (${row.ageDays} dagar, ${row.daysRemaining} kvar)`,
      );
    } else {
      const reason = row.reason ? ` [${row.reason}]` : "";
      const problems = Array.isArray(row.problems) ? `: ${row.problems.join("; ")}` : "";
      console.log(`  - ${row.class}/${row.id}: ${String(row.lastVerified)}${reason}${problems}`);
    }
  }
}

function main() {
  const root = resolve(process.cwd());
  const hashFlag = process.argv.indexOf("--content-hash");
  if (hashFlag !== -1) {
    // Prints the value an evidence record's contentHash must carry after a pass.
    const id = process.argv[hashFlag + 1];
    const dir = id ? findDossierDir(root, id) : null;
    if (!dir) {
      console.error("Usage: --content-hash <dossier-id> (dossier not found)");
      process.exit(1);
    }
    console.log(computeDossierContentHashFromDir(dir, readJson(join(dir, "manifest.json"))));
    return;
  }
  const wantJson = process.argv.includes("--json");
  const policy = readJson(join(root, "config", "dossier-verification-policy.json"));
  validatePolicy(policy);
  const result = evaluateVerificationFreshness({
    dossiers: listDossiers(root),
    policy,
  });
  const failed =
    result.stale.length +
      result.invalid.length +
      result.future.length +
      result.unverified.length +
      result.changed.length >
    0;

  if (wantJson) {
    process.stdout.write(JSON.stringify({ ok: !failed, policy, ...result }));
    process.exit(failed ? 1 : 0);
  }

  console.log(
    `Dossier evidence — ${result.current.length} current, ${result.warnings.length} due soon, ${result.stale.length} stale, ${result.unverified.length} unverified, ${result.changed.length} changed after verification`,
  );
  printRows("Due within warning window:", result.warnings);
  printRows("STALE (run the acceptance checklist before changing lastVerified):", result.stale);
  printRows("UNVERIFIED (lastVerified is not acceptance evidence):", result.unverified);
  printRows("CHANGED after verification (content hash differs from the evidence record):", result.changed);
  printRows("INVALID status, evidence or lastVerified:", result.invalid);
  printRows("FUTURE lastVerified (not valid evidence):", result.future);

  if (failed) {
    console.error("\nDossier freshness failed.");
    process.exit(1);
  }
  console.log("\nAll dossiers have accepted, current verification evidence.");
}

function isInvokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) main();
