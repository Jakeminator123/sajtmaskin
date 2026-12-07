/**
 * Shared string env parsing for feature flags (server + client bundles).
 * Keep this module free of Zod / server-only imports.
 */

/**
 * Strip surrounding quotes and whitespace that some deploy platforms
 * (Render, CI) inject into env values, e.g. `"sk-..."`.
 */
export function sanitizeEnvString(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let t = value.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1).trim();
  }
  return t || undefined;
}

const AFFIRMATIVE_ENV_VALUES = new Set(["1", "true", "yes", "y", "on"]);
const NEGATIVE_ENV_VALUES = new Set(["0", "false", "no", "n", "off"]);

/** True only for explicit affirmative tokens; `n`, `no`, `false`, empty → false. */
export function isAffirmativeEnvValue(value: string | undefined): boolean {
  const normalized = sanitizeEnvString(value)?.toLowerCase();
  return normalized ? AFFIRMATIVE_ENV_VALUES.has(normalized) : false;
}

/**
 * A feature flag read in four states, so a caller can warn about a value that
 * is neither on nor off (a typo) without changing what that value means: only
 * `on` enables. Case and surrounding quotes or spaces are ignored.
 */
export function parseEnvFlag(value: string | undefined): "on" | "off" | "unset" | "unknown" {
  const normalized = sanitizeEnvString(value)?.toLowerCase();
  if (!normalized) return "unset";
  if (AFFIRMATIVE_ENV_VALUES.has(normalized)) return "on";
  return NEGATIVE_ENV_VALUES.has(normalized) ? "off" : "unknown";
}
