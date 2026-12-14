/**
 * The effect switch for a built site: turns one supported effect (or the
 * site's motion level) on or off in `lib/site-effects.ts` by an exact line
 * edit, so the change can be saved through the quick-edit lane as a new minor
 * version without a model call.
 *
 * Pure: no IO, no model. The route (`/api/engine/chats/[chatId]/site-effects`)
 * reads the base version and hands the single `replace_content` op this module
 * returns to `runQuickEdit`.
 */

import type { CodeFile } from "@/lib/gen/parser";
import type { QuickEditOp } from "@/lib/gen/quick-edit/types";
import { normalizeQuickEditPath } from "@/lib/gen/quick-edit/guards";
import {
  parseSiteEffectsModule,
  setSiteEffectInModule,
  setSiteMotionInModule,
  SITE_EFFECTS_PATH,
} from "@/lib/alina-library/sketch/markers";
import {
  SKETCH_EFFECTS,
  type SketchEffectId,
  type SketchMotionLevel,
} from "@/lib/alina-library/sketch/model";

export type SiteEffectsChange =
  | { kind: "effect"; part: string | null; effect: SketchEffectId; enabled: boolean }
  | { kind: "motion"; motion: SketchMotionLevel };

export type SiteEffectsPatchFailureReason =
  /** The version has no `lib/site-effects.ts`: built before the sketch build, or without effects. */
  | "site_effects_missing"
  /** The file is there but not in the shape `renderSiteEffectsModule` writes (edited by hand or by the model). */
  | "site_effects_unrecognized"
  /** The file has no line for this effect (on this part). */
  | "site_effect_not_found";

export type SiteEffectsPatchResult =
  | {
      ok: true;
      status: "changed";
      op: Extract<QuickEditOp, { kind: "replace_content" }>;
      /** Lines that changed in the file. */
      changed: number;
      /** Swedish one-liner for the version's message. */
      summary: string;
      /**
       * The change that gives back the exact original bytes, or null when no
       * single change does (a site-wide switch over effects that were already
       * mixed on and off): then the version restore is the way back.
       */
      undo: SiteEffectsChange | null;
    }
  | { ok: true; status: "no_change" }
  | { ok: false; reason: SiteEffectsPatchFailureReason; message: string };

const MOTION_LABEL: Record<SketchMotionLevel, string> = {
  off: "av",
  minimal: "lite",
  moderate: "måttlig",
  lively: "mycket",
};

const FAILURE_MESSAGE: Record<SiteEffectsPatchFailureReason, string> = {
  site_effects_missing:
    "Den här versionen har ingen effektfil (lib/site-effects.ts). Effekter kan bara slås av och på i sajter som byggts från en skiss.",
  site_effects_unrecognized:
    "Effektfilen har ändrats för hand och kan inte ändras automatiskt. Be om ändringen i chatten i stället.",
  site_effect_not_found:
    "Effekten finns inte i effektfilen för den delen. Den kan inte slås av eller på utan en ny ändring i chatten.",
};

function failure(reason: SiteEffectsPatchFailureReason): Extract<SiteEffectsPatchResult, { ok: false }> {
  return { ok: false, reason, message: FAILURE_MESSAGE[reason] };
}

function effectSummary(change: Extract<SiteEffectsChange, { kind: "effect" }>): string {
  const label = SKETCH_EFFECTS[change.effect]?.label ?? change.effect;
  const state = change.enabled ? "på" : "av";
  return change.part === null
    ? `${label} ${state} på hela sajten`
    : `${label} ${state} på del ${change.part}`;
}

function hasMixedLineEndings(content: string): boolean {
  return content.includes("\r\n") && /(?:^|[^\r])\n/.test(content);
}

/** The site's effect file in the version, matched on its normalized path. */
function findSiteEffectsFile(files: CodeFile[]): CodeFile | null {
  return files.find((file) => normalizeQuickEditPath(file.path) === SITE_EFFECTS_PATH) ?? null;
}

/**
 * Applies one switch to the version's `lib/site-effects.ts`. Never throws:
 * a missing or hand-edited file is a typed failure the route answers with 422.
 */
export function planSiteEffectsPatch(files: CodeFile[], change: SiteEffectsChange): SiteEffectsPatchResult {
  const file = findSiteEffectsFile(files);
  if (!file || typeof file.content !== "string") return failure("site_effects_missing");
  // The line editor rejoins every line with one ending, so a file with mixed
  // endings would change on more lines than the switched one and the undo
  // would not give back its bytes.
  if (hasMixedLineEndings(file.content)) return failure("site_effects_unrecognized");
  const shape = parseSiteEffectsModule(file.content);
  if (!shape) return failure("site_effects_unrecognized");

  if (change.kind === "motion") {
    const next = setSiteMotionInModule(file.content, change.motion);
    if (next === null) return failure("site_effects_unrecognized");
    if (next === file.content) return { ok: true, status: "no_change" };
    return {
      ok: true,
      status: "changed",
      op: { kind: "replace_content", path: file.path, content: next },
      changed: 1,
      summary: `Rörelse på sajten: ${MOTION_LABEL[change.motion]}`,
      undo: { kind: "motion", motion: shape.motion },
    };
  }

  const matching = shape.entries.filter((entry) =>
    entry.effect === change.effect && (change.part === null || entry.part === change.part));
  if (matching.length === 0) return failure("site_effect_not_found");

  const next = setSiteEffectInModule(file.content, change.part, change.effect, change.enabled);
  if (next === null) return failure("site_effects_unrecognized");
  if (next.changed === 0) return { ok: true, status: "no_change" };
  return {
    ok: true,
    status: "changed",
    op: { kind: "replace_content", path: file.path, content: next.content },
    changed: next.changed,
    summary: effectSummary(change),
    // Exact only when every matching line flipped; a site-wide switch over
    // mixed states would turn the already-switched lines too.
    undo: next.changed === matching.length ? { ...change, enabled: !change.enabled } : null,
  };
}
