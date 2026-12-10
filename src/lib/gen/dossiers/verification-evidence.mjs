/**
 * Acceptance evidence bound to a dossier's content.
 *
 * `verificationStatus: "accepted"` requires a record in
 * `data/dossiers/_evidence/<id>.json`, written only after a real acceptance pass
 * (docs/contracts/dossier-system.md § Re-verification and acceptance evidence).
 * The record stores a sha256 over the manifest (without `lastVerified` and
 * `verificationStatus`), `instructions.md` and every `files[]` entry, so a later
 * code or integration-guidance change makes the evidence visibly out of date
 * instead of letting the date cover new content.
 *
 * One owner for the CI scripts (`scripts/dossiers/*`) and `/admin/byggblock`:
 * the evidence rule, the freshness evaluation, which blocks the keyless matrix
 * builds and which ones the live probe covers. It lives under `src/` because
 * code in a serverless function must never import from `scripts/`: the CLIs
 * resolve `process.cwd()` and `tmpdir()`, and Turbopack then traces the whole
 * repository into the function (#2145, `src/import-boundary.test.ts`). Every
 * filesystem read here takes the repository root as an argument.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Evidence levels a pass can prove: keyless build, honest demo path, the calm
 * error with fake or wrong configuration (`config`, no provider account), and
 * the live provider flow against a test account (`live`).
 */
export const EVIDENCE_LEVELS = Object.freeze(["build", "demo", "config", "live"]);

/**
 * Ägarbeslut 2026-12-10 (docs/decisions/README.md): a hard dossier is accepted
 * without a provider account. It needs `build` and `demo`, plus `config` or
 * `live`; `live` already includes the wrong-key check, so older records with
 * `build, demo, live` stay valid. A hard dossier without `envVars` has no key
 * to get wrong and needs `build` and `demo`, like a soft dossier.
 *
 * @param {{ dossierClass: "hard" | "soft", hasEnvVars?: boolean }} dossier
 * @returns {{ all: string[], anyOf: string[] }} every level in `all`, and at least one of `anyOf` when it is non-empty
 */
export function requiredEvidenceLevels({ dossierClass, hasEnvVars = true }) {
  if (dossierClass === "hard" && hasEnvVars !== false) {
    return { all: ["build", "demo"], anyOf: ["config", "live"] };
  }
  return { all: ["build", "demo"], anyOf: [] };
}

/** True when a manifest declares at least one env var (hard dossiers need `config` or `live` then). */
export function manifestHasEnvVars(manifest) {
  return Array.isArray(manifest?.envVars) && manifest.envVars.length > 0;
}

