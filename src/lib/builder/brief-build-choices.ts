/**
 * Compact Byggval → Deep Brief context (client-safe).
 *
 * Client Deep Brief (`/api/ai/brief`) historically only saw the freeform prompt.
 * That brief then wins over the server auto-brief, so style/intent/page-count
 * pins from Byggval never reached the brief LLM. This module turns the same
 * meta fields create-chat already sends into cache extras + typed payload.
 *
 * Prompt formatting (scaffold labels / variant hints) lives in
 * `brief-build-choices-format.ts` — keep it off the client graph so Turbopack
 * does not pull `next/server` / `fs` via scaffold-search.
 */

import type { InitBuildChoicesMeta } from "@/lib/builder/init-build-choices";
import type { ThemeColors, ThemePalette } from "@/lib/builder/theme-presets";

/** Project the resolved Byggval palette into the existing Deep Brief schema. */
export function applyBriefColorPalette(
  brief: Record<string, unknown> | null,
  palette: ThemePalette | ThemeColors | null,
): Record<string, unknown> | null {
  if (!brief || !palette) return brief;
  const visual = brief.visualDirection;
  const visualDirection = visual && typeof visual === "object" && !Array.isArray(visual)
    ? visual as Record<string, unknown>
    : {};
  const prior = visualDirection.colorPalette;
  const priorColors = prior && typeof prior === "object" && !Array.isArray(prior) ? prior : {};
  return {
    ...brief,
    visualDirection: {
      ...visualDirection,
      colorPalette: {
        ...priorColors,
        primary: palette.primary, secondary: palette.secondary, accent: palette.accent,
        ...("background" in palette ? { background: palette.background, text: palette.foreground } : {}),
      },
    },
  };
}

/**
 * Project a picked look's font pair into the Deep Brief schema, so the brief's
 * typography line can never name a different pair than the Locked Look block.
 */
export function applyBriefTypography(
  brief: Record<string, unknown> | null,
  fonts: { heading: string; body: string } | null,
): Record<string, unknown> | null {
  if (!brief || !fonts) return brief;
  const visual = brief.visualDirection;
  const visualDirection = visual && typeof visual === "object" && !Array.isArray(visual)
    ? visual as Record<string, unknown>
    : {};
  return {
    ...brief,
    visualDirection: {
      ...visualDirection,
      typography: { headings: fonts.heading, body: fonts.body },
    },
  };
}

export type BriefBuildChoicesInput = Pick<InitBuildChoicesMeta, "heroChoice" | "variantId" | "dossierIds" | "excludedDossierIds" | "primaryDossierId"> & {
  buildIntent?: "website" | "app";
  scaffoldId?: string;
  pageCountHint?: number;
  styleChoiceHint?: string;
  styleKeywordsHint?: string[];
  toneKeywordsHint?: string[];
  colorModeHint?: "light" | "dark";
  complexityHint?: "simple" | "medium" | "complex";
  designThemePreset?: string;
  themeColors?: ThemeColors | null;
};

export function briefBuildChoicesFromMeta(
  meta: InitBuildChoicesMeta,
): BriefBuildChoicesInput {
  return {
    ...(meta.heroChoice && { heroChoice: meta.heroChoice }),
    ...(meta.variantId && { variantId: meta.variantId }),
    ...(meta.dossierIds?.length && { dossierIds: meta.dossierIds }),
    ...(meta.excludedDossierIds?.length && { excludedDossierIds: meta.excludedDossierIds }),
    ...(meta.primaryDossierId && { primaryDossierId: meta.primaryDossierId }),
    buildIntent: meta.buildIntent,
    scaffoldId: meta.scaffoldId,
    pageCountHint: meta.pageCountHint,
    styleChoiceHint: meta.styleChoiceHint,
    styleKeywordsHint: meta.styleKeywordsHint,
    toneKeywordsHint: meta.toneKeywordsHint,
    colorModeHint: meta.colorModeHint,
    complexityHint: meta.complexityHint,
  };
}

/** Stable extras for Redis brief-cache hashing (order-independent). */
export function briefBuildChoicesCacheExtras(
  input: BriefBuildChoicesInput | null | undefined,
): Record<string, string | number | boolean | null> {
  if (!input) return {};
  return {
    ...(input.heroChoice && { heroChoice: JSON.stringify(input.heroChoice) }),
    ...(input.variantId && { variantId: input.variantId }),
    ...(input.dossierIds?.length && { dossierIds: input.dossierIds.join("|") }),
    ...(input.excludedDossierIds?.length && { excludedDossierIds: input.excludedDossierIds.join("|") }),
    ...(input.primaryDossierId && { primaryDossierId: input.primaryDossierId }),
    buildIntent: input.buildIntent ?? null,
    scaffoldId: input.scaffoldId ?? null,
    pageCountHint: typeof input.pageCountHint === "number" ? input.pageCountHint : null,
    styleChoiceHint: input.styleChoiceHint ?? null,
    styleKeywordsHint: (input.styleKeywordsHint ?? []).join("|") || null,
    toneKeywordsHint: (input.toneKeywordsHint ?? []).join("|") || null,
    colorModeHint: input.colorModeHint ?? null,
    complexityHint: input.complexityHint ?? null,
    designThemePreset: input.designThemePreset ?? null,
    themeColors: input.themeColors
      ? [input.themeColors.primary, input.themeColors.secondary, input.themeColors.accent].join("|")
      : null,
  };
}
