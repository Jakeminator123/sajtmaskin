/**
 * The brief request for the campaign's first build (`campaign-first-build-phase.ts`),
 * without the model call and without the database, so the interpretation
 * live-eval (`interpretation-live.ts`) asks exactly what the route asks.
 */
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import { buildInitBuildChoicesMeta, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import type { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import {
  buildVariantHintsForBrief,
  canonicalDesignRequest,
  formatDesignVariantChoices,
  prepareInitDesignChoices,
} from "@/lib/gen/scaffold-variants/variant-hints";
import { matchScaffold, scaffoldForExplicitIntent } from "@/lib/gen/scaffolds/matcher";
import { shouldRequestBriefStarter } from "@/lib/gen/scaffolds/starter";
import { readAlinaStyle } from "@/lib/kostnadsfri/alina-style";
import type { ParsedChatRequestMeta } from "../parse-chat-request-meta";

type CampaignBriefRequest = Pick<
  Parameters<typeof tryGenerateServerAutoBrief>[0],
  "prompt" | "originalCustomerPrompt" | "variantHints" | "requestStarter" | "starterVariantHints"
>;

/**
 * The brief request for the campaign's first build, without the model call:
 * the scaffold pre-match, the design candidates and the Byggval text, as the
 * ordinary first generation builds them. Mutates `parsedMeta` with the style
 * chosen on Alina's cube.
 */
export function prepareCampaignBriefRequest(params: {
  message: string;
  context: string;
  /** The stored cube style (`CampaignFirstBuildInput.style`). */
  style: unknown;
  parsedMeta: ParsedChatRequestMeta;
}): { request: CampaignBriefRequest; candidates: { id: string }[]; scaffoldId: string | null } {
  const { message, context, parsedMeta } = params;
  // The style chosen on Alina's cube is the builder's own style choice: it picks
  // the design variant and feeds the brief, exactly as «Byggval Stil» does. A
  // choice the request already carries wins.
  const style = readAlinaStyle(params.style);
  if (style && !parsedMeta.styleChoiceHint) {
    const hints = buildInitBuildChoicesMeta({ ...DEFAULT_INIT_BUILD_CHOICES, style: style.id });
    parsedMeta.styleChoiceHint = style.id;
    parsedMeta.styleKeywordsHint = [...new Set([...(hints.styleKeywordsHint ?? []), ...parsedMeta.styleKeywordsHint])];
  }

  const buildIntent = parsedMeta.buildIntent;
  const scaffold = parsedMeta.scaffoldMode === "off"
    ? null
    : scaffoldForExplicitIntent(matchScaffold(message, buildIntent), buildIntent);
  const designRequest = canonicalDesignRequest(parsedMeta, message);
  const briefBuildChoices = {
    ...parsedMeta.initBuildChoices,
    pageCountHint: parsedMeta.pageCountHint ?? undefined,
    styleChoiceHint: parsedMeta.styleChoiceHint ?? undefined,
    styleKeywordsHint: parsedMeta.styleKeywordsHint,
    toneKeywordsHint: parsedMeta.toneKeywordsHint,
    colorModeHint: parsedMeta.colorModeHint ?? undefined,
    complexityHint: parsedMeta.complexityHint ?? undefined,
    designThemePreset: parsedMeta.designThemePreset ?? "off",
    themeColors: parsedMeta.themeColors,
  };
  // PR-7: the brief chooses the starter only when Auto chooses it.
  const requestStarter = shouldRequestBriefStarter({ scaffoldMode: parsedMeta.scaffoldMode, buildIntent });
  const { pinned, candidates } = prepareInitDesignChoices(
    scaffold, designRequest, briefBuildChoices, { starterRequested: requestStarter },
  );
  const variantHints = buildVariantHintsForBrief(scaffold, pinned, designRequest);
  const buildChoicesText = formatBriefBuildChoicesForPrompt(briefBuildChoices, variantHints);
  const variantHintsText = [
    buildChoicesText,
    formatDesignVariantChoices(candidates),
  ].filter(Boolean).join("\n\n") || undefined;
  return {
    request: {
      prompt: [message, context].join("\n\n"),
      originalCustomerPrompt: message,
      variantHints: variantHintsText,
      ...(requestStarter && { requestStarter: true, starterVariantHints: buildChoicesText }),
    },
    candidates,
    scaffoldId: scaffold?.id ?? null,
  };
}