const HASH_EXCLUDED_MANIFEST_KEYS = new Set(["lastVerified", "verificationStatus"]);
// Steers how the model wires the dossier in (routes, env handling, error
// paths), so an accepted pass covers it like the shipped files.
const INSTRUCTIONS_FILE = "instructions.md";
const EVIDENCE_KEYS = new Set(["id", "date", "commit", "contentHash", "levels", "runUrl", "notes"]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/;
const CONTENT_HASH_RE = /^sha256:[0-9a-f]{64}$/;

/** @param {string} root repository root */
export function evidenceRecordPath(root, id) {
  return join(root, "data", "dossiers", "_evidence", `${id}.json`);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function updateWithText(hash, label, content) {
  if (content === null) {
    hash.update(`${label}\nmissing\n`);
    return;
  }
  const normalized = content.replace(/\r\n/g, "\n");
  hash.update(`${label}\n${normalized.length}\n${normalized}\n`);
}

/**
 * Content hash of one dossier. Key order, formatting and CRLF/LF checkouts do
 * not change the hash; any manifest value, `instructions.md` or shipped file
 * byte change does.
 *
 * @param {Record<string, unknown>} manifest parsed manifest.json
 * @param {(relativePath: string) => string | null} readFile file text below the dossier directory, or null when missing
 */
export function computeDossierContentHash(manifest, readFile) {
  const hash = createHash("sha256");
  const hashed = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => !HASH_EXCLUDED_MANIFEST_KEYS.has(key)),
  );
  const manifestText = canonicalJson(hashed);
  hash.update(`manifest\n${manifestText.length}\n${manifestText}\n`);
  updateWithText(hash, "instructions", readFile(INSTRUCTIONS_FILE));
  const paths = (Array.isArray(manifest.files) ? manifest.files : [])
    .map((file) => (file && typeof file === "object" ? file.path : undefined))
    .filter((path) => typeof path === "string")
    .sort();
  for (const path of paths) {
    updateWithText(hash, `file\n${path}`, readFile(path));
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Hash a dossier directory on disk. */
export function computeDossierContentHashFromDir(dossierDir, manifest) {
  return computeDossierContentHash(manifest, (relativePath) => {
    const filePath = join(dossierDir, relativePath);
    return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  });
}

/**
 * Read `_evidence/<id>.json`. Returns `{ record: null }` when absent and
 * `{ error }` when the file is not valid JSON.
 */
export function readEvidenceRecord(root, id) {
  const path = evidenceRecordPath(root, id);
  if (!existsSync(path)) return { record: null };
  try {
    return { record: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return { record: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Structural checks for one evidence record. Content-hash equality is checked
 * separately because a mismatch means "changed after verification", not a
 * malformed record.
 *
 * @param {unknown} record
 * @param {{ id: string, dossierClass: "hard" | "soft", lastVerified: unknown, hasEnvVars?: boolean }} dossier
 *   `hasEnvVars` defaults to true, the strict requirement for a hard dossier
 * @returns {string[]} problems, empty when the record is well-formed
 */
export function validateEvidenceRecord(record, { id, dossierClass, lastVerified, hasEnvVars = true }) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return ["bevisposten är inget JSON-objekt"];
  }
  const problems = [];
  for (const key of Object.keys(record)) {
    if (!EVIDENCE_KEYS.has(key)) problems.push(`okänt fält "${key}"`);
  }
  if (record.id !== id) problems.push(`id ska vara "${id}"`);
  if (typeof record.date !== "string" || !ISO_DATE_RE.test(record.date)) {
    problems.push("date ska vara YYYY-MM-DD");
  } else if (record.date !== lastVerified) {
    problems.push(`date (${record.date}) ska vara samma som manifestets lastVerified (${String(lastVerified)})`);
  }
  if (typeof record.commit !== "string" || !COMMIT_RE.test(record.commit)) {
    problems.push("commit ska vara en git-SHA (7-40 hexadecimala tecken)");
  }
  if (typeof record.contentHash !== "string" || !CONTENT_HASH_RE.test(record.contentHash)) {
    problems.push("contentHash ska vara sha256:<64 hex>");
  }
  const levels = record.levels;
  if (
    !Array.isArray(levels) ||
    levels.some((level) => !EVIDENCE_LEVELS.includes(level)) ||
    new Set(levels).size !== levels.length
  ) {
    problems.push(`levels ska vara unika värden ur ${EVIDENCE_LEVELS.join(", ")}`);
  } else {
    const required = requiredEvidenceLevels({ dossierClass, hasEnvVars });
    const missing = required.all.filter((level) => !levels.includes(level));
    if (required.anyOf.length > 0 && !required.anyOf.some((level) => levels.includes(level))) {
      missing.push(required.anyOf.join(" eller "));
    }
    if (missing.length > 0) problems.push(`levels saknar ${missing.join(", ")} för en ${dossierClass}-dossier`);
  }
  if (typeof record.runUrl !== "string" || !/^https:\/\/\S+$/.test(record.runUrl)) {
    problems.push("runUrl ska vara en https-länk till provet");
  }
  if (record.notes !== undefined && typeof record.notes !== "string") {
    problems.push("notes ska vara text");
  }
  return problems;
}

/**
 * The `dossiers:validate-all` evidence gate. Errors block: an omitted
 * `verificationStatus`, and `accepted` without a readable, well-formed record.
 * A content-hash mismatch on a well-formed record only warns, so an ordinary
 * PR stays green; the scheduled freshness check counts it as
 * changed-after-verification.
 *
 * @param {Array<{ id: string, class: "hard" | "soft", dir: string, manifest: Record<string, unknown> }>} rows schema-valid dossiers
 * @param {string} root repository root
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function checkDossierEvidence(rows, root) {
  const errors = [];
  const warnings = [];
  for (const row of rows) {
    const label = `${row.class}/${row.id}`;
    const status = row.manifest.verificationStatus;
    if (status === undefined) {
      errors.push(`${label}: verificationStatus saknas (sätt "unverified" tills ett prov har en bevispost)`);
      continue;
    }
    if (status !== "accepted") continue;
    const { record, error } = readEvidenceRecord(root, row.id);
    if (error) {
      errors.push(`${label}: _evidence/${row.id}.json är ogiltig JSON — ${error}`);
      continue;
    }
    if (!record) {
      errors.push(`${label}: "accepted" kräver data/dossiers/_evidence/${row.id}.json från ett faktiskt prov`);
      continue;
    }
    const problems = validateEvidenceRecord(record, {
      id: row.id,
      dossierClass: row.class,
      lastVerified: row.manifest.lastVerified,
      hasEnvVars: manifestHasEnvVars(row.manifest),
    });
    if (problems.length > 0) {
      errors.push(`${label}: bevisposten — ${problems.join("; ")}`);
      continue;
    }
    if (record.contentHash !== computeDossierContentHashFromDir(row.dir, row.manifest)) {
      warnings.push(
        `${label}: ändrad efter provet (contentHash skiljer sig) — gör om provet eller sätt "unverified"`,
      );
    }
  }
  return { errors, warnings };
}

const DAY_MS = 24 * 60 * 60 * 1000;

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
 * Pure policy evaluation for `dossiers:check-freshness` and `/admin/byggblock`
 * (config/dossier-verification-policy.json).
 *
 * `evidence` is the parsed `_evidence/<id>.json` record (null when absent) and
 * `contentHash` the dossier's current hash; both only matter for `accepted`.
 * `hasEnvVars` (default true) says whether a hard dossier needs `config` or
 * `live` (`requiredEvidenceLevels`).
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

/**
 * Input to `evaluateVerificationFreshness`: every manifest with its evidence
 * record and today's content hash.
 *
 * @param {string} root repository root
 */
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
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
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

/**
 * Acceptance matrix = every dossier that ships files (hard AND soft). Soft
 * dossiers with verbatim/rewritable component files rot the same way hard
 * ones do when an upstream package bumps a major (maplibre-map, 2026-08-05),
 * so they get the same keyless install+typecheck+build lane. File-less
 * dossiers (instructions-only) have nothing to build and are skipped.
 *
 * @param {string} root repository root
 */
export function acceptanceCatalog(root) {
  const entries = [];
  for (const dossierClass of ["hard", "soft"]) {
    const directory = resolve(root, "data", "dossiers", dossierClass);
    if (!existsSync(directory)) throw new Error(`Missing dossier class: ${dossierClass}`);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
      const manifestPath = join(directory, entry.name, "manifest.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (manifest.id !== entry.name) {
        throw new Error(`Manifest id mismatch: ${dossierClass}/${entry.name}`);
      }
      if (!Array.isArray(manifest.files) || manifest.files.length === 0) continue;
      if (!/^[a-z0-9][a-z0-9-]*$/.test(entry.name)) throw new Error(`Invalid dossier id: ${entry.name}`);
      entries.push({ id: entry.name, class: dossierClass });
    }
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  if (entries.length === 0) throw new Error("No dossiers with files found");
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error("Duplicate dossier ids");
  return entries;
}

/**
 * Blocken i liveprovet (`scripts/dossiers/provider-live.mjs`), i fast ordning,
 * med namnen på de hemligheter varje provsteg får. Bara namn, inga värden.
 */
export const PROVIDER_LIVE_SECRETS = Object.freeze({
  "stripe-checkout": Object.freeze(["STRIPE_SECRET_KEY", "STRIPE_TEST_PRICE_ID"]),
  "resend-contact-form": Object.freeze(["RESEND_API_KEY", "EMAIL_FROM", "CONTACT_EMAIL_TO"]),
  "calcom-booking": Object.freeze(["NEXT_PUBLIC_CALCOM_LINK"]),
  "visitor-counter": Object.freeze(["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]),
});

export const PROVIDER_LIVE_DOSSIERS = Object.freeze(Object.keys(PROVIDER_LIVE_SECRETS));
