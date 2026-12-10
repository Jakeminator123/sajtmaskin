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
import { NextResponse } from "next/server";
import {
  CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS,
  createServerAutoBriefSignal,
  serverAutoBriefMissing,
  type ServerAutoBriefMissing,
} from "@/lib/builder/server-auto-brief-policy";
import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";
import { isTransientDbError, TRANSIENT_DB_RETRY_AFTER_SECONDS } from "@/lib/db/transient-error";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { alinaPlanPageTopics } from "@/lib/kostnadsfri/alina-plan";
import { buildCampaignFirstBuildContext } from "@/lib/kostnadsfri/campaign-first-build";
import type { CanonicalModelId } from "@/lib/models/catalog";
import {
  isInfrastructureError,
  OUR_FAULT_PERMANENT_SV,
  OUR_FAULT_TRANSIENT_SV,
} from "@/lib/providers/own-engine/provider-error-messages";
import { debugLog } from "@/lib/utils/debug";
import type { ParsedChatRequestMeta } from "../parse-chat-request-meta";
import { prepareCampaignBriefRequest } from "./campaign-brief-request";

/**
 * Whether the brief came, and if not why. The handler saves it on the build's
 * prompt log (`meta.campaignBrief`), which «Byggets grundval» already reads, so
 * a build without a brief can be found afterwards without debug logs.
 */
export interface CampaignBriefOutcome {
  applied: boolean;
  /** `null` when the brief was applied. */
  missing: ServerAutoBriefMissing | null;
  durationMs: number;
  /** The deadline the pass ran under. */
  limitMs: number;
}

export interface CampaignFirstBuildPhaseResult {
  /** The generated brief, also written to `parsedMeta.brief`. `null` when the brief pass failed. */
  brief: Record<string, unknown> | null;
  briefOutcome: CampaignBriefOutcome;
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
 * Why the phase could not read the invitation's draft. Every class is ours:
 * the read and the stored draft are Sajtmaskin's, nothing the customer wrote.
 * - `transient`: a dropped connection or lock contention
 *   (`isTransientDbError`); trying again soon can help.
 * - `infrastructure`: our database or network otherwise
 *   (`isInfrastructureError`).
 * - `unexpected`: anything else in the read, such as a query bug.
 * - `unreadable`: the invitation's builder points at this chat, but the stored
 *   draft's shape cannot be read (`readCampaignFirstBuildInput` answers
 *   `"unreadable_draft"`).
 * - `undescribable`: the stored draft was read, but this code cannot describe it.
 */
export type CampaignDraftFailureClass = "transient" | "infrastructure" | "unexpected" | "unreadable" | "undescribable";

/** The response's `code`, so a client and a log search can tell this stop apart. */
export const CAMPAIGN_DRAFT_UNAVAILABLE_CODE = "campaign_draft_unavailable";

export function classifyCampaignDraftReadError(error: unknown): Exclude<CampaignDraftFailureClass, "unreadable" | "undescribable"> {
  if (isTransientDbError(error)) return "transient";
  if (isInfrastructureError(error)) return "infrastructure";
  return "unexpected";
}

/**
 * Stops the turn before the code generation when the draft could not be read.
 * Building on the message alone would silently drop the company's confirmed
 * choices. The handler returns this before it writes the customer's user row,
 * so the stop counts neither against the campaign's three failed attempts nor
 * against the day's cap (Jakobs beslut 2026-12-10: only the customer's own
 * failures count), and no credits are committed.
 */
function campaignDraftUnavailable(failure: CampaignDraftFailureClass, chatId: string, error: unknown): Response {
  const transient = failure === "transient";
  const detail = error instanceof Error ? error.message : String(error);
  const line = `[campaign-first-build] Stopped the first build: the invitation's draft could not be read (class=${failure}, chatId=${chatId}):`;
  if (transient) console.warn(line, detail);
  else console.error(line, detail);
  return NextResponse.json(
    {
      error: transient ? OUR_FAULT_TRANSIENT_SV : OUR_FAULT_PERMANENT_SV,
      code: CAMPAIGN_DRAFT_UNAVAILABLE_CODE,
      failureClass: failure,
      retryAfter: transient ? TRANSIENT_DB_RETRY_AFTER_SECONDS : null,
    },
    {
      status: transient ? 503 : 500,
      ...(transient && { headers: { "Retry-After": String(TRANSIENT_DB_RETRY_AFTER_SECONDS) } }),
    },
  );
}

