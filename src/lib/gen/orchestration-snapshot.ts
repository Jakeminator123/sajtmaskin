/**
 * K-019: persist a small, sanitized orchestration record on the chat after each
 * successful version save so follow-up prompts can recover tier/contract/strategy
 * signals without duplicating the full optimized prompt.
 */
import { normalizeStoredBuildSpec } from "@/lib/gen/build-spec/normalize-stored";
import type { BuildSpecQualityTarget } from "./build-spec";
import { customerIntentSchema } from "@/lib/builder/customer-intent";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { filterProvidersForRemovedCapabilities } from "./capability-removal";
import { getDossierById, getInstructionOnlyCapabilities } from "./dossiers/registry";
import { normalizeCapabilityId } from "./dossiers/select";
import { PROMPT_WRAPPER_HEADINGS, wrapWithSection } from "./prompt-wrapper-contract";
import { readSuggestedPages } from "./route-plan/page-suggestions";
import {
  normalizePlanIntegrationContract,
  type PlanIntegrationContract,
} from "./plan/schema";

const SENSITIVE_KEY_SUBSTR = /pass|secret|token|auth|cookie|credential|apikey|api_key/i;
const SAFE_KEY_ALLOWLIST = new Set(["contractAuthProvider"]);
const MAX_STRING = 12_000;
const MAX_DEPTH = 8;
const MAX_KEYS = 80;
const PROTECTED_TOP_LEVEL_KEYS = [
  "variantId",
  "variantTemplateId",
  "scaffoldId",
  "lineageHash",
  "versionId",
  "chatId",
  "variantSelection",
] as const;
const PROTECTED_TOP_LEVEL_KEY_SET = new Set<string>(PROTECTED_TOP_LEVEL_KEYS as readonly string[]);

/**
 * Capability-signaler som styr Byggblock-status ("Planerad"), den durable
 * borttagnings-tombstonen och F3-godkännanden.
 *
 * De ligger sent i stream-metan — efter `buildSpec`, `briefSummary` och
 * kontraktsarrayerna — och nyckelbudgeten nedan delas över all nästling. På en
 * realistisk körning tog budgeten slut inne i de stora payloadsen, loopen
 * `break`:ade tyst, och signalerna nådde aldrig databasen: Byggblock tappade
 * "Planerad" (observerat i prod 2026-07-27) och en borttagen integration kunde
 * återuppstå eftersom tombstonen försvann. Skyddas därför utanför budgeten,
 * begränsade som string-arrayer.
 */
const PROTECTED_CAPABILITY_SIGNAL_KEYS = [
  "mutedCapabilities",
  "mutedDossierIds",
  "removedCapabilities",
  "readdedCapabilities",
  "fileEvidenceCapabilities",
  "fileEvidenceDossierIds",
  "requestedCapabilities",
  "selectedDossierIds",
  "removedDossierIds",
  "f3ApprovedCapabilities",
  "f3ApprovedProviders",
] as const;
const MAX_PROTECTED_ARRAY_LEN = 40;

function sanitizeProtectedIntegrationContracts(value: unknown): PlanIntegrationContract[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .slice(0, MAX_PROTECTED_ARRAY_LEN)
    .map(normalizePlanIntegrationContract)
    .filter((entry): entry is PlanIntegrationContract => Boolean(entry))
    .map((entry) => ({
      ...entry,
      ...(entry.providerKey ? { providerKey: truncateString(entry.providerKey) } : {}),
      ...(entry.dossierCapability
        ? { dossierCapability: truncateString(entry.dossierCapability) }
        : {}),
      provider: truncateString(entry.provider),
      name: truncateString(entry.name),
      reason: truncateString(entry.reason),
      envVars: (entry.envVars ?? []).slice(0, MAX_PROTECTED_ARRAY_LEN).map(truncateString),
    }));
}

export function readProviderContractsFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): PlanIntegrationContract[] {
  return sanitizeProtectedIntegrationContracts(snapshot?.contractIntegrations) ?? [];
}

function truncateString(s: string): string {
  if (s.length <= MAX_STRING) return s;
  return `${s.slice(0, MAX_STRING)}…`;
}

/**
 * Returnerar en begränsad string-array, eller `null` när värdet inte är en
 * array — då får den vanliga budgetstyrda loopen hantera det i stället.
 */
function sanitizeProtectedStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .slice(0, MAX_PROTECTED_ARRAY_LEN)
    .map(truncateString);
}

