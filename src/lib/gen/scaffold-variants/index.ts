export { getDefaultVariantForScaffold, getVariantById, getVariantsForScaffold } from "./registry";
export {
  pickScaffoldVariant,
  pickScaffoldVariantAsync,
  pickScaffoldVariantWithReceipt,
  pickScaffoldVariantAsyncWithReceipt,
} from "./matcher";
export type { PickScaffoldVariantAsyncOptions } from "./matcher";
export type {
  FontPairing,
  PickScaffoldVariantInput,
  ScaffoldVariant,
  ScaffoldVariantId,
  ScaffoldVariantThemeTokens,
  VariantSelection,
  VariantSelectionSource,
  VariantTemplateDecisionReceipt,
} from "./types";
export { buildVariantHintsForBrief, formatVariantHintsForPrompt } from "./variant-hints";
export type { VariantHints } from "./variant-hints";
export {
  buildVariantTemplateReferenceAttachments,
  resolveVariantTemplateInspiration,
  resolveVariantTemplateInspirationWithDecision,
  selectVariantTemplateReference,
  VARIANT_TEMPLATE_FULL_PROJECT_CATEGORIES,
} from "./template-inspiration";
export { extractVariantTemplateStructuralReferences } from "./template-structural-extractor";
export type {
  VariantTemplateFullProjectCategory,
  VariantTemplateInspiration,
} from "./template-inspiration";
export type { VariantTemplateStructuralReference } from "./variant-template-addendum";
