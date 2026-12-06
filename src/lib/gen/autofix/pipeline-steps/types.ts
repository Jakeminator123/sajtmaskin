import type { PreviewLifecycleStage } from "@/lib/gen/build-spec";
import type { LookFontPair } from "@/lib/builder/design-looks";
import type { FixEntry, FixEntryDraft } from "../types";

/** @deprecated Use `FixEntry` from `src/lib/gen/autofix/types` for new code. */
export type AutoFixEntry = Omit<FixEntryDraft, "category" | "lane">;

export interface AutoFixResult {
  fixedContent: string;
  fixes: FixEntry[];
  warnings: string[];
  dependencies: Record<string, string>;
}

export interface AutoFixContext {
  chatId?: string;
  model?: string;
  /**
   * Lifecycle stage of the build. Drives the F2 SDK guard
   * (`tier3-sdk-guard-fixer`): tier-3 backend SDK imports are stripped
   * unless `stage === "integrations"`. Absent/undefined is treated
   * as F2 — preview-blocking SDK leakage is the bigger risk than an
   * occasional false-positive strip in test harnesses.
   */
  stage?: PreviewLifecycleStage;
  /**
   * Deny-listed SDK modules the base version already imports
   * (`collectBuiltTier3SdkModules(previousFiles)`). The Design SDK guard keeps
   * these imports so a Design follow-up on an integration version does not
   * strip already-built integration wiring. Absent = nothing built.
   */
  builtSdkModules?: readonly string[];
  /**
   * True when the fileset is a verbatim imported repo (v0 template / ZIP —
   * `edit_kind="imported_repo"`). Such a repo owns its `package.json`, so the
   * scoped-`@radix-ui/*` → unified-`"radix-ui"` rewrite must not run: the
   * unified package is never declared there and Next fails the build. Callers
   * that know the lane should pass it; when omitted the pass falls back to
   * inspecting the manifest that travels with the fileset. `true` also skips
   * the npm-registry dependency validator, so the repo manifest stays verbatim.
   * The validator has no manifest fallback: without `true` it treats the
   * manifest as generated, so finalize resolves the lane once
   * (`resolveImportedRepoMode`) and passes it to every autofix call.
   */
  verbatimRepo?: boolean;
  /**
   * Canonical capability ids for deterministic dependency-injection.
   * Example: `visual-3d` -> `three` + `@react-three/fiber` + `@react-three/drei`.
   */
  requestedCapabilities?: string[];
  /**
   * Orchestration's ACTUAL dossier picks (`streamMeta.selectedDossierIds`).
   * Dependency-injection resolves manifests from these first (SM-006) —
   * capability re-selection alone lands on `defaultForCapability` and can
   * swap a chosen provider sibling for the default. Optional: absent ids
   * fall back to capability selection (old streams/evals).
   */
  selectedDossierIds?: string[];
  /**
   * Scaffold id picked by orchestrate. Combined with `variantId` it lets
   * `font-import-fixer` materialize the chosen variant's `fontPairings[0]`
   * into baseline `app/layout.tsx` files instead of relying on the LLM
   * to swap `Inter`. Absent => no-op (safe default for eval/repair).
   */
  scaffoldId?: string | null;
  /**
   * Scaffold-variant id picked by orchestrate (or carried over from a
   * locked snapshot on follow-ups). Used together with `scaffoldId` to
   * resolve the variant's first font pair.
   */
  variantId?: string | null;
  lookFontPair?: LookFontPair | null;
}