export function sanitizeOrchestrationSnapshotForStorage(
  input: Record<string, unknown>,
  depth = 0,
  keyCount = { n: 0 },
): Record<string, unknown> {
  if (depth > MAX_DEPTH || keyCount.n > MAX_KEYS) return {};
  const out: Record<string, unknown> = {};
  // Keep stable top-level identity fields even when large nested payloads
  // (for example buildSpec/integrations) consume the key budget.
  const capabilitySignalsWritten = new Set<string>();
  if (depth === 0) {
    if ("customerIntent" in input) {
      const intent = customerIntentSchema.safeParse(input.customerIntent);
      out.customerIntent = intent.success ? intent.data : null;
      out.customerIntentVersionId = intent.success && typeof input.customerIntentVersionId === "string"
        ? truncateString(input.customerIntentVersionId)
        : null;
    }
    for (const key of PROTECTED_TOP_LEVEL_KEYS) {
      if (!(key in input)) continue;
      const value = input[key];
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        out[key] = value;
      } else if (
        key === "variantSelection" &&
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        out[key] = sanitizeOrchestrationSnapshotForStorage(
          value as Record<string, unknown>,
          depth + 1,
          keyCount,
        );
      }
    }
    for (const key of PROTECTED_CAPABILITY_SIGNAL_KEYS) {
      if (!(key in input)) continue;
      const list = sanitizeProtectedStringArray(input[key]);
      if (!list) continue;
      out[key] = list;
      capabilitySignalsWritten.add(key);
    }
    if ("contractIntegrations" in input) {
      const contracts = sanitizeProtectedIntegrationContracts(input.contractIntegrations);
      if (contracts) out.contractIntegrations = contracts;
    }
    // The first build's suggested pages sit late in the stream meta, after the
    // large payloads; protect them from the shared key budget, like the signals above.
    if ("suggestedPages" in input) {
      const pages = readSuggestedPages(input.suggestedPages).map((page) => ({
        ...page,
        name: truncateString(page.name),
        summary: truncateString(page.summary),
      }));
      if (pages.length > 0) out.suggestedPages = pages;
    }
  }
  if (keyCount.n > MAX_KEYS) return out;
  for (const [k, v] of Object.entries(input)) {
    // Per-run block decisions live in version telemetry. The continuity snapshot caps arrays.
    if (depth === 0 && (k === "dynamicContextPruning" || k === "customerIntent" || k === "customerIntentVersionId")) continue;
    if (depth === 0 && PROTECTED_TOP_LEVEL_KEY_SET.has(k)) continue;
    if (depth === 0 && (capabilitySignalsWritten.has(k) || k === "contractIntegrations" || k === "suggestedPages")) continue;
    if (keyCount.n > MAX_KEYS) break;
    if (!SAFE_KEY_ALLOWLIST.has(k) && SENSITIVE_KEY_SUBSTR.test(k)) continue;
    keyCount.n += 1;
    if (v === null || typeof v === "boolean" || typeof v === "number") {
      out[k] = v;
      continue;
    }
    if (typeof v === "string") {
      out[k] = truncateString(v);
      continue;
    }
    if (Array.isArray(v)) {
      const maxLen = 40;
      const slice = v.slice(0, maxLen).map((item) => {
        if (item === null || typeof item === "boolean" || typeof item === "number") return item;
        if (typeof item === "string") return truncateString(item);
        if (typeof item === "object" && item !== null && depth < MAX_DEPTH - 1) {
          return sanitizeOrchestrationSnapshotForStorage(
            item as Record<string, unknown>,
            depth + 1,
            keyCount,
          );
        }
        return "[omitted]";
      });
      out[k] = slice;
      continue;
    }
    if (typeof v === "object" && v !== null) {
      out[k] = sanitizeOrchestrationSnapshotForStorage(
        v as Record<string, unknown>,
        depth + 1,
        keyCount,
      );
    }
  }
  return out;
}

export function buildPersistedOrchestrationSnapshot(params: {
  streamMeta: Record<string, unknown>;
  versionId: string;
  chatId: string;
  buildIntent?: string | null;
}): Record<string, unknown> {
  const base = sanitizeOrchestrationSnapshotForStorage({
    ...params.streamMeta,
    customerIntentVersionId: params.versionId,
    lastVersionId: params.versionId,
    lastChatId: params.chatId,
    buildIntent: params.buildIntent ?? null,
    capturedAt: new Date().toISOString(),
  });
  return base;
}

function isPlainObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizeCapabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Shallow merge: new finalize wins on key collision; keeps prior keys
 * omitted from latest stream (K-019).
 *
 * Guards against last-write-wins race: if `previous.capturedAt` is
 * newer than `next.capturedAt`, the merge is skipped and `previous`
 * is returned unchanged — a stale finalize must not overwrite a
 * newer snapshot (e.g. repair finishing after a new follow-up).
 */