/**
 * `null` when the chat is not the one an invitation's builder points at: the
 * turn then runs as an ordinary first code generation on the message alone.
 * A `Response` when it is, but the draft could not be read, has a shape that
 * cannot be read, or could not be described: the
 * handler returns it and the turn stops (`campaignDraftUnavailable`).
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
}): Promise<CampaignFirstBuildPhaseResult | Response | null> {
  const { chatId, message, parsedMeta } = params;
  let input: Awaited<ReturnType<typeof readCampaignFirstBuildInput>>;
  try {
    input = await readCampaignFirstBuildInput({ projectId: params.projectId, chatId });
  } catch (error) {
    return campaignDraftUnavailable(classifyCampaignDraftReadError(error), chatId, error);
  }
  // Not an invitation's builder chat: the phase does not apply.
  if (!input) return null;
  // The invitation's builder chat, but its stored draft cannot be read: ours,
  // and trying again does not help. Building anyway would drop the company's choices.
  if (input === "unreadable_draft") {
    return campaignDraftUnavailable("unreadable", chatId, new Error("The stored draft's shape cannot be read"));
  }
  // Ägarbeslut 2026-12-10: the campaign's first build always goes through the
  // website flow, as from the `/kostnadsfri` page. The mail link opens the
  // builder without `buildMethod`, so the server sets it here, before the brief
  // and the orchestration read it: then no app words in the text can promote the
  // build to app (`resolveBuildIntentWithScaffold`), whatever the request sent.
  parsedMeta.buildMethod = "kostnadsfri";
  parsedMeta.buildIntent = "website";
  // The plan's tick «Bara en sida, som utkastet» is the builder's own strict page
  // count 1, read by the brief and the route plan. Without it the builder's Auto holds.
  // The tick wins over a count the request carries, because the build text below
  // follows the tick and the plan must agree with it.
  if (input.onePage) parsedMeta.pageCountHint = 1;
  let context: string;
  try {
    context = buildCampaignFirstBuildContext(input);
  } catch (error) {
    // A stored draft this code cannot describe: ours, and trying again does not help.
    return campaignDraftUnavailable("undescribable", chatId, error);
  }
  // Ägarbeslut 2026-12-10: every chosen part that is not a page of the first
  // build is saved as a page suggestion, in the plan's own Swedish words, as the
  // plan promises. The route plan reads them in place of its own guesses. After
  // the context: a draft that cannot be described has stopped above.
  const pageTopics = alinaPlanPageTopics(input.site, input.answers, input.sections);
  if (pageTopics.length > 0) parsedMeta.pageTopics = pageTopics;
  const { request, candidates, scaffoldId } = prepareCampaignBriefRequest({ message, context, style: input.style, parsedMeta });
  const startedAt = Date.now();
  const customerSignal = generationAbortSignal(params.req);
  const briefSignal = createServerAutoBriefSignal(customerSignal, CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS);
  const generated = await tryGenerateServerAutoBrief({
    ...request,
    modelTier: params.resolvedModelTier,
    assistModelHint: params.metaPromptAssistModel,
    imageGenerations: params.resolvedImageGenerations,
    signal: briefSignal,
  });
  if (generated) {
    parsedMeta.brief = generated.brief;
    parsedMeta.variantBriefCandidateIds = candidates.map(({ id }) => id);
  }
  const briefOutcome: CampaignBriefOutcome = {
    applied: Boolean(generated),
    missing: generated ? null : serverAutoBriefMissing(customerSignal, briefSignal),
    durationMs: Date.now() - startedAt,
    limitMs: CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS,
  };
  debugLog("orchestration", "Campaign first build brief", {
    chatId,
    ...briefOutcome,
    modelUsed: generated?.modelUsed ?? null,
    scaffoldId,
    designCandidates: candidates.length,
  });
  return {
    brief: generated?.brief ?? null,
    briefOutcome,
    context,
    ...(generated?.interpretationCandidate !== undefined && { interpretationCandidate: generated.interpretationCandidate }),
  };
}
