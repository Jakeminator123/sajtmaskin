/**
 * shadcn's registry directory
 * ===========================
 *
 * The official list of community registries (`registries.json`, about 650
 * namespaces and 187 000 items on 2026-12-09): name, description, item count
 * and health. Alina's `search_registries` searches it so she knows what exists
 * beyond the registries Sajtmaskin has switched on.
 *
 * Boundaries:
 * - One fixed address. Nothing from a customer, the model or the directory
 *   itself decides what the server fetches; item templates and homepages in
 *   the directory are dropped on parse and never requested.
 * - Read-only metadata. Only registries in `config/community-registries.json`
 *   can be searched for blocks, read or built from; a directory hit is
 *   information, never an installation path.
 * - Descriptions are written by each registry's owner: third-party text that
 *   the caller must mark as such.
 *
 * Server-side, no model call, cached per instance.
 */
import { contentTokens, scoreText } from "@/lib/shadcn/registry-search";

/** The only address the directory is read from. */
export const REGISTRY_DIRECTORY_URL = "https://ui.shadcn.com/r/registries.json";

const FETCH_TIMEOUT_MS = 12_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** The file was 526 kB on 2026-12-09; anything far above that is not the directory. */
const MAX_PAYLOAD_CHARS = 8 * 1024 * 1024;
const MAX_ENTRIES = 5_000;
const DESCRIPTION_MAX_CHARS = 300;

/** shadcn's namespace rule: letters, digits, hyphens and underscores after `@`. */
export const REGISTRY_NAMESPACE_PATTERN = /^@[a-z0-9][a-z0-9_-]{0,63}$/u;

export type RegistryDirectoryHealth = "healthy" | "degraded" | "observing" | "unavailable" | "unknown";

const HEALTH = new Set<RegistryDirectoryHealth>(["healthy", "degraded", "observing", "unavailable"]);

export interface RegistryDirectoryEntry {
  name: string;
  description: string;
  itemCount: number | null;
  health: RegistryDirectoryHealth;
  /** shadcn's own ranking, used as tie-break. */
  rank: number;
}

export interface RegistryDirectory {
  entries: RegistryDirectoryEntry[];
  totalItems: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function flatText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Keep name, description, item count, health and rank. Hidden and malformed
 * entries drop out; URLs are not kept, so nothing downstream can fetch them.
 */
export function parseRegistryDirectory(payload: unknown): RegistryDirectory {
  if (!Array.isArray(payload)) throw new Error("registries.json is not an array");
  const seen = new Set<string>();
  const entries: RegistryDirectoryEntry[] = [];
  let totalItems = 0;
  for (const raw of payload.slice(0, MAX_ENTRIES)) {
    const entry = record(raw);
    const name = typeof entry?.name === "string" ? entry.name.trim().toLowerCase() : "";
    if (!entry || !REGISTRY_NAMESPACE_PATTERN.test(name) || seen.has(name)) continue;
    const health = record(entry.health);
    if (health?.hidden === true) continue;
    const ranking = record(entry.ranking);
    const count = finite(ranking?.itemCount);
    const itemCount = count !== null && count >= 0 ? Math.floor(count) : null;
    const status = typeof health?.status === "string" ? health.status : "";
    seen.add(name);
    totalItems += itemCount ?? 0;
    entries.push({
      name,
      description: flatText(entry.description, DESCRIPTION_MAX_CHARS),
      itemCount,
      health: HEALTH.has(status as RegistryDirectoryHealth) ? status as RegistryDirectoryHealth : "unknown",
      rank: finite(ranking?.score) ?? 0,
    });
  }
  if (entries.length === 0) throw new Error("registries.json has no usable entries");
  return { entries, totalItems };
}

export interface RegistryDirectoryHit extends RegistryDirectoryEntry {
  /** Switched on in Sajtmaskin for this environment (blocks can be searched and built from). */
  enabled: boolean;
}

/**
 * Rank registries by the query's words in their name and description.
 * Registries that are down drop out; equal scores go to the healthier and
 * better-ranked registry.
 */
export function searchRegistryDirectory(
  entries: readonly RegistryDirectoryEntry[],
  query: string,
  options: { limit: number; enabled: ReadonlySet<string> },
): RegistryDirectoryHit[] {
  const words = contentTokens(query);
  // "cards" also finds "card"; not "class" or "status".
  const tokens = [...new Set([...words, ...words.flatMap((word) =>
    /^[a-z]{3,}s$/u.test(word) && !/(?:ss|is|us|as|os)$/u.test(word) ? [word.slice(0, -1)] : [])])];
  if (!tokens.length) return [];
  const healthOrder = (health: RegistryDirectoryHealth) => health === "healthy" ? 0 : health === "unavailable" ? 2 : 1;
  return entries
    .filter((entry) => entry.health !== "unavailable")
    .map((entry) => ({
      entry,
      score: scoreText(`${entry.name.slice(1).replace(/[-_]/gu, " ")} ${entry.name} ${entry.description}`, tokens),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) =>
      b.score - a.score ||
      healthOrder(a.entry.health) - healthOrder(b.entry.health) ||
      b.entry.rank - a.entry.rank ||
      a.entry.name.localeCompare(b.entry.name))
    .slice(0, Math.max(0, options.limit))
    .map(({ entry }) => ({ ...entry, enabled: options.enabled.has(entry.name) }));
}

let cached: { fetchedAt: number; directory: RegistryDirectory } | null = null;
let inFlight: Promise<RegistryDirectory> | null = null;

async function fetchDirectory(): Promise<RegistryDirectory> {
  const response = await fetch(REGISTRY_DIRECTORY_URL, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`registries.json HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_PAYLOAD_CHARS) throw new Error("registries.json is too large");
  return parseRegistryDirectory(JSON.parse(text) as unknown);
}

/** The directory, cached for six hours per server instance. Throws when it cannot be read. */
export async function getRegistryDirectory(): Promise<RegistryDirectory> {
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.directory;
  inFlight ??= fetchDirectory()
    .then((directory) => {
      cached = { fetchedAt: Date.now(), directory };
      return directory;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Test helper. */
export function clearRegistryDirectoryCache(): void {
  cached = null;
  inFlight = null;
}
