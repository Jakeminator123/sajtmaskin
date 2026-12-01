import { getDossierById } from "./registry";
import { normalizeCapabilityId } from "./select";
import { dossierIsInstructionOnly, type DossierEntry } from "./types";

const PART_TYPE = "version-instruction-dossiers";

export function resolveInstructionDossierEntries(ids: unknown): DossierEntry[] {
  if (!Array.isArray(ids)) return [];
  const entries = new Map<string, DossierEntry>();
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const entry = getDossierById(id);
    if (entry && dossierIsInstructionOnly(entry)) entries.set(entry.id, entry);
  }
  return [...entries.values()];
}

/** Read the marker only from the assistant message linked to this version. */
export function readInstructionDossierIds(uiParts: unknown, versionId: string): string[] {
  if (!Array.isArray(uiParts)) return [];
  const part = uiParts.find(
    (part) => part?.type === PART_TYPE && part.versionId === versionId,
  );
  return resolveInstructionDossierEntries(part?.dossierIds).map((entry) => entry.id);
}

export function updateInstructionDossierIds(
  inheritedIds: readonly string[],
  selectedIds: unknown,
  removedCapabilities: unknown,
): string[] {
  const removed = new Set(
    Array.isArray(removedCapabilities)
      ? removedCapabilities.filter((value): value is string => typeof value === "string")
          .map(normalizeCapabilityId)
      : [],
  );
  const byCapability = new Map<string, string>();
  for (const entry of [
    ...resolveInstructionDossierEntries(inheritedIds),
    ...resolveInstructionDossierEntries(selectedIds),
  ]) {
    const capability = normalizeCapabilityId(entry.capability);
    if (!removed.has(capability)) byCapability.set(capability, entry.id);
  }
  return [...byCapability.values()];
}

export function buildInstructionDossierPart(
  versionId: string,
  activeIds: readonly string[],
): Record<string, unknown> {
  return { type: PART_TYPE, versionId, dossierIds: [...activeIds] };
}
