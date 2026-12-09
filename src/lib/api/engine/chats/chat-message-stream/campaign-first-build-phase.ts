/**
 * Kampanjens första bygge efter Alinas frågor (ägarbeslut 2026-12-08).
 *
 * Chattens enda version är utkastet, som är en referens och ingen bas
 * (`draft-version.ts`). Turen körs därför som chattens första kodgenerering.
 * Här gör servern det som den vanliga första genereringen gör i
 * `create-chat-stream-post.ts`: väljer scaffold och designriktningar i förväg
 * och skriver briefen, med företagets uppgifter, svaren och utkastets utseende
 * som underlag. Underlaget når briefen och kodgenereringen, aldrig det sparade
 * chattmeddelandet.
 */
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import { buildInitBuildChoicesMeta, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { createServerAutoBriefSignal } from "@/lib/builder/server-auto-brief-policy";
import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";
import {
  buildVariantHintsForBrief,
  canonicalDesignRequest,
  formatDesignVariantChoices,
  prepareInitDesignChoices,
} from "@/lib/gen/scaffold-variants/variant-hints";
import { matchScaffold, scaffoldForExplicitIntent } from "@/lib/gen/scaffolds/matcher";
import { shouldRequestBriefStarter } from "@/lib/gen/scaffolds/starter";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { readAlinaStyle } from "@/lib/kostnadsfri/alina-style";
import { buildCampaignFirstBuildContext } from "@/lib/kostnadsfri/campaign-first-build";
import { ALINA_PLAN_PAGE_LIMIT } from "@/lib/kostnadsfri/alina-plan";
import type { CanonicalModelId } from "@/lib/models/catalog";
import { debugLog } from "@/lib/utils/debug";
import type { ParsedChatRequestMeta } from "../parse-chat-request-meta";

export interface CampaignFirstBuildPhaseResult {
  /** The generated brief, also written to `parsedMeta.brief`. `null` when the brief pass failed. */
  brief: Record<string, unknown> | null;
  /** Appended to the code generation's prompt. */
  context: string;
}

/**
 * `null` when the chat is not the one an invitation's builder points at: the
 * turn then runs as an ordinary first code generation on the message alone.
 * A failed brief pass still returns the context, so the build keeps the
 * company's facts and answers.
 */
export async function runCampaignFirstBuildPhase(params: {
  chatId: string;
  projectId: string;
  message: string;
  metaPromptAssistModel: string | null;
  resolvedModelTier: CanonicalModelId;
  resolvedImageGenerations: boolean;
  req: Request;
  /** Mutated in place: the brief and its design candidates are routed into orchestration. */
  parsedMeta: ParsedChatRequestMeta;
}): Promise<CampaignFirstBuildPhaseResult | null> {
  const { chatId, message, parsedMeta } = params;
  let input: Awaited<ReturnType<typeof readCampaignFirstBuildInput>>;
  try {
    input = await readCampaignFirstBuildInput({ projectId: params.projectId, chatId });
  } catch (error) {
    console.warn("[campaign-first-build] Could not read the invitation's draft:", error instanceof Error ? error.message : error);
    return null;
  }
  if (!input) return null;
  // Kampanjsajter följer byggvalets sidtak (beslut 2026-09-14, 2026-12-10); a count the request carries wins.
  parsedMeta.pageCountHint ??= ALINA_PLAN_PAGE_LIMIT;
  let context: string;
  try {
    context = buildCampaignFirstBuildContext(input);
  } catch (error) {
    // A stored draft this code cannot describe: the turn goes on as an ordinary follow-up.
    console.warn("[campaign-first-build] Could not build the context:", error instanceof Error ? error.message : error);
    return null;
  }
  // The style chosen on Alina's cube is the builder's own style choice: it picks
  // the design variant and feeds the brief, exactly as «Byggval Stil» does. A
  // choice the request already carries wins.
  const style = readAlinaStyle(input.style);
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

  const startedAt = Date.now();
  const generated = await tryGenerateServerAutoBrief({
    prompt: [message, context].join("\n\n"),
    originalCustomerPrompt: message,
    modelTier: params.resolvedModelTier,
    assistModelHint: params.metaPromptAssistModel,
    imageGenerations: params.resolvedImageGenerations,
    signal: createServerAutoBriefSignal(generationAbortSignal(params.req)),
    variantHints: variantHintsText,
    ...(requestStarter && { requestStarter: true, starterVariantHints: buildChoicesText }),
  });
  if (generated) {
    parsedMeta.brief = generated.brief;
    parsedMeta.variantBriefCandidateIds = candidates.map(({ id }) => id);
  }
  debugLog("orchestration", "Campaign first build brief", {
    chatId,
    durationMs: Date.now() - startedAt,
    applied: Boolean(generated),
    modelUsed: generated?.modelUsed ?? null,
    scaffoldId: scaffold?.id ?? null,
    designCandidates: candidates.length,
  });
  return { brief: generated?.brief ?? null, context };
}