export function mergePersistedOrchestrationSnapshots(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const base =
    previous && typeof previous === "object" && !Array.isArray(previous) ? { ...previous } : {};

  const prevTime = typeof base.capturedAt === "string" ? Date.parse(base.capturedAt) : 0;
  const nextTime = typeof next.capturedAt === "string" ? Date.parse(next.capturedAt) : 0;
  if (prevTime && nextTime && prevTime > nextTime) {
    return base;
  }

  const merged = { ...base, ...next };
  // An imported-repo baseline is a write-once record of the exact initialized
  // revision. Follow-up finalizers shallow-merge their current orchestration
  // state into this snapshot, but must never turn that moving state into a new
  // "baseline" (or let an accidental stream-meta key replace history).
  if (isPlainObjectRecord(base.importedRepoBaseline)) {
    merged.importedRepoBaseline = base.importedRepoBaseline;
  }
  // Protect stable identity fields from null-overwrites in later finalize
  // passes that lost these values during sanitization.
  if (typeof base.variantId === "string" && next.variantId === null) {
    merged.variantId = base.variantId;
  }
  const templateDecision = isPlainObjectRecord(next.variantSelection)
    ? next.variantSelection.templateDecision
    : null;
  // An evaluated redesign may deliberately clear the previous template.
  const abstained = isPlainObjectRecord(templateDecision) && templateDecision.status === "abstained";
  if (typeof base.variantTemplateId === "string" && next.variantTemplateId === null && !abstained) {
    merged.variantTemplateId = base.variantTemplateId;
  }
  if (typeof base.scaffoldId === "string" && next.scaffoldId === null) {
    merged.scaffoldId = base.scaffoldId;
  }
  const prevBuildSpec = base.buildSpec;
  const nextBuildSpec = next.buildSpec;
  if (isPlainObjectRecord(prevBuildSpec) && isPlainObjectRecord(nextBuildSpec)) {
    merged.buildSpec = { ...prevBuildSpec, ...nextBuildSpec };
  }
  // Durable capability-removal tombstone (resurrection fix). `removedCapabilities`
  // is round-scoped (recomputed from each prompt), and the shallow `{...base,
  // ...next}` above let a later neutral round's empty list wipe an earlier
  // removal — after which `buildFollowUpContract` saw an empty floor with no
  // explicit-removal tombstone and re-inherited the removed capability from the
  // persisted brief (the resurrection). Accumulate the mark as a durable
  // set-union so removal survives neutral rounds, and clear a capability ONLY
  // when the current round EXPLICITLY re-added it (`readdedCapabilities`, e.g.
  // "lägg tillbaka Stripe"). The derived floor (`requestedCapabilities`) must
  // NOT clear it: the floor can carry a capability back in from brief,
  // file-evidence, an F3-approval or inference, which would silently resurrect a
  // removed integration at F2→F3 or when file evidence reappears (Codex P1 +
  // coach review on #494). Written only when a capability-signal KEY exists on
  // either side. Note: production stream-meta always carries the keys (as []),
  // so in practice this runs on every follow-up merge — harmless, since every
  // consumer gates on `length > 0`, and an empty tombstone never suppresses.
  const hasCapabilitySignal =
    "removedCapabilities" in base || "removedCapabilities" in next || "readdedCapabilities" in next;
  if (hasCapabilitySignal) {
    const readded = new Set(normalizeCapabilityList(next.readdedCapabilities));
    const unioned = new Set([
      ...normalizeCapabilityList(base.removedCapabilities),
      ...normalizeCapabilityList(next.removedCapabilities),
    ]);
    merged.removedCapabilities = Array.from(unioned).filter(
      (capability) => !readded.has(capability),
    );
    if (
      "removedDossierIds" in base ||
      "removedDossierIds" in next ||
      readded.size > 0
    ) {
      const unionedIds = new Set([
        ...normalizeCapabilityList(base.removedDossierIds),
        ...normalizeCapabilityList(next.removedDossierIds),
      ]);
      merged.removedDossierIds = Array.from(unionedIds).filter((dossierId) => {
        const capability = getDossierById(dossierId)?.capability.trim().toLowerCase();
        // Unknown historical ids are retained here so the strict promotion
        // reader can hold them for review. Only a known id whose canonical
        // capability was explicitly re-added is safe to clear.
        return !capability || !readded.has(capability);
      });
    }
  }
  // Deferred integrations (spår 01 steg 3) accumulate the same way, for the
  // same reason: the mute is round-scoped, so a plain "gör rubriken större"
  // round would blank the list and the Byggblock panel would silently forget
  // the newsletter the user asked for two rounds ago. A capability leaves the
  // list when it is actually delivered (`fileEvidenceCapabilities` — the F3
  // build wired it in) or when the user removes it (the durable tombstone).
  if ("mutedCapabilities" in base || "mutedCapabilities" in next) {
    const delivered = new Set([
      ...normalizeCapabilityList(next.fileEvidenceCapabilities),
      ...normalizeCapabilityList(merged.removedCapabilities),
    ]);
    const unionedMuted = new Set([
      ...normalizeCapabilityList(base.mutedCapabilities),
      ...normalizeCapabilityList(next.mutedCapabilities),
    ]);
    merged.mutedCapabilities = Array.from(unionedMuted).filter(
      (capability) => !delivered.has(capability),
    );
  }
  // Provider-specific companion to mutedCapabilities. Selection ids are
  // accumulated across ordinary F2 tweaks, then leave the pending set only
  // once the final persisted version has exact dossier file evidence or the
  // user removed them. `selectedDossierIds` is intent, not delivery proof: a
  // failed/incomplete F3 round may select supabase-auth without persisting its
  // files. A newly selected sibling replaces the older sibling for the same
  // capability ("byt Clerk mot Supabase"); selection permits only one
  // dossier per capability, so retaining both would make F3 build two
  // competing providers.
  if ("mutedDossierIds" in base || "mutedDossierIds" in next) {
    const deliveredOrRemoved = new Set([
      ...normalizeCapabilityList(next.fileEvidenceDossierIds),
      ...normalizeCapabilityList(merged.removedDossierIds),
    ]);
    // Den durabla capability-tombstonen måste städa här också, precis som den
    // gör för `mutedCapabilities` ovan. Tar användaren bort en capability INNAN
    // några filer hunnit byggas finns inget `removedDossierIds` att filtrera
    // på, så id:t skulle överleva borttagningen — och när capability:n läggs
    // tillbaka läser `resolvePendingIntegrationDossiers` det gamla id:t och
    // bygger tyst just det syskon användaren nyss tog bort, i stället för
    // capability-defaulten.
    const removedCapabilitySet = new Set(normalizeCapabilityList(merged.removedCapabilities));
    const nextMutedIds = normalizeCapabilityList(next.mutedDossierIds);
    const replacedCapabilities = new Set(
      nextMutedIds
        .map((dossierId) => getDossierById(dossierId)?.capability.toLowerCase())
        .filter((capability): capability is string => Boolean(capability)),
    );
    const retainedBaseIds = normalizeCapabilityList(base.mutedDossierIds).filter((dossierId) => {
      const capability = getDossierById(dossierId)?.capability.toLowerCase();
      return !capability || !replacedCapabilities.has(capability);
    });
    const unionedMutedIds = new Set([...retainedBaseIds, ...nextMutedIds]);
    merged.mutedDossierIds = Array.from(unionedMutedIds).filter((dossierId) => {
      if (deliveredOrRemoved.has(dossierId)) return false;
      const capability = getDossierById(dossierId)?.capability.toLowerCase();
      return !capability || !removedCapabilitySet.has(capability);
    });
  }
  return merged;
}

/** Snapshot key holding the deferred ("Planerad") integration capabilities. */
export const MUTED_CAPABILITIES_SNAPSHOT_KEY = "mutedCapabilities";
export const MUTED_DOSSIER_IDS_SNAPSHOT_KEY = "mutedDossierIds";
export const REMOVED_CAPABILITIES_SNAPSHOT_KEY = "removedCapabilities";

