/**
 * Dossier registry — disk-backed, mtime-cached.
 *
 * Layout:
 *   data/dossiers/hard/<id>/manifest.json   (+ instructions.md, components/...)
 *   data/dossiers/soft/<id>/manifest.json   (+ instructions.md, components/...)
 *
 * No central master.json, no embeddings, no scaffold-recommendations.
 * The registry walks the two folders directly. mtime-cache makes hot-reload
 * cheap in dev; production reads happen once per server boot.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  dossierIsInstructionOnly,
  dossierRequiresF3,
  type DossierClass,
  type DossierEntry,
} from "./types";
import { validateDossierManifest } from "./validate-manifest";
import {
  findDivergentDossierOutputPathConflicts,
  resolveDossierFilePath,
  type DossierOutputPathConflict,
} from "./output-path";

const ROOT = resolve(process.cwd(), "data", "dossiers");
const CLASSES: readonly DossierClass[] = ["hard", "soft"] as const;

interface Cache<T> {
  mtimeMs: number;
  value: T;
}

const _entryCache = new Map<string, Cache<DossierEntry>>();
const _instrCache = new Map<string, Cache<string>>();
const _fileCache = new Map<string, Cache<string>>();
let _listCache: { signature: string; entries: DossierEntry[] } | null = null;

function dirMtime(p: string): number {
  if (!existsSync(p)) return 0;
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function fileMtime(p: string): number | null {
  if (!existsSync(p)) return null;
  try {
    return statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

function listIds(klass: DossierClass): string[] {
  const dir = join(ROOT, klass);
  if (!existsSync(dir)) return [];
  try {
    // Sort explicitly: readdirSync returns filesystem-dependent order, which
    // makes downstream selection non-deterministic when two dossiers share a
    // capability and neither has defaultForCapability=true. select.ts sorts
    // again before picking, but buildCapabilityBulletList and any future
    // first-wins consumer relies on this layer being stable across machines.
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function loadEntry(klass: DossierClass, id: string): DossierEntry | null {
  const manifestPath = join(ROOT, klass, id, "manifest.json");
  const mtime = fileMtime(manifestPath);
  if (mtime === null) return null;
  const cacheKey = `${klass}/${id}`;
  const cached = _entryCache.get(cacheKey);
  if (cached && cached.mtimeMs === mtime) return cached.value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
  } catch (err) {
    console.warn(
      `[dossiers] invalid JSON in ${klass}/${id}/manifest.json — dossier excluded from pool. Error: ${
        err instanceof Error ? err.message : err
      }`,
    );
    return null;
  }
  // Fas 2·D: strict AJV validation. Dossiers that don't match
  // `docs/schemas/strict/dossier.schema.json` are REJECTED rather than
  // silently loaded with safe defaults. A malformed manifest can't sneak
  // into the prompt-injection pool anymore.
  const result = validateDossierManifest(parsed, { expectedId: id, class: klass });
  if (!result.valid) {
    console.warn(
      `[dossiers] ${klass}/${id}/manifest.json failed schema validation — dossier excluded from pool:\n  - ${result.errors.join(
        "\n  - ",
      )}`,
    );
    return null;
  }
  const data = result.data;
  const entry: DossierEntry = {
    class: klass,
    id,
    label: data.label,
    capability: data.capability,
    providers: data.providers,
    codeFidelity: data.codeFidelity,
    complexity: data.complexity,
    defaultForCapability: data.defaultForCapability === true,
    relevanceKeywords: data.relevanceKeywords,
    summary: data.summary,
    summarySv: data.summarySv,
    envVars: data.envVars,
    configInputs: data.configInputs,
    providerSetup: data.providerSetup,
    dependencies: data.dependencies,
    files: data.files,
    exposes: data.exposes,
    lastVerified: data.lastVerified,
    verificationStatus: data.verificationStatus,
    sourceRepoUrl: data.sourceRepoUrl,
    notes: data.notes,
    promptInstructionMode: data.promptInstructionMode,
    demoDescription: data.demoDescription,
  };
  _entryCache.set(cacheKey, { mtimeMs: mtime, value: entry });
  return entry;
}

/**
 * Returns all dossiers across hard/ + soft/. Cheap to call. The signature
 * combines directory mtimes (catches add/remove) with each manifest's mtime
 * (catches in-place edits) so the list invalidates when any manifest is
 * touched in dev — without needing a process restart.
 */
