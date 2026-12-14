import { createHash } from "node:crypto";

/**
 * JSON with object keys sorted at every level, so the same content always
 * gives the same text. The same rule as the build receipt's `canonical`
 * (`src/lib/db/services/build-request.ts`), except that keys are ordered by
 * code point rather than `localeCompare`: these digests are stored and
 * compared across server instances, and code-point order does not depend on
 * the runtime's locale data. Array order is kept: it carries meaning.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}

/** sha256 (hex) of the canonical JSON: the digest of a basis, a facts snapshot or a capacity report. */
export function preparationDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
