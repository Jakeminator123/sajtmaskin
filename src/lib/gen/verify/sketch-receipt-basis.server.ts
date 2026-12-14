/**
 * N4 on #2263: a sketch receipt is bound to the files it checked.
 *
 * The version writer stamps `basis` on the receipt in the same transaction as
 * the version: the version id, `filesRevision` (md5 of the saved `files_json`,
 * the same value as the generated `files_revision` column) and `partsDigest`
 * (SHA-256 over every file but the effect list, `sketchPartsBasisText`). The
 * builder's card compares them with the shown version and says «Behöver
 * kontrolleras igen» when the files are no longer the checked ones.
 */
import { createHash } from "node:crypto";
import { parseFilesJson } from "./sketch-parts";
import { SKETCH_RECEIPT_PART_TYPE, sketchPartsBasisText, type SketchReceiptBasis } from "./sketch-receipt";

export function sketchReceiptBasis(versionId: string, filesJson: string): SketchReceiptBasis | null {
  const files = versionId ? parseFilesJson(filesJson) : null;
  if (!files) return null;
  return {
    versionId,
    filesRevision: createHash("md5").update(filesJson, "utf8").digest("hex"),
    partsDigest: createHash("sha256").update(sketchPartsBasisText(files), "utf8").digest("hex"),
  };
}

const isReceiptPart = (part: unknown): part is Record<string, unknown> =>
  Boolean(part) && typeof part === "object" && (part as { type?: unknown }).type === SKETCH_RECEIPT_PART_TYPE;

/**
 * The message's uiParts with every sketch receipt bound to the saved files, or
 * null when there is no receipt (nothing to write). Unreadable files leave the
 * receipt without a basis: never shown as current. Never throws.
 */
export function stampSketchReceiptBasis(uiParts: unknown, versionId: string, filesJson: string): Record<string, unknown>[] | null {
  try {
    if (!Array.isArray(uiParts) || !uiParts.some(isReceiptPart)) return null;
    const basis = sketchReceiptBasis(versionId, filesJson);
    return uiParts.map((part) => {
      if (!isReceiptPart(part)) return part as Record<string, unknown>;
      const { basis: _stale, ...receipt } = part;
      return basis ? { ...receipt, basis } : receipt;
    });
  } catch {
    return null;
  }
}
