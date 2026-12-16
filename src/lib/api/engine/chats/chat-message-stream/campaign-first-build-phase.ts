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
 *
 * När utkastet leder utseendet («Som utkastet», `campaignDraftLeads`) får
 * kodgenereringen också mejlets bild av utkastets första skärm som
 * referensbild. Mallen ur katalogen väljs som vanligt och dess kodutdrag går
 * med för djupet, men mallens bild och globala stilar skickas inte
 * (`campaignDraftLead` på `parsedMeta`, läst av orkestreringen och kodturen;
 * `subordinateTemplateToCampaignDraft`).
 *
 * Har utkastet foton (fotomallarna) får första byggets version samma fotofiler
 * som utkastets version, och koden får deras sökvägar och platser
 * (`campaignDraftPhotos` på `parsedMeta`, läst av kodturen och finaliseringen).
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
import { CAMPAIGN_DRAFT_REFERENCE_PURPOSE, type RequestAttachment } from "@/lib/gen/request-metadata";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { getDossiersByCapability } from "@/lib/gen/dossiers/registry";
import { alinaPlanPageTopics, alinaPlanUntickedCapabilities } from "@/lib/kostnadsfri/alina-plan";
import { buildCampaignFirstBuildContext, campaignBuildSketch, campaignDraftLeads } from "@/lib/kostnadsfri/campaign-first-build";
import { alinaPlanSiteFor, draftSectionRefs } from "@/lib/kostnadsfri/draft-floor";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { quickDraftPhotos, type QuickDraftPhoto } from "@/lib/kostnadsfri/quick-builder-files";
import { renderQuickDraftJpeg } from "@/lib/kostnadsfri/quick-email-image";
import { MAX_QUICK_EMAIL_IMAGE_BYTES } from "@/lib/kostnadsfri/quick-email-image-store";
import type { QuickSite } from "@/lib/kostnadsfri/quick-site";
import type { CanonicalModelId } from "@/lib/models/catalog";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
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
  /**
   * B9: Företagsuppgifter as this phase read them, `null` when nothing is
   * confirmed or the read failed. The code generation's block uses this same
   * value (`codegen-turn.ts`), so the rule, the brief and the block agree.
   */
  confirmedFacts: BusinessFactsPersisted | null;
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

/** The mail's picture takes about a second; past this the build goes on with the text reference. */
const DRAFT_IMAGE_TIMEOUT_MS = 15_000;

/**
 * The draft's first screen as the mail shows it (`renderQuickDraftJpeg`), as a
 * server-reserved reference picture for the code generation. Inline data, so
 * no address of a stored picture reaches the model. Never throws: without a
 * picture the build keeps the draft's text reference.
 */
