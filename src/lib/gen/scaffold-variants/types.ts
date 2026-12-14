import type { DomainProfile } from "@/lib/builder/domain-inference";
import type { ScaffoldId } from "../scaffolds/types";
import type { VariantTemplateAddendumResolution } from "./variant-template-addendum";

export type ScaffoldVariantId = string;

export type FontPairing = {
  heading: string;
  body: string;
};

export interface ScaffoldVariantThemeTokens {
  background?: string;
  foreground?: string;
  card?: string;
  cardForeground?: string;
  primary?: string;
  primaryForeground?: string;
  secondary?: string;
  secondaryForeground?: string;
  muted?: string;
  mutedForeground?: string;
  accent?: string;
  accentForeground?: string;
  border?: string;
  ring?: string;
  radius?: string;
  bodyBackgroundImage?: string;
}

/**
 * Concrete, hand- or LLM-curated visual signatures for a variant. Replaces
 * the four generic guidance fields (styleRules, sectionInventory,
 * avoidPatterns, worldClassRubric) removed 2026-04-17 — those produced
 * boilerplate. signaturePatterns are required to be SPECIFIC: layouts must
 * read like "asymmetric hero with floating product card" rather than
 * "modern layout"; motifs like "2px hairline borders + 1rem radius" rather
 * than "subtle design"; antiPatterns like "never use gradient buttons on
 * auth surfaces" rather than "bad patterns".
 *
 * Populated by scripts/scaffolds/auto-curate-variant-patterns.ts.
 */
export interface ScaffoldVariantSignaturePatterns {
  /** 3-5 concrete layout choices the variant prefers. */
  layouts: string[];
  /** 2-3 visual motifs that read at first glance. */
  motifs: string[];
  /** 2-3 patterns the LLM should NOT use for this variant. */
  antiPatterns: string[];
}

export interface ScaffoldVariant {
  id: ScaffoldVariantId;
  scaffoldId: ScaffoldId;
  label: string;
  description?: string;
  keywords: string[];
  fontPairings: FontPairing[];
  signatureMotif: string;
  colorMode: "light" | "dark" | "either";
  /**
   * Short, scaffold-specific cues for the LLM (e.g. "Lead with editorial framing,
   * not feature cards"). Only fields with high signal — generic guidance fields
   * (styleRules, sectionInventory, avoidPatterns, worldClassRubric) were removed
   * 2026-04-17 because the regelmotor-driven aggregation produced near-identical
   * boilerplate across variants. See `docs/contracts/scaffold-system.md`.
   */
  promptHints: string[];
  /**
   * Concrete layouts/motifs/antiPatterns. Optional during migration; once
   * auto-curate-variant-patterns.ts has filled all 21 variants this becomes
   * effectively required for prompt rendering.
   */
  signaturePatterns?: ScaffoldVariantSignaturePatterns;
  themeTokens?: ScaffoldVariantThemeTokens;
  /**
   * Optional base look (`look-*`, `src/lib/builder/design-looks.ts`). The
   * registry fills every theme token the variant does not define from the
   * look's palette for the variant's `colorMode` (light for `either`), plus the
   * look's radius; the variant's own tokens always win. `themeTokens` on a
   * loaded variant is therefore already the merged, complete set.
   *
   * Use it for a variant that only pins a few signature colors. A variant
   * with a full hand-tuned palette gains nothing from one. It does NOT make
   * the look's fonts or style directives apply — those are the user's choice
   * in Byggval — and a look the user picks still outranks all of this.
   */
  lookId?: string;
  /**
   * Ordered inspiration candidates: v0-mall Blob ids resolved against
   * `src/lib/templates/template-blob-manifest.json` (written by the
   * backoffice Scaffold Wizard/Lifecycle). Since 2026-07-22 every id must
   * exist in the Blob manifest (legacy labels were remapped) — enforced by
   * `variant-integrity.test.ts`. Init and `clear-redesign` select at most
   * one candidate from the complete-site/app category allowlist, attach its
   * still as a style-only vision reference, and may include bounded frontend
   * excerpts from SHA-bound `config/variant-template-addenda.json`. User
   * flows never read the Blob ZIP; offline `templates:addenda` and verbatim
   * import still do. The scaffold remains authoritative.
   */
  sourceTemplateIds?: string[];
  /** Variant choices added to the parent scaffold's optional dossiers. */
  optionalDossierIds?: string[];
  /**
   * Business profiles this variant is built for (H08). When
   * `inferDomain(prompt)` returns one of them, the keyword matcher counts that
   * as one keyword hit. The domain vocabulary in `config/domain-rules.json`
   * thereby reaches the variant choice without being copied into `keywords`.
   */
  domainProfiles?: DomainProfile[];
  default?: boolean;
}

export interface PickScaffoldVariantInput {
  prompt: string;
  /** Only this source may carry explicit directives; absent means prompt for direct callers. */
  rawPrompt?: string;
  scaffoldId?: ScaffoldId | null;
  styleKeywords?: string[];
  toneKeywords?: string[];
  generationMode?: "init" | "followUp";
  sessionSeed?: string;
  /** Preliminary variant identity for diagnostics only. */
  hintId?: string;
  /**
   * The interpreted industry (the brief's `domainProfile`, `general` without
   * one) when `domainInference` or `variantSelection` runs in
   * `interpretation`; absent → `inferDomain(prompt)`.
   */
  domainProfile?: DomainProfile;
  /**
   * false when `variantSelection` runs in `interpretation` without a starter
   * variant: the reserve reads no words from the order. It scores the
   * structured industry, the brief's and Byggval's style and tone keywords,
   * embeddings and the seeded rotation.
   */
  wordScoring?: boolean;
}

export type VariantSelectionSource =
  "style-choice" | "follow-up-lock" | "brief-design" | "hint-fallback" | "explicit" | "keyword" | "embedding" | "hash";

/**
 * Present only when the order named an inspiration card
 * (`initBuildChoices.inspirationTemplateId`). The four facts are kept apart:
 * what was asked for, whether the server accepted it, the addendum state of
 * the template actually used, and whether its still image reached the payload.
 */
export interface VariantTemplateRequestReceipt {
  requested: string;
  accepted: boolean;
  addendum: VariantTemplateAddendumResolution["state"] | null;
  imageSent: boolean;
}

export type VariantTemplateDecisionReceipt = (
  | { status: "selected"; templateId: string; reason: string }
  | { status: "abstained" | "skipped"; templateId: null; reason: string }
) & Partial<VariantTemplateRequestReceipt>;

/** Compact, JSON-safe receipt for the variant decision. */
export interface VariantSelection {
  source: VariantSelectionSource;
  score: number | null;
  runnerUpScore: number | null;
  /** Highest-scoring alternative to the actual pick, including after hash rotation. */
  runnerUpId?: string;
  /** Score from this ranking, only when the preliminary variant was scored. */
  hintScore?: number;
  margin: number | null;
  hintId: string | null;
  finalId: string | null;
  changedFromHint: boolean;
  /** Decision in this generation. Absent on historical and pre-finalization receipts. */
  templateDecision?: VariantTemplateDecisionReceipt;
}