export type PromotionRemovalScope = {
  removedCapabilities: string[];
  removedDossierIds: string[];
};

/**
 * Strict promotion-boundary reader for durable removal tombstones. Older
 * snapshots legitimately omit both keys, but a PRESENT malformed key may not
 * be downgraded to an empty removal set: that would let a stale integration
 * pass the final promotion guard.
 */
export function readPromotionRemovalScopeFromSnapshot(
  snapshot: unknown,
): PromotionRemovalScope | null {
  if (snapshot === null || snapshot === undefined) {
    return { removedCapabilities: [], removedDossierIds: [] };
  }
  if (typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const record = snapshot as Record<string, unknown>;
  const readStrict = (key: "removedCapabilities" | "removedDossierIds") => {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return [];
    const value = record[key];
    if (
      !Array.isArray(value) ||
      value.some((entry) => typeof entry !== "string" || entry.trim().length === 0)
    ) {
      return null;
    }
    return Array.from(
      new Set(
        value
          .map((entry) => (entry as string).trim().toLowerCase())
          .filter(Boolean),
      ),
    );
  };
  const removedCapabilities = readStrict("removedCapabilities");
  const removedDossierIds = readStrict("removedDossierIds");
  if (!removedCapabilities || !removedDossierIds) return null;
  const removedCapabilitySet = new Set(removedCapabilities);
  for (const dossierId of removedDossierIds) {
    const dossier = getDossierById(dossierId);
    if (!dossier || !removedCapabilitySet.has(dossier.capability.trim().toLowerCase())) {
      return null;
    }
  }
  return { removedCapabilities, removedDossierIds };
}

/**
 * Durable capability-removal tombstone on the chat snapshot.
 * Same source `buildFollowUpContract` / muted-capability readers use.
 * Does not rewrite `requestedCapabilities` — callers subtract this set.
 */
export function readRemovedCapabilitiesFromSnapshot(
  snapshot: unknown,
): string[] {
  if (!snapshot || typeof snapshot !== "object") return [];
  return readStringArraySnapshotKey(
    snapshot as Record<string, unknown>,
    REMOVED_CAPABILITIES_SNAPSHOT_KEY,
  );
}

/**
 * Deferred integration capabilities persisted on the snapshot — capabilities
 * the user asked for that the design stage did not wire in. Read by the
 * Byggblock overview so they show up with the shared `planned` wording
 * (`describeDossierStatus`) instead of vanishing with the mute. Always
 * tombstone-filtered.
 */
export function readMutedCapabilitiesFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): string[] {
  const removed = new Set(readRemovedCapabilitiesFromSnapshot(snapshot));
  return readStringArraySnapshotKey(snapshot, MUTED_CAPABILITIES_SNAPSHOT_KEY).filter(
    (capability) => !removed.has(capability),
  );
}

/** Exact provider-specific dossiers deferred by F2, tombstone-filtered. */
export function readMutedDossierIdsFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): string[] {
  const removed = new Set(readStringArraySnapshotKey(snapshot, "removedDossierIds"));
  return readStringArraySnapshotKey(snapshot, MUTED_DOSSIER_IDS_SNAPSHOT_KEY).filter(
    (dossierId) => !removed.has(dossierId),
  );
}

// ── F3 approved integrations (durable approval) ───────────────────────────

/**
 * Snapshot keys for the DURABLE F3 approval record (review round 2, fix 5).
 * Written by the stream route when a confirmed "Godkänn förslag" round maps
 * approved providers → dossier capabilities; read by `buildFollowUpContract`
 * so the F3 capability-scope treats an earlier approval as "approved" even
 * when that round's build ended incomplete (no file evidence yet) — without
 * this, approve → build-incomplete → next round drops the capability again
 * (loop). Keys survive finalize because `mergePersistedOrchestrationSnapshots`
 * keeps prior keys the stream meta does not carry.
 */
export const F3_APPROVED_CAPABILITIES_SNAPSHOT_KEY = "f3ApprovedCapabilities";
export const F3_APPROVED_PROVIDERS_SNAPSHOT_KEY = "f3ApprovedProviders";

