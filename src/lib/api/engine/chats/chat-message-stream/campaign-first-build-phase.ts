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
import { createServerAutoBriefSignal } from "@/lib/builder/server-auto-brief-policy";
import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { buildCampaignFirstBuildContext } from "@/lib/kostnadsfri/campaign-first-build";
import type { CanonicalModelId } from "@/lib/models/catalog";
import { debugLog } from "@/lib/utils/debug";
import type { ParsedChatRequestMeta } from "../parse-chat-request-meta";
import { prepareCampaignBriefRequest } from "./campaign-brief-request";

export interface CampaignFirstBuildPhaseResult {
  /** The generated brief, also written to `parsedMeta.brief`. `null` when the brief pass failed. */
  brief: Record<string, unknown> | null;
  /** Appended to the code generation's prompt. */
  context: string;
  /**
   * PR-4: the brief's raw v2 customerIntent, only on `interpretation`. The
   * handler uses it as the candidate (source `brief`), as for the ordinary
   * first build, instead of a second interpretation call of its own.
   */
  interpretationCandidate?: unknown;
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
  // The plan's tick «Bara en sida, som utkastet» is the builder's own strict page
  // count 1, read by the brief and the route plan. Without it the builder's Auto holds.
  // The tick wins over a count the request carries, because the build text below
  // follows the tick and the plan must agree with it.
  if (input.onePage) parsedMeta.pageCountHint = 1;
  let context: string;
  try {
    context = buildCampaignFirstBuildContext(input);
  } catch (error) {
    // A stored draft this code cannot describe: the turn goes on as an ordinary follow-up.
    console.warn("[campaign-first-build] Could not build the context:", error instanceof Error ? error.message : error);
    return null;
  }
  const { request, candidates, scaffoldId } = prepareCampaignBriefRequest({ message, context, style: input.style, parsedMeta });
  const startedAt = Date.now();
  const generated = await tryGenerateServerAutoBrief({
    ...request,
    modelTier: params.resolvedModelTier,
    assistModelHint: params.metaPromptAssistModel,
    imageGenerations: params.resolvedImageGenerations,
    signal: createServerAutoBriefSignal(generationAbortSignal(params.req)),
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
    scaffoldId,
    designCandidates: candidates.length,
  });
  return {
    brief: generated?.brief ?? null,
    context,
    ...(generated?.interpretationCandidate !== undefined && { interpretationCandidate: generated.interpretationCandidate }),
  };
}
