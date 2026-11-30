import type { CodeFile } from "./parser";
import { detectTruncationSign } from "./autofix/file-completeness";
import { detectDroppedElements } from "./context/structural-elements";

export interface MergeWarning {
  type: "significant-shrink" | "scaffold-file-dropped" | "structural-elements-dropped";
  file: string;
  previousSize: number;
  newSize: number;
  droppedElements?: Array<{ kind: string; label: string }>;
}

export interface MergeResult {
  files: CodeFile[];
  warnings: MergeWarning[];
}

/**
 * Deep-merges a generated package.json into the previous one so dependency
 * objects are unioned instead of overwritten.
 *
 * LLM scoped edits frequently return a stripped package.json (only the deps
 * the model added) which would otherwise wipe the rest. We always union
 * `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`
 * and `scripts`. New scalar fields and other keys come from the new file
 * (with the previous values as fallback).
 *
 * Returns the new content unchanged if either side fails to parse as JSON.
 */
export function mergePackageJsonContent(prevContent: string, nextContent: string): string {
  let prev: Record<string, unknown>;
  let next: Record<string, unknown>;
  try {
    prev = JSON.parse(prevContent) as Record<string, unknown>;
    next = JSON.parse(nextContent) as Record<string, unknown>;
  } catch {
    return nextContent;
  }
  if (
    prev === null ||
    typeof prev !== "object" ||
    Array.isArray(prev) ||
    next === null ||
    typeof next !== "object" ||
    Array.isArray(next)
  ) {
    return nextContent;
  }

  const isPlainObject = (v: unknown): v is Record<string, string> =>
    !!v && typeof v === "object" && !Array.isArray(v);

  const mergeRecord = (key: string): Record<string, string> | undefined => {
    const p = prev[key];
    const n = next[key];
    if (!isPlainObject(p) && !isPlainObject(n)) return undefined;
    return {
      ...(isPlainObject(p) ? p : {}),
      ...(isPlainObject(n) ? n : {}),
    };
  };

  const merged: Record<string, unknown> = { ...prev, ...next };
  const depsKeys = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
    "scripts",
  ] as const;
  for (const key of depsKeys) {
    const m = mergeRecord(key);
    if (m && Object.keys(m).length > 0) {
      merged[key] = m;
    } else if (key in merged && !isPlainObject(merged[key])) {
      delete merged[key];
    }
  }

  return JSON.stringify(merged, null, 2);
}

/**
 * Merges new generated files into the previous file set.
 * Files in newFiles overwrite matching paths; all other previous files are kept.
 * Result is sorted by path for deterministic ordering.
 *
 * Special-case: `package.json` is always deep-merged (dependencies union)
 * regardless of `rejectSignificantShrinks`, because LLM scoped edits routinely
 * emit a partial package.json that would otherwise drop unrelated deps.
 *
 * Warns when a generated file is significantly smaller than the previous
 * version (potential token truncation). For package.json the warning is still
 * emitted for observability even though the content is preserved via deep merge.
 */
export function mergeVersionFilesWithWarnings(
  previousFiles: CodeFile[],
  newFiles: CodeFile[],
  options?: {
    rejectSignificantShrinks?: boolean;
    rejectDroppedStructuralElements?: boolean;
  },
): MergeResult {
  const rejectShrinks = options?.rejectSignificantShrinks === true;
  const rejectDroppedElements = options?.rejectDroppedStructuralElements === true;
  const merged = new Map<string, CodeFile>();
  const warnings: MergeWarning[] = [];

  for (const f of previousFiles) {
    merged.set(f.path, f);
  }
  const isSignificantlyShrunk = (f: CodeFile): boolean => {
    const prev = merged.get(f.path);
    return !!prev && f.content.length < prev.content.length * 0.5;
  };

  // Shrink guard, judged on the whole response. A file that comes back at
  // less than half its size is usually truncation or an accidental cut.
  // A response that moves content between files also shrinks one of them
  // (prod chat 92c84c88 v6) — that case is accepted when total emitted
  // volume did not fall and the shrunk file shows no truncation sign.
  // When the response as a whole lost volume, accepting some files and
  // rejecting others still leaves a half-applied turn, so every emitted
  // non-package file is held back together.
  const emitted = newFiles.filter((f) => f.path !== "package.json");
  const emittedSizeBefore = emitted.reduce(
    (sum, f) => sum + (merged.get(f.path)?.content.length ?? 0),
    0,
  );
  const emittedSizeAfter = emitted.reduce((sum, f) => sum + f.content.length, 0);
  const responseKeptVolume = emittedSizeAfter >= emittedSizeBefore;
  const touchedExisting = emitted.filter((f) => merged.has(f.path));
  // Half-applied turns need ≥2 touched files. A single shortened page that
  // drops a real element is the structural guard's job, not a package reject.
  const responseLostVolume =
    rejectShrinks &&
    !responseKeptVolume &&
    touchedExisting.length >= 2 &&
    touchedExisting.some(isSignificantlyShrunk);
  const shrinkIsExplained = (f: CodeFile): boolean =>
    rejectShrinks && responseKeptVolume && detectTruncationSign(f.content) === null;
  const isUnexplainedShrink = (f: CodeFile): boolean =>
    isSignificantlyShrunk(f) && !shrinkIsExplained(f);
  const holdBackEmittedFile = (f: CodeFile): boolean =>
    responseLostVolume || isUnexplainedShrink(f);

  // Structural element guard: keep the previous file when a response really
  // removes a high-value element (video, canvas, form, 3D, media component).
  // The response is judged as a whole, on real markup only — see
  // `detectDroppedElements`. Files held back by the shrink guard and
  // package.json have their own rules and take no part.
  const droppedByPath = new Map<string, Array<{ kind: string; label: string }>>();
  if (rejectDroppedElements) {
    const guarded = emitted.filter((f) => !holdBackEmittedFile(f));
    for (const warning of detectDroppedElements(previousFiles, guarded)) {
      droppedByPath.set(warning.file, warning.droppedElements);
    }
  }

  for (const f of newFiles) {
    const prev = merged.get(f.path);
    const holdBack =
      f.path === "package.json"
        ? isSignificantlyShrunk(f)
        : holdBackEmittedFile(f);
    if (holdBack && prev) {
      warnings.push({
        type: "significant-shrink",
        file: f.path,
        previousSize: prev.content.length,
        newSize: f.content.length,
      });
    }

    if (f.path === "package.json" && prev) {
      const mergedContent = mergePackageJsonContent(prev.content, f.content);
      merged.set(f.path, { ...f, content: mergedContent });
      continue;
    }

    if (holdBack && rejectShrinks) {
      continue;
    }

    const dropped = droppedByPath.get(f.path);
    if (prev && dropped) {
      warnings.push({
        type: "structural-elements-dropped",
        file: f.path,
        previousSize: prev.content.length,
        newSize: f.content.length,
        droppedElements: dropped,
      });
      continue;
    }

    merged.set(f.path, f);
  }

  return {
    files: Array.from(merged.values()).sort((a, b) => a.path.localeCompare(b.path)),
    warnings,
  };
}
