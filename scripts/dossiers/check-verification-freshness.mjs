/**
 * Enforces the dossier re-verification cadence owned by
 * config/dossier-verification-policy.json.
 *
 * `lastVerified` is evidence of a human acceptance pass, not a curation date.
 * Hard/provider-coupled dossiers age out sooner because provider APIs, SDKs and
 * webhook contracts drift faster than self-contained UI building blocks.
 *
 * An accepted dossier also needs an evidence record whose content hash matches
 * the dossier today (verification-evidence.mjs). A later manifest or file change
 * reports `changed-after-verification` regardless of the date.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  computeDossierContentHashFromDir,
  manifestHasEnvVars,
  readEvidenceRecord,
  validateEvidenceRecord,
} from "./verification-evidence.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return date;
}

function utcDay(date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Pure policy evaluation for tests and the CLI.
 *
 * `evidence` is the parsed `_evidence/<id>.json` record (null when absent) and
 * `contentHash` the dossier's current hash; both only matter for `accepted`.
 * `hasEnvVars` (default true) says whether a hard dossier needs `config` or
 * `live` (verification-evidence.mjs `requiredEvidenceLevels`).
 *
 * @param {{ dossiers: Array<{ id: string, class: "hard" | "soft", lastVerified: unknown, verificationStatus?: unknown, evidence?: unknown, evidenceError?: string, contentHash?: string, hasEnvVars?: boolean }>, policy: { hardMaxAgeDays: number, softMaxAgeDays: number, warningWindowDays: number }, now?: Date }} input
 */
export function evaluateVerificationFreshness({ dossiers, policy, now = new Date() }) {
  const current = [];
  const warnings = [];
  const stale = [];
  const invalid = [];
  const future = [];
  const unverified = [];
  const changed = [];
  const today = utcDay(now);

  for (const dossier of dossiers) {
    if (dossier.verificationStatus === "unverified") {
      unverified.push({ ...dossier, reason: "acceptance-not-completed" });
      continue;
    }
    if (dossier.verificationStatus === undefined) {
      invalid.push({ ...dossier, reason: "missing-verification-status" });
      continue;
    }
    if (dossier.verificationStatus !== "accepted") {
      invalid.push({ ...dossier, reason: "invalid-verification-status" });
      continue;
    }
    if (dossier.evidenceError) {
      invalid.push({ ...dossier, reason: "unreadable-evidence" });
      continue;
    }
    if (!dossier.evidence) {
      invalid.push({ ...dossier, reason: "missing-evidence" });
      continue;
    }
    const evidenceProblems = validateEvidenceRecord(dossier.evidence, {
      id: dossier.id,
      dossierClass: dossier.class,
      lastVerified: dossier.lastVerified,
      hasEnvVars: dossier.hasEnvVars,
    });
    if (evidenceProblems.length > 0) {
      invalid.push({ ...dossier, reason: "invalid-evidence", problems: evidenceProblems });
      continue;
    }
    if (dossier.evidence.contentHash !== dossier.contentHash) {
      changed.push({ ...dossier, reason: "changed-after-verification" });
      continue;
    }
    const verifiedAt = parseIsoDate(dossier.lastVerified);
    if (!verifiedAt) {
      invalid.push({ ...dossier, reason: "invalid-date" });
      continue;
    }
    const ageDays = Math.floor((today - verifiedAt.getTime()) / DAY_MS);
    if (ageDays < 0) {
      future.push({ ...dossier, ageDays });
      continue;
    }
    const maxAgeDays =
      dossier.class === "hard" ? policy.hardMaxAgeDays : policy.softMaxAgeDays;
    const row = {
      id: dossier.id,
      class: dossier.class,
      lastVerified: dossier.lastVerified,
      ageDays,
      maxAgeDays,
      daysRemaining: maxAgeDays - ageDays,
    };
    if (ageDays > maxAgeDays) stale.push(row);
    else if (row.daysRemaining <= policy.warningWindowDays) warnings.push(row);
    else current.push(row);
  }

  return { current, warnings, stale, invalid, future, unverified, changed };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Input to `evaluateVerificationFreshness`; also read by `/admin/byggblock`. */
export function listDossiers(root) {
  const dossiers = [];
  for (const klass of ["hard", "soft"]) {
    const classRoot = join(root, "data", "dossiers", klass);
    if (!existsSync(classRoot)) continue;
    for (const entry of readdirSync(classRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
      const dossierDir = join(classRoot, entry.name);
      const manifestPath = join(dossierDir, "manifest.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = readJson(manifestPath);
      const { record, error } = readEvidenceRecord(root, entry.name);
      dossiers.push({
        id: entry.name,
        class: klass,
        lastVerified: manifest.lastVerified,
        verificationStatus: manifest.verificationStatus,
        hasEnvVars: manifestHasEnvVars(manifest),
        evidence: record,
        ...(error ? { evidenceError: error } : {}),
        contentHash: computeDossierContentHashFromDir(dossierDir, manifest),
      });
    }
  }
  return dossiers;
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