function readStringArraySnapshotKey(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
): string[] {
  if (!snapshot || typeof snapshot !== "object") return [];
  const value = snapshot[key];
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Durable F3 approval record persisted on the orchestration snapshot —
 * ALWAYS subtracted by the durable removal tombstone (`removedCapabilities`),
 * in BOTH dimensions, at the single read owner (Codex P1 ×2 on #497):
 * - capabilities: a stale approval must not re-open the F3 explicit scope for
 *   a removed capability (callers union these into dossier scopes directly,
 *   e.g. `chat-message-stream-post.ts` before `buildFollowUpContract` runs).
 * - providers: a stale approved provider ("stripe") maps back to its dossier
 *   capability in the approval-build path and would rebuild the removed
 *   integration even with the capability id filtered.
 * The tombstone is only cleared by an explicit re-add
 * (`mergePersistedOrchestrationSnapshots`), after which approvals flow again.
 */
export function readF3ApprovedFromSnapshot(snapshot: Record<string, unknown> | null | undefined): {
  capabilities: string[];
  providers: string[];
} {
  const removed = readRemovedCapabilitiesFromSnapshot(snapshot);
  const capabilities = readStringArraySnapshotKey(snapshot, F3_APPROVED_CAPABILITIES_SNAPSHOT_KEY);
  const providers = readStringArraySnapshotKey(snapshot, F3_APPROVED_PROVIDERS_SNAPSHOT_KEY);
  if (removed.length === 0) {
    return { capabilities, providers };
  }
  const removedSet = new Set(removed);
  return {
    capabilities: capabilities.filter((capability) => !removedSet.has(capability)),
    providers: filterProvidersForRemovedCapabilities(
      providers,
      removed,
      readProviderContractsFromSnapshot(snapshot),
    ),
  };
}

// ── Delta-brief helpers ───────────────────────────────────────────────────

export interface BriefSummarySnapshot {
  projectTitle?: string;
  brandName?: string;
  styleKeywords?: string[];
  toneKeywords?: string[];
  qualityBar?: string;
  motionLevel?: string;
  /** Primary CTA from the init brief (M#818-1 — persisted since day one, but never rehydrated before). */
  primaryCTA?: string;
  /** Seasonal/campaign hints from the init brief (M#818-1). */
  seasonalHints?: string[];
  colorPalette?: {
    primary?: string;
    secondary?: string;
    accent?: string;
    background?: string;
    text?: string;
  };
  typography?: {
    headings?: string;
    body?: string;
  };
  requestedCapabilities?: string[];
  domainProfile?: { domain?: string; industry?: string };
}

export function extractBriefSummaryFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): BriefSummarySnapshot | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const bs = snapshot.briefSummary;
  if (!bs || typeof bs !== "object") return null;
  const s = bs as Record<string, unknown>;
  const rawDomainProfile = s.domainProfile;
  const rawColorPalette = s.colorPalette;
  const rawTypography = s.typography;
  const domainProfile =
    rawDomainProfile && typeof rawDomainProfile === "object"
      ? (() => {
          const d = rawDomainProfile as Record<string, unknown>;
          const domain = typeof d.domain === "string" ? d.domain : undefined;
          const industry = typeof d.industry === "string" ? d.industry : undefined;
          return domain || industry ? { domain, industry } : undefined;
        })()
      : undefined;
  const colorPalette =
    rawColorPalette && typeof rawColorPalette === "object"
      ? (() => {
          const p = rawColorPalette as Record<string, unknown>;
          const primary = typeof p.primary === "string" ? p.primary : undefined;
          const secondary = typeof p.secondary === "string" ? p.secondary : undefined;
          const accent = typeof p.accent === "string" ? p.accent : undefined;
          const background = typeof p.background === "string" ? p.background : undefined;
          const text = typeof p.text === "string" ? p.text : undefined;
          return primary || secondary || accent || background || text
            ? { primary, secondary, accent, background, text }
            : undefined;
        })()
      : undefined;
  const typography =
    rawTypography && typeof rawTypography === "object"
      ? (() => {
          const t = rawTypography as Record<string, unknown>;
          const headings = typeof t.headings === "string" ? t.headings : undefined;
          const body = typeof t.body === "string" ? t.body : undefined;
          return headings || body ? { headings, body } : undefined;
        })()
      : undefined;
  const has =
    typeof s.projectTitle === "string" ||
    typeof s.brandName === "string" ||
    typeof s.qualityBar === "string" ||
    typeof s.motionLevel === "string" ||
    typeof s.primaryCTA === "string" ||
    (Array.isArray(s.styleKeywords) && s.styleKeywords.length > 0) ||
    (Array.isArray(s.toneKeywords) && s.toneKeywords.length > 0) ||
    (Array.isArray(s.seasonalHints) && s.seasonalHints.length > 0) ||
    Boolean(colorPalette) ||
    Boolean(typography) ||
    (Array.isArray(s.requestedCapabilities) && s.requestedCapabilities.length > 0) ||
    Boolean(domainProfile);
  if (!has) return null;
  return {
    projectTitle: typeof s.projectTitle === "string" ? s.projectTitle : undefined,
    brandName: typeof s.brandName === "string" ? s.brandName : undefined,
    styleKeywords: Array.isArray(s.styleKeywords) ? (s.styleKeywords as string[]) : undefined,
    toneKeywords: Array.isArray(s.toneKeywords) ? (s.toneKeywords as string[]) : undefined,
    qualityBar: typeof s.qualityBar === "string" ? s.qualityBar : undefined,
    motionLevel: typeof s.motionLevel === "string" ? s.motionLevel : undefined,
    primaryCTA: typeof s.primaryCTA === "string" ? s.primaryCTA : undefined,
    seasonalHints: Array.isArray(s.seasonalHints) ? (s.seasonalHints as string[]) : undefined,
    colorPalette,
    typography,
    requestedCapabilities: Array.isArray(s.requestedCapabilities)
      ? (s.requestedCapabilities as string[])
      : undefined,
    domainProfile,
  };
}

/**
 * Build a minimal brief object from snapshot for follow-ups so capability-
 * driven dossier selection (and any other consumer that reads
 * `brief.requestedCapabilities` / `brief.domainProfile`) keeps working
 * after the first generation.
 *
 * Returns `null` if the snapshot does not have a usable briefSummary.
 *
 * Bug A1+A2 (2026-04-21 LLM-flow audit): without this, every follow-up
 * gets `brief: null` → `selectDossiersForRequest` returns zero dossiers
 * → integrations the user asked for in the init prompt are silently
 * dropped on every follow-up.
 */