export function getAllDossiers(): DossierEntry[] {
  const dirSig = `${dirMtime(ROOT)}:${dirMtime(join(ROOT, "hard"))}:${dirMtime(join(ROOT, "soft"))}`;
  const manifestParts: string[] = [];
  for (const klass of CLASSES) {
    for (const id of listIds(klass)) {
      const m = fileMtime(join(ROOT, klass, id, "manifest.json"));
      if (m !== null) manifestParts.push(`${klass}/${id}=${m}`);
    }
  }
  const signature = `${dirSig}|${manifestParts.sort().join(",")}`;
  if (_listCache && _listCache.signature === signature) return _listCache.entries;
  const out: DossierEntry[] = [];
  for (const klass of CLASSES) {
    for (const id of listIds(klass)) {
      const entry = loadEntry(klass, id);
      if (entry) out.push(entry);
    }
  }
  _listCache = { signature, entries: out };
  return out;
}

/**
 * Diagnose output identities that dossiers from different capabilities could
 * claim together. Same-capability siblings are mutually exclusive at
 * selection time; exact-path byte-identical helpers are safe to share.
 */
export function findDossierPoolOutputConflicts(
  dossiers: readonly DossierEntry[],
  readFile: (
    klass: DossierClass,
    id: string,
    sourcePath: string,
  ) => string | null = getDossierFileContent,
): DossierOutputPathConflict[] {
  const claims = dossiers.flatMap((dossier) =>
    (dossier.files ?? []).map((file) => ({
      dossierId: dossier.id,
      capability: dossier.capability,
      sourcePath: file.path,
      content: readFile(dossier.class, dossier.id, file.path),
    })),
  );
  return findDivergentDossierOutputPathConflicts(claims).filter(
    (conflict) => new Set(conflict.claims.map((claim) => claim.capability.toLowerCase())).size > 1,
  );
}

export type DossierProviderResolutionStatus = "dossierless" | "unique" | "ambiguous";

export interface DossierProviderResolution {
  provider: string;
  status: DossierProviderResolutionStatus;
  dossierIds: string[];
  capabilities: string[];
  dossiers: DossierEntry[];
}

function normalizeProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

/** Sorted projection of the provider identities explicitly owned by manifests. */
export function getDossierProviderCatalog(
  dossiers: readonly DossierEntry[] = getAllDossiers(),
): string[] {
  const providers = new Set<string>();
  for (const dossier of dossiers) {
    for (const provider of dossier.providers ?? []) {
      const normalized = normalizeProvider(provider);
      if (normalized) providers.add(normalized);
    }
  }
  return [...providers].sort();
}

/**
 * Resolve provider ownership using only `manifest.providers` — never ids,
 * capabilities, npm dependencies, or integration categories.
 */
export function resolveDossierProvider(
  provider: string,
  dossiers: readonly DossierEntry[] = getAllDossiers(),
): DossierProviderResolution {
  const normalized = normalizeProvider(provider);
  const matches = normalized
    ? dossiers
        .filter((dossier) =>
          (dossier.providers ?? []).some(
            (candidate) => normalizeProvider(candidate) === normalized,
          ),
        )
        .sort((a, b) => a.id.localeCompare(b.id))
    : [];

  return {
    provider: normalized,
    status: matches.length === 0 ? "dossierless" : matches.length === 1 ? "unique" : "ambiguous",
    dossierIds: matches.map((dossier) => dossier.id),
    capabilities: [...new Set(matches.map((dossier) => dossier.capability))].sort(),
    dossiers: matches,
  };
}

export function getDossierById(id: string): DossierEntry | null {
  return getAllDossiers().find((d) => d.id === id) ?? null;
}

export function getDossiersByCapability(capability: string): DossierEntry[] {
  const cap = capability.toLowerCase();
  return getAllDossiers().filter((d) => d.capability.toLowerCase() === cap);
}

/**
 * Swedish, user-facing names for capability ids — the manifest `label` of the
 * capability's default dossier ("newsletter-subscribe" → "Nyhetsbrev —
 * Mailchimp"). Lets a status surface name a deferred integration without a
 * second, hand-maintained translation table drifting from the manifests.
 * Falls back to the raw id when no dossier claims the capability.
 */
export function describeCapabilityLabels(capabilities: readonly string[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const raw of capabilities) {
    if (typeof raw !== "string") continue;
    const capability = raw.trim().toLowerCase();
    if (capability.length === 0 || seen.has(capability)) continue;
    seen.add(capability);
    const candidates = getDossiersByCapability(capability);
    const preferred = candidates.find((d) => d.defaultForCapability) ?? candidates[0];
    labels.push(preferred?.label ?? capability);
  }
  return labels;
}

/** Read instructions.md for a dossier; mtime-cached. Returns "" if missing. */
export function getDossierInstructions(klass: DossierClass, id: string): string {
  const path = join(ROOT, klass, id, "instructions.md");
  const mtime = fileMtime(path);
  if (mtime === null) return "";
  const key = `${klass}/${id}`;
  const cached = _instrCache.get(key);
  if (cached && cached.mtimeMs === mtime) return cached.value;
  const text = readFileSync(path, "utf-8");
  _instrCache.set(key, { mtimeMs: mtime, value: text });
  return text;
}

