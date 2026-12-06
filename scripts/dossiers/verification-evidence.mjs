/**
 * Acceptance evidence bound to a dossier's content.
 *
 * `verificationStatus: "accepted"` requires a record in
 * `data/dossiers/_evidence/<id>.json`, written only after a real acceptance pass
 * (docs/contracts/dossier-system.md § Re-verification and acceptance evidence).
 * The record stores a sha256 over the manifest (without `lastVerified` and
 * `verificationStatus`) and every `files[]` entry, so a later code change makes
 * the evidence visibly out of date instead of letting the date cover new code.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Evidence levels a pass can prove: keyless build, honest demo path, live provider flow. */
export const EVIDENCE_LEVELS = Object.freeze(["build", "demo", "live"]);

const HASH_EXCLUDED_MANIFEST_KEYS = new Set(["lastVerified", "verificationStatus"]);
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

/**
 * Content hash of one dossier. Key order, formatting and CRLF/LF checkouts do
 * not change the hash; any manifest value or shipped file byte change does.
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
  const paths = (Array.isArray(manifest.files) ? manifest.files : [])
    .map((file) => (file && typeof file === "object" ? file.path : undefined))
    .filter((path) => typeof path === "string")
    .sort();
  for (const path of paths) {
    const content = readFile(path);
    if (content === null) {
      hash.update(`file\n${path}\nmissing\n`);
      continue;
    }
    const normalized = content.replace(/\r\n/g, "\n");
    hash.update(`file\n${path}\n${normalized.length}\n${normalized}\n`);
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
 * @param {{ id: string, dossierClass: "hard" | "soft", lastVerified: unknown }} dossier
 * @returns {string[]} problems, empty when the record is well-formed
 */
export function validateEvidenceRecord(record, { id, dossierClass, lastVerified }) {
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
    const required = dossierClass === "hard" ? EVIDENCE_LEVELS : ["build", "demo"];
    const missing = required.filter((level) => !levels.includes(level));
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