export function buildFollowUpBriefFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const summary = extractBriefSummaryFromSnapshot(snapshot);
  if (!summary) return null;
  const out: Record<string, unknown> = {};
  // A saved brief can nominate a dossier again even when the floor drops it.
  // Reuse durable capabilities only, and respect explicit removals in old briefs.
  const excludedCapabilities = new Set([
    ...getInstructionOnlyCapabilities(),
    ...readRemovedCapabilitiesFromSnapshot(snapshot).map(normalizeCapabilityId),
  ]);
  const requestedCapabilities = (summary.requestedCapabilities ?? []).filter(
    (capability) =>
      typeof capability === "string" && !excludedCapabilities.has(normalizeCapabilityId(capability)),
  );
  if (requestedCapabilities.length > 0) out.requestedCapabilities = requestedCapabilities;
  // 2026-04-22 follow-up audit: snapshot sparar `domainProfile` som object
  // `{ domain, industry }` (se `extractBriefSummary` i
  // `own-engine-build-session.ts`), men `system-prompt/` deklarerar
  // `brief.domainProfile?: string` och kör `str(brief?.domainProfile)` —
  // vilket returnerade tom sträng för object-formen, så follow-up-LLM:n
  // tappade det domain-override från init som init-brief faktiskt bar.
  // `guidance-resolvers.resolveGuidanceBlocks` förväntar också ett string-
  // domänvärde (`briefDomainProfile as DomainProfile`). Rehydrera som
  // slug-sträng så samma domain-signal lever över init→follow-up.
  if (summary.domainProfile?.domain) {
    out.domainProfile = summary.domainProfile.domain;
  }
  if (summary.projectTitle) out.projectTitle = summary.projectTitle;
  if (summary.brandName) out.brandName = summary.brandName;
  // Bug 07#3 (2026-04-22 audit): snapshot bevarar style/tone i briefSummary
  // (flat shape: styleKeywords + toneKeywords), men utan rehydrering under
  // de nycklar consumers läser (`brief.visualDirection.styleKeywords`,
  // `brief.toneAndVoice`) tappade follow-ups hela art direction — init hade
  // starkare designkontext än follow-up fast snapshot bar kontinuiteten.
  if (summary.styleKeywords && summary.styleKeywords.length > 0) {
    out.visualDirection = { styleKeywords: summary.styleKeywords };
  }
  if (summary.colorPalette || summary.typography) {
    const currentVisual =
      out.visualDirection && typeof out.visualDirection === "object"
        ? (out.visualDirection as Record<string, unknown>)
        : {};
    out.visualDirection = {
      ...currentVisual,
      ...(summary.colorPalette ? { colorPalette: summary.colorPalette } : {}),
      ...(summary.typography ? { typography: summary.typography } : {}),
    };
  }
  if (summary.toneKeywords && summary.toneKeywords.length > 0) {
    out.toneAndVoice = summary.toneKeywords;
  }
  if (summary.qualityBar) out.qualityBar = summary.qualityBar;
  if (summary.motionLevel) out.motionLevel = summary.motionLevel;
  // M#818-1 (818-svärm 2026-07-02): the snapshot persisted `primaryCTA` from
  // day one but never rehydrated it, and `seasonalHints` was never persisted —
  // so follow-ups silently lost the init brief's primary CTA and seasonal/
  // campaign signals. Map back under the exact keys system-prompt consumers
  // read (`brief.primaryCallToAction`, `brief.seasonalHints`). Note: brief
  // `pages[]` is deliberately NOT snapshotted/rehydrated — follow-up IA comes
  // from the base version's files via the route freeze (fresher truth).
  if (summary.primaryCTA) out.primaryCallToAction = summary.primaryCTA;
  if (summary.seasonalHints && summary.seasonalHints.length > 0) {
    out.seasonalHints = summary.seasonalHints;
  }
  // Returning an empty object is worse than null — downstream guards
  // expect either a populated brief or no brief at all.
  if (Object.keys(out).length === 0) return null;
  return out;
}

// ── Follow-up contract (5-1) ───────────────────────────────────────────────

/**
 * Quality targets a follow-up may inherit. Kept in sync with
 * {@link BuildSpecQualityTarget} via `satisfies` so a future change to the
 * union fails to compile here instead of silently widening this allowlist.
 */
const FOLLOW_UP_QUALITY_TARGETS = [
  "standard",
  "premium",
] as const satisfies readonly BuildSpecQualityTarget[];

/**
 * Område 5 / 5-1: the inherited and frozen signals a follow-up reuses are
 * today scattered across loose `OrchestrationInput` fields (snapshot brief,
 * persisted scaffold/variant ids, existing routes, prior quality target).
 * `FollowUpContract` collects them into one explicit, readable object so the
 * later activities (5-2..5-7) have a single thing to validate against.
 *
 * It adds **no new signal source** — every field is a consolidation of a value
 * that already flows into `buildFollowUpOrchestrationInput`. 5-1 was purely
 * additive (orchestrate did not read it); 5-3 makes `orchestrate` read it as
 * the active source to enforce the scaffold/variant/route freeze on neutral
 * follow-ups (clear-redesign exempt).
 */
export interface FollowUpContract {
  /** Base version the follow-up edits build on (snapshot `lastVersionId`). */
  baseVersionId: string | null;
  /**
   * Deterministic snapshot-derived brief (the rehydrated init design context),
   * or null when the snapshot has no usable `briefSummary`. This always
   * reflects the persisted base — even for a clear-redesign follow-up whose
   * active brief is a fresh delta — so the base lineage stays inspectable.
   */
  snapshotBrief: Record<string, unknown> | null;
  /** Frozen scaffold id carried across the follow-up (persisted id, else snapshot). */
  scaffoldId: string | null;
  /** Prior accepted intent, when recorded; missing legacy metadata is not inferred. */
  buildIntent?: BuildIntent | null;
  /** Frozen scaffold variant id carried across the follow-up (persisted id, else snapshot). */
  variantId: string | null;
  /** Frozen routes from the base version (existing route + deferred-shell paths). */
  routePlan: {
    existingRoutePaths: string[];
    existingShellRoutePaths: string[];
  };
  /** Capability floor inherited from the base version: the snapshot's merged
   * top-level `requestedCapabilities` (brief + inferred-bridge + prior floor),
   * with the briefSummary subset as fallback for older snapshots. */
  capabilities: string[];
  /** Typed durable provider decisions inherited by both plan and codegen. */
  inheritedProviderContracts?: PlanIntegrationContract[];
  /**
   * Dossier capabilities the user EXPLICITLY approved in an earlier F3
   * suggestion round (durable across rounds/refresh — persisted on the
   * snapshot by the approval round). The F3 capability-scope counts these as
   * "approved" input so an approved-but-not-yet-built integration is not
   * dropped on the next build round. Optional so pre-existing contract
   * fixtures keep compiling; `buildFollowUpContract` always sets it.
   */
  f3ApprovedCapabilities?: string[];
  /** Provider keys persisted by earlier F3 approval rounds. */
  f3ApprovedProviders?: string[];
  /** Durable capability-removal tombstones inherited from the snapshot. */
  removedCapabilities?: string[];
  /** Quality target inherited from the prior accepted version, or null. */
  qualityTarget: BuildSpecQualityTarget | null;
  /** Active preview session id carried on the snapshot, or null. */
  previewSessionId: string | null;
}

