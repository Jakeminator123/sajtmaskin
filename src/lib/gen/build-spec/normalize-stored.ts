/**
 * Read-side normalizer for persisted BuildSpec JSON (orchestration
 * snapshots, server-repair budget start policy, prompt dumps).
 *
 * Until 2026-12 a BuildSpec carried three synonyms for the lifecycle stage:
 * `previewPolicy: "fidelity2" | "fidelity3"`, `verificationPolicy: "strict"`
 * (only at fidelity3) and `qualityTarget: "release-candidate"` (only at
 * fidelity3). Today `stage` is the single source; stored rows are NOT
 * migrated, so every reader of persisted BuildSpec data passes it through
 * this function first.
 *
 * Mapping (old → new):
 * - `previewPolicy: "fidelity3"` → `stage: "integrations"`;
 *   `previewPolicy: "fidelity2"` → `stage: "design"`. A valid `stage` wins
 *   over a legacy `previewPolicy`; `previewPolicy` is dropped either way.
 * - `verificationPolicy: "strict"` → `"standard"`. `strict` was only ever
 *   set at fidelity3, and everything it switched on is now keyed on
 *   `stage === "integrations"`; `standard` is what inference returns for an
 *   integrations build today (never `fast`).
 * - `qualityTarget: "release-candidate"` → `"premium"`. It was only ever set
 *   at fidelity3; an integrations build is `premium` today and everything
 *   the old value switched on is keyed on the stage.
 * - A row that carries neither `stage` nor `previewPolicy` but one of the two
 *   fidelity3-only values (persisted subsets) gets `stage: "integrations"`,
 *   so the bit those values encoded is not lost.
 *
 * Unknown values are left untouched (and an invalid `stage` is dropped) so
 * the caller's own validation still decides what garbage means.
 */
import type { PreviewLifecycleStage } from "./types";

const LEGACY_PREVIEW_POLICY_TO_STAGE: Record<string, PreviewLifecycleStage> = {
  fidelity2: "design",
  fidelity3: "integrations",
};

export function isPreviewLifecycleStage(value: unknown): value is PreviewLifecycleStage {
  return value === "design" || value === "integrations";
}

/**
 * Returns a shallow copy of `value` in the current BuildSpec shape, or `null`
 * when `value` is not a plain object. Works on a full BuildSpec as well as on
 * persisted subsets (e.g. the repair budget's `startPolicy`).
 */
export function normalizeStoredBuildSpec(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { previewPolicy, ...rest } = value as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rest };
  if (!isPreviewLifecycleStage(out.stage)) {
    delete out.stage;
    const legacyStage =
      typeof previewPolicy === "string" ? LEGACY_PREVIEW_POLICY_TO_STAGE[previewPolicy] : undefined;
    if (legacyStage) out.stage = legacyStage;
    else if (out.verificationPolicy === "strict" || out.qualityTarget === "release-candidate") {
      out.stage = "integrations";
    }
  }
  if (out.verificationPolicy === "strict") out.verificationPolicy = "standard";
  if (out.qualityTarget === "release-candidate") out.qualityTarget = "premium";
  return out;
}
