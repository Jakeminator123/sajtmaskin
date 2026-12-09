import type { BriefBuildChoicesInput } from "@/lib/builder/brief-build-choices";
import type { ScaffoldVariant, ScaffoldVariantThemeTokens } from "./types";
import { offersKeywordVariantShortlist } from "../scaffolds/starter";
import { SCAFFOLD_OFF_BASELINE_ID, type ScaffoldManifest } from "../scaffolds/types";
import { resolveExplicitDesignVariant, shortlistDesignVariants } from "./matcher";
import { getVariantById } from "./registry";
import { resolveVariantForStyleChoice } from "./style-choice-variants";
import { selectVariantTemplateReference } from "./template-inspiration";

/**
 * Compact theme-token snapshot passed to Brief-LLM as exact starting values
 * for `visualDirection.colorPalette`. Brief schema uses 5 hex/CSS colors
 * (background/text/primary/secondary/accent), men variantens fulla token-set
 * speglas här så briefen ser hela paletten variant-curatorn valt — annars
 * dyker secondary/muted/card upp som "ifrån luften" i codegen.
 */
export interface VariantThemeTokenHints {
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

export interface VariantHints {
  scaffoldLabel: string;
  colorMode: string;
  signatureMotif: string;
  fontPairing: string | null;
  /** All available font pairings so brief can pick a secondary if motif demands. */
  fontPairings: Array<{ heading: string; body: string }>;
  promptHints: string[];
  /** 2-3 most distinctive layouts from signaturePatterns (compact for brief). */
  signatureLayouts: string[];
  /** 2 most distinctive motifs from signaturePatterns. */
  signatureMotifs: string[];
  /**
   * Concrete theme tokens (OKLCH / CSS colors) the brief should copy verbatim
   * into `visualDirection.colorPalette` when the user prompt has no explicit
   * color demands. Calibrated per variant — do not "improve".
   */
  themeTokens: VariantThemeTokenHints | null;
  /** The single eligible complete-project reference, when this variant has one. */
  sourceTemplate: {
    id: string;
    title: string;
    category: string;
  } | null;
}

function pickTokenHints(
  tokens: ScaffoldVariantThemeTokens | undefined,
): VariantThemeTokenHints | null {
  if (!tokens) return null;
  const projected: VariantThemeTokenHints = {};
  if (tokens.background) projected.background = tokens.background;
  if (tokens.foreground) projected.foreground = tokens.foreground;
  if (tokens.card) projected.card = tokens.card;
  if (tokens.cardForeground) projected.cardForeground = tokens.cardForeground;
  if (tokens.primary) projected.primary = tokens.primary;
  if (tokens.primaryForeground) projected.primaryForeground = tokens.primaryForeground;
  if (tokens.secondary) projected.secondary = tokens.secondary;
  if (tokens.secondaryForeground) projected.secondaryForeground = tokens.secondaryForeground;
  if (tokens.muted) projected.muted = tokens.muted;
  if (tokens.mutedForeground) projected.mutedForeground = tokens.mutedForeground;
  if (tokens.accent) projected.accent = tokens.accent;
  if (tokens.accentForeground) projected.accentForeground = tokens.accentForeground;
  if (tokens.border) projected.border = tokens.border;
  if (tokens.ring) projected.ring = tokens.ring;
  if (tokens.radius) projected.radius = tokens.radius;
  if (tokens.bodyBackgroundImage) projected.bodyBackgroundImage = tokens.bodyBackgroundImage;
  return Object.keys(projected).length > 0 ? projected : null;
}

export function buildVariantHintsForBrief(
  scaffold: ScaffoldManifest | null,
  variant: ScaffoldVariant | null,
  request?: string,
): VariantHints | null {
  if (!variant) return null;
  const sourceTemplate = selectVariantTemplateReference(variant, { selectionContext: { prompt: request } });
  return {
    scaffoldLabel: scaffold?.label ?? variant.scaffoldId,
    colorMode: variant.colorMode,
    signatureMotif: variant.signatureMotif,
    fontPairing: variant.fontPairings[0]
      ? `${variant.fontPairings[0].heading} + ${variant.fontPairings[0].body}`
      : null,
    fontPairings: variant.fontPairings.map((p) => ({ heading: p.heading, body: p.body })),
    promptHints: variant.promptHints.slice(0, 3),
    signatureLayouts: variant.signaturePatterns?.layouts.slice(0, 3) ?? [],
    signatureMotifs: variant.signaturePatterns?.motifs.slice(0, 2) ?? [],
    themeTokens: pickTokenHints(variant.themeTokens),
    sourceTemplate: sourceTemplate
      ? {
          id: sourceTemplate.templateId,
          title: sourceTemplate.title,
          category: sourceTemplate.category,
        }
      : null,
  };
}

export function formatVariantHintsForPrompt(hints: VariantHints): string {
  const lines = [
    "Scaffold variant hint (use as design starting point, adjust when user intent differs):",
    `- Scaffold: ${hints.scaffoldLabel}`,
    `- Color mode: ${hints.colorMode}`,
    `- Signature motif: ${hints.signatureMotif}`,
  ];
  if (hints.fontPairing) lines.push(`- Suggested font pairing: ${hints.fontPairing}`);
  if (hints.fontPairings.length > 1) {
    const alternates = hints.fontPairings
      .slice(1)
      .map((p) => `${p.heading} + ${p.body}`)
      .join(" | ");
    lines.push(`- Alternate font pairings: ${alternates}`);
  }
  if (hints.promptHints.length > 0) lines.push(`- Style cues: ${hints.promptHints.join(", ")}`);
  if (hints.signatureLayouts.length > 0) {
    lines.push(`- Signature layouts: ${hints.signatureLayouts.join(" | ")}`);
  }
  if (hints.signatureMotifs.length > 0) {
    lines.push(`- Signature motifs: ${hints.signatureMotifs.join(" | ")}`);
  }
  if (hints.sourceTemplate) {
    // Titeln utelämnas medvetet. Den är ofta domänspecifik ("MindSpace Mental
    // Health Platform"), och det här är BRIEF-steget — där varumärke, målgrupp,
    // copy och sidplan avgörs, långt innan codegen får sin "bara stil"-regel.
    // En titel här kan alltså göra referensens bransch mer styrande än
    // användarens egen, kanske knapphändiga, prompt. Kategorin är en
    // designgenre, inte ett varumärke, och bär inte samma risk.
    lines.push(
      `- Curated full-project reference: a ${hints.sourceTemplate.category} design. Use it for VISUAL properties only (layout, density, spacing, composition). Never adopt its brand, product name, audience, copy or page plan — those follow the user's request alone. Code generation may inspect one matching still image and bounded frontend structure later.`,
    );
  }
  if (hints.themeTokens) {
    const t = hints.themeTokens;
    lines.push(
      "- Variant theme tokens (use as EXACT starting values for visualDirection.colorPalette and typography unless the prompt explicitly overrides colors):",
    );
    if (t.background) lines.push(`  - background: ${t.background}`);
    if (t.foreground) lines.push(`  - foreground (text): ${t.foreground}`);
    if (t.card) lines.push(`  - card: ${t.card}`);
    if (t.cardForeground) lines.push(`  - cardForeground: ${t.cardForeground}`);
    if (t.primary) lines.push(`  - primary: ${t.primary}`);
    if (t.primaryForeground) lines.push(`  - primaryForeground: ${t.primaryForeground}`);
    if (t.secondary) lines.push(`  - secondary: ${t.secondary}`);
    if (t.secondaryForeground) lines.push(`  - secondaryForeground: ${t.secondaryForeground}`);
    if (t.muted) lines.push(`  - muted: ${t.muted}`);
    if (t.mutedForeground) lines.push(`  - mutedForeground: ${t.mutedForeground}`);
    if (t.accent) lines.push(`  - accent: ${t.accent}`);
    if (t.accentForeground) lines.push(`  - accentForeground: ${t.accentForeground}`);
    if (t.border) lines.push(`  - border: ${t.border}`);
    if (t.ring) lines.push(`  - ring: ${t.ring}`);
    if (t.radius) lines.push(`  - radius: ${t.radius}`);
    if (t.bodyBackgroundImage) {
      lines.push(`  - bodyBackgroundImage (apply on body in app/globals.css): ${t.bodyBackgroundImage}`);
    }
  }
  return lines.join("\n");
}

const DESIGN_VARIANT_MARKER = /^variant:([a-z0-9-]+)$/;

export function prepareInitDesignChoices(
  scaffold: ScaffoldManifest | null,
  request: string,
  choices: BriefBuildChoicesInput,
  /** `starterRequested`: this brief is asked for `starter` (Scaffold: Auto, PR-7). */
  options: { starterRequested?: boolean } = {},
) {
  const scaffoldId = scaffold?.id;
  if (scaffoldId === SCAFFOLD_OFF_BASELINE_ID) return { pinned: null, candidates: [] };
  const pinned = (choices.variantId ? getVariantById(scaffoldId, choices.variantId) : null) ??
    resolveVariantForStyleChoice(scaffoldId, choices.styleChoiceHint) ??
    resolveExplicitDesignVariant(request, scaffoldId);
  // PR-7: when the brief picks the starter variant from the full catalog
  // (`interpretation`), it is not offered a keyword-ranked shortlist. A brief
  // that is not asked for a starter (manual scaffold) keeps the shortlist.
  const briefPicksVariant = options.starterRequested === true && !offersKeywordVariantShortlist();
  const candidates = pinned || briefPicksVariant ? [] : shortlistDesignVariants({
    prompt: request,
    scaffoldId,
    styleKeywords: choices.styleKeywordsHint,
    toneKeywords: choices.toneKeywordsHint,
  });
  return { pinned, candidates };
}

export function formatDesignVariantChoices(variants: readonly ScaffoldVariant[]): string | undefined {
  if (!variants.length) return undefined;
  return [
    "Compare these design directions against the original request, audience, palette, typography, visual motif, mobile composition and requested interactions. Choose one direction; make the brief coherent with it and record its exact variant:<id> token as the first visualDirection.styleKeywords item.",
    "User-specified style, fonts, colors, imagery, interaction and content take priority. For a style change, keep existing facts, content, routes and the features that the user did not ask to change.",
    ...variants.map((variant) => {
      const fonts = variant.fontPairings[0];
      const layout = variant.signaturePatterns?.layouts[0];
      const visualDetail = variant.signaturePatterns?.motifs[0];
      return [
        `- variant:${variant.id} · ${variant.label} (${variant.colorMode})`,
        variant.signatureMotif,
        layout,
        visualDetail,
        fonts && `Typography: ${fonts.heading} + ${fonts.body}.`,
      ].filter(Boolean).join(" ");
    }),
  ].join("\n");
}

export function readBriefDesignVariant(brief: Record<string, unknown> | null): string | null {
  const visual = brief?.visualDirection as { styleKeywords?: unknown } | undefined;
  const keywords = Array.isArray(visual?.styleKeywords) ? visual.styleKeywords : [];
  const ids = keywords.flatMap((keyword) => {
    const match = typeof keyword === "string" ? DESIGN_VARIANT_MARKER.exec(keyword.trim()) : null;
    return match ? [match[1]!] : [];
  });
  return ids.length === 1 ? ids[0]! : null;
}

export function removeBriefDesignVariant(
  brief: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const visual = brief?.visualDirection as { styleKeywords?: unknown[] } | undefined;
  if (!Array.isArray(visual?.styleKeywords)) return brief;
  const styleKeywords = visual.styleKeywords.filter(
    (keyword) => typeof keyword !== "string" || !DESIGN_VARIANT_MARKER.test(keyword.trim()),
  );
  if (styleKeywords.length === visual.styleKeywords.length) return brief;
  return {
    ...brief,
    visualDirection: {
      ...visual,
      styleKeywords,
    },
  };
}

/** Design reads the customer's order when the request also carries an agent-generated draft. */
export function canonicalDesignRequest(request: object, fallback: string): string {
  if ("originalCustomerPrompt" in request && typeof request.originalCustomerPrompt === "string") {
    return request.originalCustomerPrompt.trim() || fallback;
  }
  return fallback;
}
