const partType = "version-accepted-registry-source";

export function readVersionRegistrySourceParts(uiParts: unknown, versionId: string): Array<Record<string, unknown>> {
  if (!Array.isArray(uiParts)) return [];
  return uiParts.filter((part): part is Record<string, unknown> =>
    part !== null && typeof part === "object" && !Array.isArray(part) &&
    part.type === partType && part.versionId === versionId,
  );
}

export function rebindVersionRegistrySourceParts(
  uiParts: unknown,
  versionId: string,
  priorRevision: string | null,
  repairedRevision: string | null,
): Array<Record<string, unknown>> {
  return readVersionRegistrySourceParts(uiParts, versionId).map((part) => ({
    ...part,
    // Keep an invalid prior binding visible to the fail-closed product check.
    filesRevision: priorRevision && part.filesRevision === priorRevision ? repairedRevision : null,
    renderVerification: "pending",
  }));
}
