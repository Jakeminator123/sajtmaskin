/**
 * Pure ZIP-entry helpers shared by the GitHub/ZIP import
 * (`src/lib/import/extract-imported-archive.ts`) and the local v0 template
 * source (`src/lib/templates/local-v0-template-source.ts`).
 */

/** JSZip's declared uncompressed size, read before decompressing. */
export function declaredUncompressedSize(entry: unknown): number | null {
  if (!entry || typeof entry !== "object") return null;
  const data = (entry as { _data?: unknown })._data;
  if (!data || typeof data !== "object") return null;
  const size = (data as { uncompressedSize?: unknown }).uncompressedSize;
  return typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : null;
}

/** NUL byte or more than 10 % control bytes in the first 4 KiB. */
export function looksBinary(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  let suspicious = 0;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (const byte of sample) {
    if (byte === 0) return true;
    if ((byte < 7 || (byte > 14 && byte < 32)) && byte !== 9 && byte !== 10 && byte !== 13) {
      suspicious += 1;
    }
  }
  return suspicious / sample.length > 0.1;
}

/** Drops a single top-level folder shared by every path (GitHub archive style). */
export function stripCommonArchiveRoot(paths: string[]): string[] {
  if (paths.length === 0) return paths;
  const segments = paths.map((filePath) => filePath.split("/").filter(Boolean));
  const first = segments[0]?.[0];
  if (!first) return paths;
  const shouldStrip = segments.every((parts) => parts.length > 1 && parts[0] === first);
  if (!shouldStrip) return paths;
  return segments.map((parts) => parts.slice(1).join("/"));
}
