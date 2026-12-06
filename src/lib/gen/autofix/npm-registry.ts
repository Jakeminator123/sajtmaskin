/**
 * Tunn klient mot npmjs-registry för att slå upp giltiga paket-versioner.
 *
 * Bakgrund: `KNOWN_PACKAGES` i `dep-completer.ts` pinnar paket-versioner för
 * genererad kod, och modellen skriver egna intervall i `package.json`. Båda kan
 * peka på en version som aldrig publicerats (eller ett paket som inte finns).
 * Den här filen ger autofix-pipelinen ett sätt att kontrollera specen mot
 * npm-registret innan VM:en kör `npm install`.
 *
 * Egenskaper:
 * - Fil-baserad cache i `os.tmpdir()/sajtmaskin-npm-cache-v2/` med 24h TTL.
 *   Bara svar från registret cachas (metadata och 404). Timeout, nätfel och
 *   andra statuskoder cachas aldrig, så en enstaka timeout stänger inte av
 *   kontrollen. Skrivs bästa-möjligen — om disken är full swallowas felet.
 * - Begäran-timeout 1.5s.
 * - Headers: `application/vnd.npm.install-v1+json` ger en MYCKET mindre
 *   payload än standard-svaret (bara dist-tags + versions, inget readme).
 *
 * Säkerhet: gör ENDAST GET mot `https://registry.npmjs.org` och cache:ar
 * paket-namn lokalt. Ingen autentisering, inga side effects på npm.
 */

import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxSatisfying, validRange } from "semver";

const REGISTRY_URL = "https://registry.npmjs.org";
// v2: entries carry dist-tags and an explicit 404 marker. v1 entries stored a
// network failure as an empty version list, which read as "cannot decide".
const CACHE_DIR = join(tmpdir(), "sajtmaskin-npm-cache-v2");
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 1500;

/** npm dist-tag names (`next`, `canary`, `beta`). Never a semver range. */
const DIST_TAG_RE = /^[a-z][a-z0-9._-]*$/i;

export interface RegistryPackageMeta {
  /** `dist-tags.latest`, or null when the registry has none. */
  latest: string | null;
  /** Every published version, pre-releases included. */
  versions: string[];
  distTags: Record<string, string>;
}

/**
 * - `found`: the registry returned the package document.
 * - `not-found`: the registry answered 404; the package does not exist publicly.
 * - `unavailable`: timeout, network error or another status; nothing is known.
 */
export type RegistryLookup =
  | { status: "found"; meta: RegistryPackageMeta }
  | { status: "not-found" }
  | { status: "unavailable" };

type CacheableLookup = Exclude<RegistryLookup, { status: "unavailable" }>;

interface CachedEntry {
  fetchedAt: number;
  lookup: CacheableLookup;
}

function cacheFileFor(pkg: string): string {
  return join(CACHE_DIR, `${encodeURIComponent(pkg)}.json`);
}

async function readCache(pkg: string): Promise<CacheableLookup | null> {
  try {
    const raw = await fs.readFile(cacheFileFor(pkg), "utf8");
    const parsed = JSON.parse(raw) as CachedEntry;
    if (Date.now() - parsed.fetchedAt < CACHE_TTL_MS && parsed.lookup) return parsed.lookup;
  } catch {
    // Cache miss or corrupt entry — fetch fresh.
  }
  return null;
}

async function writeCache(pkg: string, lookup: CacheableLookup): Promise<void> {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const entry: CachedEntry = { fetchedAt: Date.now(), lookup };
    await fs.writeFile(cacheFileFor(pkg), JSON.stringify(entry));
  } catch {
    // Best-effort; do not fail the pipeline because cache could not write.
  }
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

async function fetchPackageMeta(pkg: string): Promise<RegistryLookup> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const url = `${REGISTRY_URL}/${pkg.replace(/\//g, "%2F")}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: "application/vnd.npm.install-v1+json" },
    });
    if (res.status === 404) return { status: "not-found" };
    if (!res.ok) return { status: "unavailable" };
    const doc = (await res.json()) as {
      "dist-tags"?: unknown;
      versions?: Record<string, unknown>;
    };
    const distTags = stringRecord(doc["dist-tags"]);
    const versions = doc.versions && typeof doc.versions === "object" ? Object.keys(doc.versions) : [];
    return { status: "found", meta: { latest: distTags.latest ?? null, versions, distTags } };
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

/** Registry document for `pkg`. Only registry answers are cached (24 h). */
export async function lookupRegistryPackage(pkg: string): Promise<RegistryLookup> {
  const cached = await readCache(pkg);
  if (cached) return cached;
  const fresh = await fetchPackageMeta(pkg);
  if (fresh.status !== "unavailable") await writeCache(pkg, fresh);
  return fresh;
}

/** True for a semver range or a dist-tag name: specs npm resolves from the registry. */
export function isRegistryVersionSpec(spec: string): boolean {
  const trimmed = spec.trim();
  return validRange(trimmed, { loose: true }) !== null || DIST_TAG_RE.test(trimmed);
}

/**
 * True when `npm install` can resolve `spec` from the package's published
 * versions:
 *
 * - a semver range must match at least one published version (`maxSatisfying`),
 *   so `^2.999.999` fails when only 2.0.0 and 2.1.0 exist and `^0.9.0` fails
 *   for a package that stops at 0.4.x;
 * - `*` and `""` resolve to `dist-tags.latest`, like npm does;
 * - a bare dist-tag (`next`, `canary`) must exist on the package;
 * - `latest` is false on purpose: the caller replaces the floating placeholder
 *   with a fixed range so the manifest stays reproducible;
 * - anything else (`github:`, `git+…`, `http(s):` tarballs, `file:`, `link:`,
 *   `workspace:`, `npm:` aliases) is not a registry version and is false.
 */
export function isVersionSpecValid(spec: string, meta: RegistryPackageMeta): boolean {
  const trimmed = spec.trim();
  if (trimmed.toLowerCase() === "latest") return false;
  const range = validRange(trimmed, { loose: true });
  if (range === null) {
    return DIST_TAG_RE.test(trimmed) && Object.hasOwn(meta.distTags, trimmed);
  }
  if (range === "*" && meta.latest) return true;
  return maxSatisfying(meta.versions, range, { loose: true }) !== null;
}