export interface BuildFollowUpContractInput {
  snapshot: Record<string, unknown> | null | undefined;
  persistedScaffoldId?: string | null;
  persistedVariantId?: string | null;
  existingRoutePaths?: string[];
  existingShellRoutePaths?: string[];
  priorQualityTarget?: BuildSpecQualityTarget | null;
}

function readSnapshotString(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const value = snapshot[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function nonEmptyString(value: string | null | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function resolveContractQualityTarget(
  priorQualityTarget: BuildSpecQualityTarget | null | undefined,
  snapshot: Record<string, unknown> | null | undefined,
): BuildSpecQualityTarget | null {
  if (priorQualityTarget) return priorQualityTarget;
  const raw = normalizeStoredBuildSpec(snapshot?.buildSpec)?.qualityTarget;
  if (typeof raw === "string" && (FOLLOW_UP_QUALITY_TARGETS as readonly string[]).includes(raw)) {
    return raw as BuildSpecQualityTarget;
  }
  return null;
}

/**
 * Derive the {@link FollowUpContract} from values that already exist on the
 * follow-up path (persisted snapshot + persisted ids + existing routes +
 * prior quality target). Pure: no IO and no new inference. Returns a fully
 * populated contract with all-null / empty defaults for a missing or empty
 * snapshot, so callers never have to guard against a throw.
 */
export function buildFollowUpContract(input: BuildFollowUpContractInput): FollowUpContract {
  const { snapshot } = input;
  const snapshotBuildSpec = snapshot?.buildSpec;
  const priorBuildIntent = [
    snapshot?.buildIntent,
    snapshotBuildSpec && typeof snapshotBuildSpec === "object"
      ? (snapshotBuildSpec as Record<string, unknown>).buildIntent
      : null,
  ].find((value): value is BuildIntent =>
    value === "template" || value === "website" || value === "app",
  ) ?? null;
  const snapshotBrief = buildFollowUpBriefFromSnapshot(snapshot);
  // Capability floor source (BUG-SWARM rank 4): prefer the snapshot's top-level
  // `requestedCapabilities` — the merged floor orchestrate persisted from
  // `dossierRequestedCapabilities` (brief + inferred-bridge + prior floor), i.e.
  // the exact capability set the base version actually used. `briefSummary`
  // only carries the raw brief subset, so flooring on it would let an init-
  // inferred capability (e.g. a bridge-derived `analytics`) be silently dropped
  // on a follow-up that doesn't re-infer it — the very drop the floor (5-5)
  // exists to prevent. Fall back to the briefSummary subset for older snapshots.
  const topLevelRaw = (snapshot as Record<string, unknown> | null)?.requestedCapabilities;
  const mergedCapabilities = Array.isArray(topLevelRaw)
    ? topLevelRaw.filter((capability): capability is string => typeof capability === "string")
    : [];
  const briefCapabilities =
    snapshotBrief && Array.isArray(snapshotBrief.requestedCapabilities)
      ? (snapshotBrief.requestedCapabilities as unknown[]).filter(
          (capability): capability is string => typeof capability === "string",
        )
      : [];
  const hasExplicitRemoval =
    Array.isArray((snapshot as Record<string, unknown> | null)?.removedCapabilities) &&
    ((snapshot as Record<string, unknown>).removedCapabilities as unknown[]).length > 0;
  // Empty is authoritative only with an explicit-removal tombstone. Ordinary
  // F2 snapshots intentionally mute integrations at the top level and must
  // still inherit them from the brief when the user later enters F3.
  const inheritedFloor =
    Array.isArray(topLevelRaw) && (mergedCapabilities.length > 0 || hasExplicitRemoval)
      ? mergedCapabilities
      : briefCapabilities;
  // Durable-removal override (Codex P1 + coach review on #494): a capability in
  // the persisted removal tombstone stays OUT of the effective capabilities even
  // when the floor or brief carries it back — otherwise entering F3 (where the
  // F2 integration-mute lifts and the brief re-populates the floor) or a
  // reappearing file-evidence capability would silently resurrect a removed
  // integration. The tombstone is only cleared by an explicit current-round
  // re-add (`readdedCapabilities`, in `mergePersistedOrchestrationSnapshots`),
  // so once the user says "lägg tillbaka Stripe" the capability flows again.
  const removedTombstone = new Set(
    normalizeCapabilityList((snapshot as Record<string, unknown> | null)?.removedCapabilities),
  );
  const inheritedCapabilities = inheritedFloor.filter(
    (capability) => !removedTombstone.has(capability.trim().toLowerCase()),
  );
  return {
    baseVersionId: readSnapshotString(snapshot, "lastVersionId"),
    snapshotBrief,
    scaffoldId:
      nonEmptyString(input.persistedScaffoldId) ?? readSnapshotString(snapshot, "scaffoldId"),
    buildIntent: priorBuildIntent,
    variantId:
      nonEmptyString(input.persistedVariantId) ?? readSnapshotString(snapshot, "variantId"),
    // Defensive copies: never hand out a shared array reference, so future
    // enforcement code (5-3..5-6) cannot mutate the same arrays orchestrate
    // reads. Same values/semantics, fresh instances.
    routePlan: {
      existingRoutePaths: [...(input.existingRoutePaths ?? [])],
      existingShellRoutePaths: [...(input.existingShellRoutePaths ?? [])],
    },
    capabilities: [...inheritedCapabilities],
    inheritedProviderContracts: readProviderContractsFromSnapshot(snapshot),
    // `readF3ApprovedFromSnapshot` is the single owner of the durable-removal
    // subtraction for approvals (capabilities AND providers) — see its doc.
    // Every reader (this contract + the raw fallback in
    // chat-message-stream-post.ts) gets tombstone-filtered values.
    f3ApprovedCapabilities: readF3ApprovedFromSnapshot(snapshot).capabilities,
    f3ApprovedProviders: readF3ApprovedFromSnapshot(snapshot).providers,
    removedCapabilities: [...removedTombstone],
    qualityTarget: resolveContractQualityTarget(input.priorQualityTarget, snapshot),
    previewSessionId: readSnapshotString(snapshot, "previewSessionId"),
  };
}

export function formatPriorDesignContext(
  summary: BriefSummarySnapshot,
  options: { intent?: "clear-redesign" } = {},
): string {
  const lines = [
    options.intent === "clear-redesign"
      ? "Prior site context for orientation only (clear-redesign may replace the visual style unless the user explicitly keeps parts):"
      : "Prior design context (preserve aspects not contradicted by the change request):",
  ];
  if (summary.projectTitle) lines.push(`- Project: ${summary.projectTitle}`);
  if (summary.brandName) lines.push(`- Brand: ${summary.brandName}`);
  if (summary.styleKeywords?.length) lines.push(`- Style: ${summary.styleKeywords.join(", ")}`);
  if (summary.toneKeywords?.length) lines.push(`- Tone: ${summary.toneKeywords.join(", ")}`);
  if (summary.qualityBar) lines.push(`- Quality: ${summary.qualityBar}`);
  if (summary.motionLevel) lines.push(`- Motion: ${summary.motionLevel}`);
  return lines.join("\n");
}

// ── Continuity ────────────────────────────────────────────────────────────

export function prependOrchestrationContinuityToFollowUp(
  message: string,
  snapshot: Record<string, unknown> | null | undefined,
): string {
  if (!snapshot || typeof snapshot !== "object") return message;
  const tier = typeof snapshot.modelTier === "string" ? snapshot.modelTier : null;
  const strat = typeof snapshot.promptStrategy === "string" ? snapshot.promptStrategy : null;
  const scid = typeof snapshot.scaffoldId === "string" ? snapshot.scaffoldId : null;
  const lastV = typeof snapshot.lastVersionId === "string" ? snapshot.lastVersionId : null;
  const buildIntent = typeof snapshot.buildIntent === "string" ? snapshot.buildIntent : null;
  const buildSpec = normalizeStoredBuildSpec(snapshot.buildSpec);
  const lines: string[] = [];
  if (tier) lines.push(`- Previous model tier: ${tier}`);
  if (strat) lines.push(`- Previous prompt strategy: ${strat}`);
  if (scid) lines.push(`- Previous scaffold id: ${scid}`);
  if (buildIntent) lines.push(`- Previous build intent: ${buildIntent}`);
  if (lastV) lines.push(`- Last saved version id: ${lastV}`);
  if (typeof buildSpec?.changeScope === "string") {
    lines.push(`- Previous change scope: ${buildSpec.changeScope}`);
  }
  if (typeof buildSpec?.contextPolicy === "string") {
    lines.push(`- Previous context policy: ${buildSpec.contextPolicy}`);
  }
  if (typeof buildSpec?.stage === "string") {
    lines.push(`- Previous lifecycle stage: ${buildSpec.stage}`);
  }
  if (typeof buildSpec?.stylePack === "string") {
    lines.push(`- Previous style pack: ${buildSpec.stylePack}`);
  }
  const briefSummary =
    snapshot.briefSummary && typeof snapshot.briefSummary === "object"
      ? (snapshot.briefSummary as Record<string, unknown>)
      : null;
  if (briefSummary) {
    const parts: string[] = [];
    if (typeof briefSummary.projectTitle === "string") parts.push(briefSummary.projectTitle);
    if (
      typeof briefSummary.brandName === "string" &&
      briefSummary.brandName !== briefSummary.projectTitle
    ) {
      parts.push(`(${briefSummary.brandName})`);
    }
    if (Array.isArray(briefSummary.styleKeywords) && briefSummary.styleKeywords.length > 0) {
      parts.push(`style: ${(briefSummary.styleKeywords as string[]).slice(0, 4).join(", ")}`);
    }
    if (Array.isArray(briefSummary.toneKeywords) && briefSummary.toneKeywords.length > 0) {
      parts.push(`tone: ${(briefSummary.toneKeywords as string[]).slice(0, 3).join(", ")}`);
    }
    if (parts.length > 0) {
      lines.push(`- Original design intent: ${parts.join(" — ")}`);
    }
  }
  if (lines.length === 0) return message;
  return wrapWithSection({
    heading: PROMPT_WRAPPER_HEADINGS.continuity,
    introLines: [
      ...lines,
      "",
      "Apply the user's new request below. Do not discard previous work unless the user asks to.",
    ],
    divider: true,
    trailingBody: message,
  });
}