/**
 * Read a canonical file inside a dossier directory; mtime-cached. Returns null
 * if it is missing or violates the shared portable path/output contract.
 */
export function getDossierFileContent(
  klass: DossierClass,
  id: string,
  relPath: string,
): string | null {
  let sourcePath: string;
  try {
    sourcePath = resolveDossierFilePath(relPath).sourcePath;
  } catch {
    return null;
  }
  const dir = resolve(ROOT, klass, id);
  const path = resolve(dir, ...sourcePath.split("/"));
  if (path !== dir && !path.startsWith(dir + (process.platform === "win32" ? "\\" : "/"))) {
    return null;
  }
  const mtime = fileMtime(path);
  if (mtime === null) return null;
  const key = `${klass}/${id}/${sourcePath}`;
  const cached = _fileCache.get(key);
  if (cached && cached.mtimeMs === mtime) return cached.value;
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return null;
  }
  _fileCache.set(key, { mtimeMs: mtime, value: text });
  return text;
}

export interface DossierExposesInfo {
  dossierId: string;
  klass: DossierClass;
  capability: string;
  importPath: string;
}

/**
 * Returns dossier info if `importPath` matches any dossier's `exposes[].import`.
 * Used by cross-file-import-checker to identify stubs for dossier-exposed paths
 * and attach observability metadata instead of silently creating generic stubs.
 */
export function getDossierExposesByImportPath(importPath: string): DossierExposesInfo | null {
  for (const dossier of getAllDossiers()) {
    for (const expose of dossier.exposes ?? []) {
      if (expose.import === importPath) {
        return {
          dossierId: dossier.id,
          klass: dossier.class,
          capability: dossier.capability,
          importPath: expose.import,
        };
      }
    }
  }
  return null;
}

/**
 * Capabilities whose (real) dossier requires F3 — i.e. carries a build-enforced
 * env secret OR ships server-file wiring (see {@link dossierRequiresF3}).
 * Data-driven: the F2/F3 boundary is read from each dossier's own contract,
 * not a hardcoded capability list. Today every match comes from the
 * server-file rule: no shipped dossier has a build-enforced key. The current
 * set is the "Build/server-required dossiers" column in
 * `docs/generated/capabilities.generated.md`. Design also defers the policy
 * residual in `f2-mute.ts`; ask `getF2MutedIntegrationCapabilities()` for
 * "is this capability deferred in Design?". Cheap — `getAllDossiers()` is cached.
 */
export function getF3RequiredCapabilities(): Set<string> {
  const caps = new Set<string>();
  for (const d of getAllDossiers()) {
    if (dossierRequiresF3(d)) caps.add(d.capability);
  }
  return caps;
}

/**
 * Capabilities where EVERY dossier is instruction-only (see
 * {@link dossierIsInstructionOnly}). One sibling with a file, env var or
 * dependency is enough to keep the capability out: then something concrete can
 * be lost, and the follow-up floor must keep protecting it. Today this
 * resolves to `{interactive-game, video-embed}`. Cheap — `getAllDossiers()`
 * is cached.
 */
export function getInstructionOnlyCapabilities(): Set<string> {
  const allInstructionOnly = new Map<string, boolean>();
  for (const d of getAllDossiers()) {
    const capability = d.capability.toLowerCase();
    allInstructionOnly.set(
      capability,
      (allInstructionOnly.get(capability) ?? true) && dossierIsInstructionOnly(d),
    );
  }
  const caps = new Set<string>();
  for (const [capability, instructionOnly] of allInstructionOnly) {
    if (instructionOnly) caps.add(capability);
  }
  return caps;
}

/** Build the {capability → [ids]} map. Used for backoffice listing. */
export function getCapabilityMap(): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const d of getAllDossiers()) {
    (map[d.capability] ??= []).push(d.id);
  }
  for (const cap of Object.keys(map)) map[cap].sort();
  return map;
}

/** Test helper / hot-reload — clear all caches. */
export function clearDossierRegistryCache(): void {
  _entryCache.clear();
  _instrCache.clear();
  _fileCache.clear();
  _listCache = null;
}

/**
 * Shared-path helper exposed for tests. Returns true when `relPath` satisfies
 * the same portable and reserved-output policy as runtime reads.
 */
export function isSafeDossierPath(klass: DossierClass, id: string, relPath: string): boolean {
  let sourcePath: string;
  try {
    sourcePath = resolveDossierFilePath(relPath).sourcePath;
  } catch {
    return false;
  }
  const dir = resolve(ROOT, klass, id);
  const path = resolve(dir, ...sourcePath.split("/"));
  const rel = path.slice(dir.length);
  return path.startsWith(dir) && (rel === "" || rel.startsWith("\\") || rel.startsWith("/"));
}