export async function campaignDraftReferenceImage(site: QuickSite, signal: AbortSignal): Promise<RequestAttachment | null> {
  try {
    const jpeg = await renderQuickDraftJpeg(site, AbortSignal.any([signal, AbortSignal.timeout(DRAFT_IMAGE_TIMEOUT_MS)]));
    if (jpeg.length === 0 || jpeg.length > MAX_QUICK_EMAIL_IMAGE_BYTES) return null;
    return {
      type: "image",
      url: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
      filename: "draft-first-screen.jpg",
      mimeType: "image/jpeg",
      size: jpeg.length,
      purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE,
    };
  } catch (error) {
    console.warn(
      "[campaign-first-build] The draft's picture could not be made; the build keeps the text reference:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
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
  // SKISSGOLV (ägarbeslut 2026-12-10): the start page carries the draft's
  // sections and the chosen parts, each in a component file of its own, so this
  // build gets a higher file ceiling than other builds, a ceiling and not a
  // target (dokument 05 §3C, `renderFileSurfaceBudgetBlock`).
  parsedMeta.campaignFirstBuild = true;
  // An older client's tick for one page is the builder's own strict page count 1,
  // read by the brief and the route plan; it plans the same pages as the default.
  // The tick wins over a count the request carries, because the build text below
  // follows the tick and the plan must agree with it.
  if (input.onePage) parsedMeta.pageCountHint = 1;
  // A style the request already carries wins over the cube (`prepareCampaignBriefRequest`),
  // so the draft leads only when neither the cube nor the request chose one.
  const draftLeads = campaignDraftLeads(input) && !parsedMeta.styleChoiceHint;
  // B9 (dokument 06 §3): the contact details the company confirmed itself in
  // Företagsuppgifter, read here for the project the caller owns, never from the
  // request. One read: the brief, the context and the code generation's own
  // block (`codegen-turn.ts`, through the result) get the same value. A failed
  // read is `null`: the build then shows no unconfirmed detail.
  const confirmedFacts = await loadBusinessFactsForProject(params.projectId);
  let context: string;
  let photos: QuickDraftPhoto[];
  let reference: QuickSite | null = null;
  try {
    // FOTO (ägarbeslut 2026-12-10): a photo draft's photographs, made from the
    // stored draft exactly as its version stores them, whatever the style. Only
    // the server sets them, so no request can name a file or its bytes.
    const planSketch = campaignBuildSketch(input);
    const { site, floor, sketch } = planSketch;
    photos = quickDraftPhotos(site);
    context = buildCampaignFirstBuildContext(input, { draftLeads, photos, confirmedFacts, planSketch });
    if (floor.motion && sketch) {
      parsedMeta.campaignEffects = { path: SITE_EFFECTS_PATH, content: renderSiteEffectsModule(sketch) };
    }
    // The portable HTML can only reflect an edited hero. A conflicting screenshot
    // is worse than the existing text-only design reference.
    const headings = input.edits?.headings ?? [];
    // Even the first screen can link to removed sections (e.g. Om oss in the masthead).
    const showDraft = draftLeads && floor.sections.filter((section) => section.source === "draft").length
      === draftSectionRefs(site).length;
    if (showDraft && !headings.length) reference = site;
    else if (showDraft && headings.every(({ key }) => key === "hero-start-1")) {
      const heading = floor.sections.find((section) => section.kind === "hero")?.heading;
      if (heading) reference = { ...site, heading };
    }
  } catch (error) {
    // A stored draft this code cannot describe: ours, and trying again does not help.
    return campaignDraftUnavailable("undescribable", chatId, error);
  }
  if (photos.length > 0) parsedMeta.campaignDraftPhotos = photos.map(({ file }) => file);
  // Ägarbeslut 2026-12-10: every chosen part that is not a page of the first
  // build is saved as a page suggestion, in the plan's own Swedish words, as the
  // plan promises. The route plan reads them in place of its own guesses. After
  // the context: a draft that cannot be described has stopped above.
  const pageTopics = alinaPlanPageTopics(input.site, input.answers, input.sections);
  if (pageTopics.length > 0) parsedMeta.pageTopics = pageTopics;
  // Dokument 05 B4/F17: a part the cube preselected and the company unticked is
  // the builder's own deselection of its block, so the brief and the engine
  // leave it out whatever the message's words say (`resolveInitDossierExclusions`).
  // The plan as the cube showed it: the sketch's parts were preselected too.
  const untickedDossierIds = alinaPlanUntickedCapabilities(alinaPlanSiteFor(input.site), input.answers, input.sections)
    .flatMap((capability) => getDossiersByCapability(capability).map(({ id }) => id));
  if (untickedDossierIds.length > 0) {
    parsedMeta.initBuildChoices = {
      ...parsedMeta.initBuildChoices,
      excludedDossierIds: [...new Set([...(parsedMeta.initBuildChoices?.excludedDossierIds ?? []), ...untickedDossierIds])],
    };
  }
  const { request, candidates, scaffoldId } = prepareCampaignBriefRequest({ message, context, style: input.style, parsedMeta });
  const startedAt = Date.now();
  const customerSignal = generationAbortSignal(params.req);
  const briefSignal = createServerAutoBriefSignal(customerSignal, CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS);
  // The picture is taken while the brief is written, so it adds no wait.
  const draftImage = reference ? campaignDraftReferenceImage(reference, customerSignal) : null;
  const generated = await tryGenerateServerAutoBrief({
    ...request,
    modelTier: params.resolvedModelTier,
    assistModelHint: params.metaPromptAssistModel,
    imageGenerations: params.resolvedImageGenerations,
    businessFacts: confirmedFacts,
    signal: briefSignal,
  });
  if (generated) {
    parsedMeta.brief = generated.brief;
    parsedMeta.variantBriefCandidateIds = candidates.map(({ id }) => id);
  }
  // Measured before the picture is awaited, so `durationMs` stays the brief's own time.
  const briefOutcome: CampaignBriefOutcome = {
    applied: Boolean(generated),
    missing: generated ? null : serverAutoBriefMissing(customerSignal, briefSignal),
    durationMs: Date.now() - startedAt,
    limitMs: CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS,
  };
  if (draftImage) parsedMeta.campaignDraftLead = { image: await draftImage };
  debugLog("orchestration", "Campaign first build brief", {
    chatId,
    ...briefOutcome,
    modelUsed: generated?.modelUsed ?? null,
    scaffoldId,
    designCandidates: candidates.length,
    draftLeads,
    draftImage: Boolean(parsedMeta.campaignDraftLead?.image),
  });
  return {
    brief: generated?.brief ?? null,
    briefOutcome,
    context,
    confirmedFacts,
    ...(generated?.interpretationCandidate !== undefined && { interpretationCandidate: generated.interpretationCandidate }),
  };
}
