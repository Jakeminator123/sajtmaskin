import { detachGenerationFromClient, generationAbortSignal, keepGenerationCleanupAlive, runWithGenerationWork, watchGenerationStop } from "@/lib/gen/stream/generation-work";
import { getAiModelsManifest, getInterpretationMode } from "@/lib/ai-models/load-manifest";
import { ENGINE_ROUTE_MAX_DURATION_SECONDS } from "@/lib/gen/defaults";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import { withPromptToDoneMetricResponse } from "@/lib/observability/prompt-to-done-stream";
import { createChatSchema } from "@/lib/validations/chat-schemas";
import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import {
  attachChatToPendingUsage,
  runWithLlmUsageContext,
  setLlmUsageContext,
} from "@/lib/observability/llm-usage";
import { prepareGenerationCredits } from "@/lib/credits/generation-admission";
import { buildEngineStreamResponse, buildStreamErrorResponse } from "./stream-error-response";
import { ensureSessionIdFromRequest } from "@/lib/auth/session";
import {
  MAX_PROMPT_HANDOFF_CHARS,
  WARN_CHAT_MESSAGE_CHARS,
  WARN_CHAT_SYSTEM_CHARS,
} from "@/lib/builder/prompt-limits";
import { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import { mergeDossierIdCapabilities } from "@/lib/builder/dossier-id-request";
import {
  createServerAutoBriefSignal,
  shouldRunServerAutoBrief,
} from "@/lib/builder/server-auto-brief-policy";
import { readCustomerIntentForPrompt, readOriginalCustomerPrompt } from "@/lib/builder/customer-intent";
import { tryGenerateCustomerIntent, tryGenerateServerAutoBrief, type BriefTrace } from "@/lib/builder/site-brief-generation";
import type { OrchestrationInput } from "@/lib/gen/orchestrate";
import { skipsCustomerInterpretation } from "@/lib/gen/orchestrate/interpretation";
import { logInterpretationShadowDiff } from "@/lib/gen/orchestrate/interpretation-shadow";
import { splitStudioPageCopy, STUDIO_PAGE_COPY_GUIDANCE } from "@/lib/builder/studio-page-outline";
import { resolveAppProjectIdForRequest } from "@/lib/tenant";
import {
  checkProjectCapForFirstChat,
  createFirstChatWithinProjectCap,
} from "@/lib/projects/project-cap";
import {
  isPaidProjectTier,
  projectLimitResponseBody,
  type ProjectCapOwner,
  type ProjectLimitDenial,
} from "@/lib/projects/project-limit";
import { resolveConfiguredEnvKeys } from "./configured-env-keys";
import { requireNotBot } from "@/lib/bot-protection";
import { devLogAppend, devLogStartNewSite } from "@/lib/logging/dev-log";
import { debugLog } from "@/lib/utils/debug";
import {
  attachCreateChatPromptLogChatId,
  recordCreateChatPromptLog,
} from "./create-chat-prompt-log";
import { resolveModelSelection, resolveEngineModelId } from "@/lib/models/selection";
import {
  canonicalModelIdToOwnModelId,
  DEFAULT_MODEL_ID,
  MODEL_LABELS,
  getBuildProfileId,
  type CanonicalModelId,
} from "@/lib/models/catalog";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import {
  buildGenerationInputPackage,
  finalizeOrchestrationPrompts,
  prepareGenerationContext,
  resolveOrchestrationBase,
  writeOrchestrationDynamicDump,
} from "@/lib/gen/orchestrate";
import { getDossierById } from "@/lib/gen/dossiers";
import { getDefaultThinkingEnabled } from "@/lib/gen/default-thinking";
import { compressUrls } from "@/lib/gen/url-compress";
import { dumpOwnEngineCodegenFromFullSystem } from "@/lib/gen/prompt-dump";
import { getSystemPromptLengths } from "@/lib/gen/system-prompt";
import {
  isImageRequestAttachment,
  isVideoRequestAttachment,
  normalizeRequestAttachments,
  summarizeDesignReferences,
} from "@/lib/gen/request-metadata";
import { parseChatRequestMeta } from "./parse-chat-request-meta";
import { AGENT_ORDER_CAPACITY_MESSAGE, agentBuildOrderPart, appendAgentBuildReferences } from "@/lib/openclaw/agent-build-order";
import { getCurrentUser } from "@/lib/auth/auth";
import { completeBuildRequest, settleBuildRequest, acceptBuildRequest, bindBuildRequestChat, failBuildRequest, identifyBuildRequest, readBuildStopRequested, replayBuildRequest, validBuildRequestId, type BuildRequest } from "@/lib/db/services/build-request";
import {
  buildAuditBriefContext,
  buildAuditCodegenPrompt,
  deriveAuditInitHints,
  mergeRequestedCapabilities,
  resolveAuditHandoffDomain,
} from "@/lib/builder/audit-handoff";
import { resolveAuditHandoffForOwner } from "@/lib/builder/audit-handoff-resolve";
import { resolveKostnadsfriWizardSnapshotForOwner } from "@/lib/kostnadsfri/wizard-snapshot-resolve";
import { rehostAuditSourceImages } from "@/lib/media/rehost-remote-image";
import { logRequestKindClassification } from "./request-kind-log";
import { createCommitCreditsOnce, createUnbilledOrderRecorder } from "./credits-handler";
import { appendHydratedTextAttachmentExcerpts } from "@/lib/gen/attachment-text-hydrate";
import { resolveOwnEngineMaxSteps } from "@/lib/own-engine/resolve-max-steps";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import { createGuidedOrderChat, GuidedChatStartError, readGuidedChatStart } from "@/lib/db/services/guided-chat-start";
import type { PreparationOwner } from "@/lib/db/services/build-preparation";
import { preparedCreateRequest, type PreparedCreateRequest, type PreparedSketchDeps } from "@/lib/builder/preparation/to-create-request";
import { lockBriefPagesToSketch } from "@/lib/builder/preparation/sketch-build-plan";
import type { FrozenPreparation } from "@/lib/builder/preparation/types";
import { bindKostnadsfriCampaignInitialChat } from "@/lib/db/services/kostnadsfri-campaign";
import { resolveBuildIntentForMethod } from "@/lib/builder/build-intent";
import { buildOwnEngineGenerationStreamMeta } from "@/lib/own-engine/session/own-engine-build-session";
import { createOwnEnginePipelineAndGenerationStream } from "@/lib/own-engine/session/own-engine-pipeline-generation";
import {
  computePlanModePlannerPrompts,
  dumpPlanModePlannerPrompts,
  logPlanModeGenerationStart,
  resolvePlanModePlannerSettings,
} from "@/lib/own-engine/session/own-engine-plan-mode";
import { startTracedCreateChatPlanModeResponse } from "./create-chat-plan-mode-trace";
import { matchScaffold, scaffoldForExplicitIntent } from "@/lib/gen/scaffolds/matcher";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { shouldRequestBriefStarter } from "@/lib/gen/scaffolds/starter";
import { SCAFFOLD_OFF_BASELINE_ID } from "@/lib/gen/scaffolds/types";
import {
  createPreviewPrewarmLeaseKey,
  prewarmPreviewSession,
} from "@/lib/gen/preview/preview-prewarm";
import { inferCapabilities } from "@/lib/gen/capability-inference";
import {
  buildVariantHintsForBrief,
  canonicalDesignRequest,
  formatDesignVariantChoices,
  prepareInitDesignChoices,
} from "@/lib/gen/scaffold-variants/variant-hints";
import {
  acquireChatGenerationLock,
  bindChatGenerationLockToResponse,
  bindUserGenerationLockToResponse,
  chatGenerationLockFailureResponse,
  releaseChatGenerationLock,
  type ChatGenerationLock,
} from "@/lib/gen/stream/generation-lock";

/**
 * Init-only: mint the chat id, take the generation lock, then insert the row.
 * A fresh id cannot already be held, so the realistic failure is Redis
 * `unavailable` (503). Taking the lock first means that failure leaves no
 * `engine_chats` row. Follow-up locking is unchanged — it locks an existing id.
 *
 * SM-133: the INSERT runs inside the project-cap transaction. When this chat
 * would turn an empty project into one over the owner's cap, no row is written
 * and `project_limit` comes back instead.
 */
async function createChatAfterAcquiringInitLock(input: {
  projectId: string;
  guidedOrder: Awaited<ReturnType<typeof readGuidedChatStart>>;
  message: string;
  initOptions: Record<string, unknown>;
  model: string;
  modelTier: CanonicalModelId;
  systemPrompt?: string;
  scaffoldId?: string;
  /** Ägaren vars projekttak prövas och vars `/projects`-cache nollas (SM-133). */
  owner: ProjectCapOwner;
}): Promise<
  | {
      status: "acquired";
      chat: { id: string };
      lock: ChatGenerationLock;
    }
  | { status: "existing"; chatId: string }
  | { status: "held" | "unavailable" }
  | { status: "project_limit"; denial: ProjectLimitDenial }
> {
  const id = input.guidedOrder?.chatId ?? crypto.randomUUID();
  const lockResult = await acquireChatGenerationLock(id);
  if (lockResult.status !== "acquired") {
    return { status: lockResult.status };
  }
  try {
    const created = await createFirstChatWithinProjectCap({
      projectId: input.projectId,
      owner: input.owner,
      createChat: async (database) => {
        const insertChat = () => chatRepo.createChat(input.projectId, input.model, input.systemPrompt, input.scaffoldId, {
          id, database, modelTier: input.modelTier,
        });
        if (input.guidedOrder) {
          return createGuidedOrderChat(input.guidedOrder, input.message, database, insertChat, input.initOptions);
        }
        return { status: "created" as const, chat: await insertChat() };
      },
    });
    if (created.status === "project_limit") {
      await releaseChatGenerationLock(lockResult.lock).catch(() => {});
      return { status: "project_limit", denial: created.denial };
    }
    if (created.chat.status === "existing") {
      if (created.chat.pendingMessage) {
        if (id === created.chat.chatId && input.message === created.chat.pendingMessage) {
          return { status: "acquired", chat: { id }, lock: lockResult.lock };
        }
        await releaseChatGenerationLock(lockResult.lock);
        return { status: "held" };
      }
      await releaseChatGenerationLock(lockResult.lock);
      return created.chat;
    }
    // createFirstChatWithinProjectCap nollar /projects-cachen efter commit.
    return { status: "acquired", chat: created.chat.chat, lock: lockResult.lock };
  } catch (error) {
    await releaseChatGenerationLock(lockResult.lock).catch(() => {});
    throw error;
  }
}

type PreparedStart = PreparedCreateRequest & {
  owner: PreparationOwner; key: string; sourcePhotos?: ReturnType<typeof normalizeRequestAttachments>;
  heroPhotoUrl?: string;
};

const PREPARATION_REFUSALS = {
  not_latest: "Det finns en senare bekräftad version av byggunderlaget. Bygg från den.",
  unconfirmed_changes: "Byggunderlaget har ändrats efter bekräftelsen. Bekräfta det igen innan bygget.",
  facts_changed: "Företagsuppgifterna har ändrats sedan bekräftelsen. Bekräfta byggunderlaget igen.",
  already_started: "Ett bygge från den här bekräftelsen pågår redan eller är klart.",
  empty_prompt: "Byggunderlaget saknar beställningstext. Skriv vad som ska byggas och bekräfta igen.",
  capacity: "Beställningen med era krav är för lång för ett bygge. Korta texten eller kraven och bekräfta igen.",
  sketch_rejected: "Skissen kan inte byggas som den är. Ändra det som står nedan och bekräfta igen.",
  sources_changed: "Ett eller flera block i skissen har ändrats sedan bekräftelsen. Bekräfta byggunderlaget igen, så byggs de nya versionerna.",
  sources_unreadable: "Vi kunde inte läsa skissens block just nu. Försök igen om en stund. Inget har dragits och bekräftelsen gäller fortfarande.",
  unsupported_entry: "Den här sajten kommer från ert mejl och byggs vidare i chatten här i byggaren. Ett bygge från byggunderlaget går inte att starta för den ännu. Inget har dragits.",
} as const;

const preparationRefusal = (status: number, reason: string, message: string, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ reason, message, ...extra }, { status });

/**
 * L2 PR C: a start from the project's latest confirmed revision. Runs after
 * the receipt replay, so the same order key replays instead of claiming
 * again. The claim names the order key; the request is then replaced by the
 * frozen basis (`preparedCreateRequest`). A refusal writes no receipt, so it
 * never locks the revision.
 *
 * With a sketch (L4 PR F) the frozen sources are read again before the
 * credits and the receipt (`readPreparedSketchDeps`), and a plan that refuses
 * is 409 `preparation_sketch_rejected` with the plan's texts.
 */
async function claimPreparedStart(input: {
  ownerUserId: string | null;
  buildRequest: BuildRequest | null;
  projectId: string;
  revision: number;
  client: Parameters<typeof preparedCreateRequest>[1];
}): Promise<{ response: Response } | { start: PreparedStart }> {
  if (!input.ownerUserId) {
    return { response: preparationRefusal(401, "unauthorized", "Logga in för att bygga från byggunderlaget.") };
  }
  const key = input.buildRequest?.key;
  if (!key) {
    return { response: preparationRefusal(400, "preparation_requires_build_request_id", "Bygget saknar beställnings-id.") };
  }
  // Leverans 5 PR O: an invitation's project already has its chat, and its free first build runs as the
  // campaign's follow-up there (`quickStart`). Here it would get a second chat on ordinary credits, so it is
  // refused before the claim, the chat and the credits. Loaded on use, like the service below.
  const campaign = await import("@/lib/db/services/kostnadsfri-preparation-prefill");
  if (await campaign.isCampaignInvitationProject(input.projectId)) {
    return { response: preparationRefusal(409, "preparation_unsupported_entry", PREPARATION_REFUSALS.unsupported_entry) };
  }
  const owner: PreparationOwner = { userId: input.ownerUserId, projectId: input.projectId };
  // Loaded on use: the module binds the database client at import, and an ordinary start never needs it.
  const service = await import("@/lib/db/services/build-preparation");
  const claimed = await service.claimPreparationStart(owner, { revision: input.revision, buildRequestKey: key });
  if (!claimed.ok) {
    if (claimed.reason === "not_found") {
      return { response: preparationRefusal(404, "preparation_not_found", "Det bekräftade byggunderlaget hittades inte.") };
    }
    return { response: preparationRefusal(409, `preparation_${claimed.reason}`, PREPARATION_REFUSALS[claimed.reason],
      claimed.startedBy ? { startedBy: claimed.startedBy } : {}) };
  }
  const sketch = await readPreparedSketchDeps(claimed.frozen, service);
  if ("response" in sketch) return sketch;
  const mapped = preparedCreateRequest(claimed.frozen, input.client, input.projectId, sketch.deps);
  if (!mapped.ok) {
    return { response: preparationRefusal(409, `preparation_${mapped.reason}`, PREPARATION_REFUSALS[mapped.reason],
      mapped.reason === "sketch_rejected" ? { items: mapped.items } : {}) };
  }
  const photos = claimed.frozen.basis.sourcePhotos;
  if (photos?.length) {
    try {
      const { resolveSourcePhotos } = await import("@/lib/builder/preparation/source-photos.server");
      const sourcePhotos = await resolveSourcePhotos(photos, owner);
      if (!sourcePhotos) return { response: preparationRefusal(409, "preparation_photos_changed",
        "En vald bild är inte längre tillgänglig i projektet. Ta bort den eller välj om bilden. Inget har dragits.") };
      const heroPhotoUrl = sourcePhotos[photos.findIndex((photo) => photo.hero)]?.url;
      return { start: { ...mapped.request, owner, key, sourcePhotos, heroPhotoUrl } };
    } catch {
      return { response: preparationRefusal(503, "preparation_photos_unreadable",
        "Bilderna gick inte att kontrollera just nu. Försök igen. Inget har dragits.") };
    }
  }
  return { start: { ...mapped.request, owner, key } };
}

/**
 * A sketch's start (L4 PR F): the dossier catalogue, and the frozen sources
 * read again, before the credits and the receipt. A changed block is 409
 * `preparation_sources_changed` (the customer confirms again, no model call);
 * a read that fails is our failure, 503 `preparation_sources_unreadable`, with
 * nothing charged and nothing locked: the claim without a receipt is taken
 * over by the next start (G1, G2, G8). Without a sketch nothing is loaded.
 */
async function readPreparedSketchDeps(
  frozen: FrozenPreparation,
  service: Pick<typeof import("@/lib/db/services/build-preparation"), "sketchDossierCatalogue" | "PREPARATION_SOURCES_TIMEOUT_MS">,
): Promise<{ response: Response } | { deps: PreparedSketchDeps | undefined }> {
  if (!frozen.basis.sketch) return { deps: undefined };
  let sourceSeeds: string | null = null;
  if (frozen.sources) {
    let read: import("@/lib/builder/preparation/sources.server").ReadSourceSeedsResult;
    try {
      const { readSourceSeeds } = await import("@/lib/builder/preparation/sources.server");
      read = await readSourceSeeds(frozen.sources, AbortSignal.timeout(service.PREPARATION_SOURCES_TIMEOUT_MS));
    } catch (error) {
      console.warn("[preparation] Sources unreadable at start", error);
      read = { ok: false, reason: "sources_unreadable", items: [] };
    }
    if (!read.ok) {
      return { response: read.reason === "sources_changed"
        ? preparationRefusal(409, "preparation_sources_changed", PREPARATION_REFUSALS.sources_changed,
            { items: read.items, revision: frozen.revision })
        : preparationRefusal(503, "preparation_sources_unreadable", PREPARATION_REFUSALS.sources_unreadable,
            { items: read.items }) };
    }
    sourceSeeds = read.seeds;
  }
  return { deps: { ...(await service.sketchDossierCatalogue()), sourceSeeds } };
}

/** Shared create handler (SSE). Used by `POST` and by sync `POST /chats` JSON adapter. */
export async function handleCreateChatStreamPost(req: Request): Promise<Response> {
  return withRateLimit(req, "chat:create", async () =>
    // Etablerar ägarkontexten för HELA genereringen: brief, scaffold-embeddings,
    // codegen, verifier och RepairGate hamnar på rätt chat/användare utan att
    // varje mellanliggande funktion behöver bära id:n.
    runWithGenerationWork((generationComplete) => runWithLlmUsageContext({}, async () => {
      const requestStartedAt = Date.now();
      const requestId = req.headers.get("x-vercel-id") || "unknown";
      const session = ensureSessionIdFromRequest(req);
      const sessionId = session.sessionId;
      setLlmUsageContext({ sessionId });
      const attachSessionCookie = (response: Response) => {
        const setCookies =
          session.setCookies ?? (session.setCookie ? [session.setCookie] : []);
        for (const setCookie of setCookies) {
          response.headers.append("Set-Cookie", setCookie);
        }
        return response;
      };
      const reopenGuidedChat = (chatId: string) =>
        attachSessionCookie(NextResponse.json({ id: chatId, reusedGuidedChat: true }));
      let acquiredGenerationLock: ChatGenerationLock | null = null;
      let acquiredUserGenerationLock: ChatGenerationLock | null = null;
      let acceptedBuildRequest: BuildRequest | null = null;
      let generationStarted = false;
      const runGeneration = async () => {
      try {
        const botError = requireNotBot(req);
        if (botError) return attachSessionCookie(botError);

        const body = await req.json().catch(() => ({}));

        const validationResult = createChatSchema.safeParse(body);
        if (!validationResult.success) {
          return attachSessionCookie(
            NextResponse.json(
              { error: "Validation failed", details: validationResult.error.issues },
              { status: 400 },
            ),
          );
        }

        const { message: submittedMessage, ...submittedOptions } = validationResult.data;
        if (!validBuildRequestId(req.headers.get("x-build-request-id"))) return attachSessionCookie(NextResponse.json({ error: "invalid_build_request_id" }, { status: 400 }));
        const submittedMeta = parseChatRequestMeta(submittedOptions.meta);
        // Alina's order over a cap is refused whole before the project, claim,
        // chat or credits, as in a follow-up (`chat-message-stream/handler.ts`).
        if (submittedMeta.buildOrderRejection) {
          return attachSessionCookie(NextResponse.json({
            error: submittedMeta.buildOrderRejection.reason,
            message: AGENT_ORDER_CAPACITY_MESSAGE,
            overflow: submittedMeta.buildOrderRejection.overflow,
          }, { status: 422 }));
        }
        if (submittedOptions.meta?.buildOrder?.registryChoice) {
          return attachSessionCookie(NextResponse.json({
            error: "registry_choice_requires_version",
            message: "Välj registerblocket från en sparad sajtversion.",
          }, { status: 409 }));
        }
        // Resolve ownership before rehosting audit media, paid enrichment or
        // scaffold work. Reuse this exact project throughout both paths.
        const projectIdForChat = await resolveAppProjectIdForRequest(
          req,
          { appProjectId: submittedMeta.appProjectId, projectId: submittedOptions.projectId },
          { sessionId },
        );
        if (!projectIdForChat) {
          return attachSessionCookie(
            NextResponse.json(
              { error: `${submittedMeta.planMode ? "Plan mode" : "Own-engine generation"} requires a valid app project id. Create or resolve a project before retrying.` },
              { status: 400 },
            ),
          );
        }
        const ownerUser = await getCurrentUser(req).catch(() => null);
        let buildRequest = ownerUser ? identifyBuildRequest(req, ownerUser.id, projectIdForChat, validationResult.data) : null;
        const replay = await replayBuildRequest(buildRequest);
        if (replay) return attachSessionCookie(replay);
        // L2 PR C: only with `meta.preparation`. The frozen basis replaces the request; no guided order mixes in.
        const preparedClaim = submittedMeta.preparation
          ? await claimPreparedStart({ ownerUserId: ownerUser?.id ?? null, buildRequest, projectId: projectIdForChat,
              revision: submittedMeta.preparation.revision, client: submittedOptions })
          : null;
        if (preparedClaim && "response" in preparedClaim) return attachSessionCookie(preparedClaim.response);
        const prepared = preparedClaim?.start ?? null;
        let guidedOrder = prepared ? null : await readGuidedChatStart(projectIdForChat, ownerUser?.id ?? null, submittedMeta.promptHandoffId);
        if (guidedOrder?.chatId && !guidedOrder.pendingMessage) return reopenGuidedChat(guidedOrder.chatId);
        const pendingMessage = guidedOrder?.pendingMessage;
        let options = prepared?.options ?? submittedOptions;
        if (pendingMessage && guidedOrder?.resumeOptions !== undefined) {
          const saved = guidedOrder.resumeOptions;
          if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new GuidedChatStartError(409);
          const restored = createChatSchema.safeParse({ ...saved, message: pendingMessage });
          if (!restored.success) throw new GuidedChatStartError(409);
          options = restored.data;
        }
        const message = pendingMessage ?? prepared?.message ?? submittedMessage;
        const studioOrder = splitStudioPageCopy(message);
        const proposedMessage = studioOrder?.customerPrompt ?? message;
        const { attachments, projectId, system, modelId = DEFAULT_MODEL_ID, thinking, imageGenerations,
          materializeImages, chatPrivacy, meta } = options;
        const requestAttachments = prepared?.sourcePhotos ? [...prepared.sourcePhotos] : normalizeRequestAttachments(attachments);
        let parsedMeta = parseChatRequestMeta(meta);
        const explicitOriginal = readOriginalCustomerPrompt(parsedMeta, "");
        const customerMessage = explicitOriginal || proposedMessage;
        const originalCustomerPrompt = customerMessage;
        // SM-133: första chatten gör ett tomt projekt startat. Pröva taket innan
        // brief, krediter och bygge; den låsta kontrollen vid INSERT stänger
        // fönstret mellan två flikar som startar samtidigt.
        const earlyProjectCap = await checkProjectCapForFirstChat(projectIdForChat, {
          userId: ownerUser?.id ?? null,
          sessionId,
          isPaidUser: isPaidProjectTier(ownerUser),
        });
        if (!earlyProjectCap.allowed) {
          return attachSessionCookie(
            NextResponse.json(projectLimitResponseBody(earlyProjectCap), { status: 403 }),
          );
        }
        const auditPayload = await resolveAuditHandoffForOwner({
          promptHandoffId: parsedMeta.promptHandoffId,
          userId: ownerUser?.id ?? null,
          sessionId,
        });
        const wizardSnapshot = auditPayload
          ? null
          : await resolveKostnadsfriWizardSnapshotForOwner({
              promptHandoffId: parsedMeta.promptHandoffId,
              userId: ownerUser?.id ?? null,
              sessionId,
            });
        const auditHints = auditPayload ? deriveAuditInitHints(auditPayload) : null;
        // A technical or preserved payload skips the customer interpretation on
        // purpose and keeps today's capability path (F1 on #2068).
        const skipsInterpretationForTurn = skipsCustomerInterpretation({
          technical: Boolean(parsedMeta.promptSourceTechnical),
          preservePayload: Boolean(parsedMeta.promptSourcePreservePayload),
          explicitOriginal: Boolean(explicitOriginal),
        });
        // PR-5 (`auditCapabilities`): on `interpretation` the analysis seeds no
        // capability from its words; the brief reads the analysis facts, and the
        // seeds only become suggestions in the decision. Only when the decision
        // selects capabilities (`capabilityDetection = interpretation`), or the
        // seeds would be lost on today's path.
        const auditCapabilitiesMode = auditPayload ? getInterpretationMode("auditCapabilities") : "keyword";
        const auditDecidable = !skipsInterpretationForTurn &&
          getInterpretationMode("capabilityDetection") === "interpretation";
        const auditInterpreted = auditCapabilitiesMode === "interpretation" && auditDecidable;
        const auditSeedsCapabilities = !auditInterpreted;
        // The shadow logs only what `interpretation` would really drop: on a
        // technical or preserved turn, or without the decision, the seeds stay.
        if (auditPayload && auditCapabilitiesMode === "shadow" && auditDecidable) {
          logInterpretationShadowDiff({
            point: "auditCapabilities",
            source: "fallback",
            keyword: auditHints?.requestedCapabilities ?? [],
            interpretation: [],
          });
        }
        const auditContext = auditPayload
          ? buildAuditBriefContext(auditPayload, { seedCapabilities: auditSeedsCapabilities })
          : undefined;
        const codegenMessage = auditPayload ? buildAuditCodegenPrompt(auditPayload) : proposedMessage;
        if (auditHints) {
          parsedMeta = {
            ...parsedMeta,
            pageCountHint: parsedMeta.pageCountHint ?? auditHints.pageCountHint,
            styleKeywordsHint: parsedMeta.styleKeywordsHint.length
              ? parsedMeta.styleKeywordsHint
              : auditHints.styleKeywordsHint,
            toneKeywordsHint: parsedMeta.toneKeywordsHint.length
              ? parsedMeta.toneKeywordsHint
              : auditHints.toneKeywordsHint,
            colorModeHint: parsedMeta.colorModeHint ?? auditHints.colorModeHint,
            themeColors: parsedMeta.themeColors ?? auditHints.themeColors,
          };
        }
        if (auditPayload?.source_images?.length && requestAttachments.length === 0) {
          const rehosted = await rehostAuditSourceImages({
            images: auditPayload.source_images,
            userId: ownerUser?.id ?? null,
          });
          requestAttachments.push(...rehosted);
        }
        const modelSelection = resolveModelSelection({
          requestedModelId: modelId,
          requestedModelTier: parsedMeta.modelTier,
          fallbackTier: DEFAULT_MODEL_ID,
        });
        const resolvedModelId = modelSelection.modelId;
        const resolvedModelTier = modelSelection.modelTier;
        const metaBuildMethod = parsedMeta.buildMethod;
        const metaBuildIntent = parsedMeta.buildIntent;
        const metaPromptSourceKind = parsedMeta.promptSourceKind;
        const metaPromptSourceTechnical = parsedMeta.promptSourceTechnical;
        const metaPromptSourcePreservePayload = parsedMeta.promptSourcePreservePayload;
        const metaPlanMode = parsedMeta.planMode;
        const metaAppProjectId = parsedMeta.appProjectId;
        const promptOrchestration = orchestratePromptMessage({
          message: codegenMessage,
          buildMethod: metaBuildMethod,
          buildIntent: metaBuildIntent,
          isFirstPrompt: true,
          attachmentsCount: requestAttachments.length,
          hardCap: MAX_PROMPT_HANDOFF_CHARS,
          promptSourceKind: metaPromptSourceKind,
          promptSourceTechnical: metaPromptSourceTechnical,
          promptSourcePreservePayload: metaPromptSourcePreservePayload,
        });
        const strategyMeta = promptOrchestration.strategyMeta;
        // Content approved in the sketch reaches the model without becoming input to feature and route detection.
        // So do a locked sketch's order text and its sources' seeds (L4 PR F): never read for dossiers or routes.
        let optimizedMessage = [promptOrchestration.finalMessage, studioOrder?.pageCopy,
          prepared?.sketch?.orderText, prepared?.sketch?.sourceSeeds,
          prepared?.sourcePhotos?.length && [
            "APPROVED CUSTOMER PHOTOS. Use the exact URLs in the numbered list, in gallery order.",
            ...(prepared.heroPhotoUrl ? [
              `CUSTOMER-SELECTED HERO: ${prepared.heroPhotoUrl} MUST be the main visible image at the top of the homepage on desktop and mobile. Keep its original place in the gallery too. This overrides any suggested hero image.`,
            ] : []),
            "If there is a gallery, use exactly these photos as its items, even if fewer than six. No examples, stock, placeholders, duplicates or links to the old site. Never fetch any other source photo.",
            ...prepared.sourcePhotos.map(({ url }, index) => `Photo ${index + 1}: ${url}`),
          ].join("\n"),
        ].filter(Boolean).join("\n\n");
        const trimmedSystemPrompt = [system?.trim(), studioOrder && STUDIO_PAGE_COPY_GUIDANCE].filter(Boolean).join("\n\n");
        const hasSystemPrompt = Boolean(trimmedSystemPrompt);
        const resolvedThinking =
          typeof thinking === "boolean" ? thinking : getDefaultThinkingEnabled();
        const resolvedImageGenerations =
          typeof imageGenerations === "boolean" ? imageGenerations : true;
        const resolvedChatPrivacy = chatPrivacy ?? "private";
        if (
          message.length > WARN_CHAT_MESSAGE_CHARS ||
          optimizedMessage.length > WARN_CHAT_MESSAGE_CHARS ||
          trimmedSystemPrompt.length > WARN_CHAT_SYSTEM_CHARS
        ) {
          devLogAppend("in-progress", {
            type: "prompt.size.warning",
            messageLength: optimizedMessage.length,
            originalMessageLength: message.length,
            systemLength: trimmedSystemPrompt.length,
            warnMessageChars: WARN_CHAT_MESSAGE_CHARS,
            warnSystemChars: WARN_CHAT_SYSTEM_CHARS,
          });
        }
        const creditContext = {
          modelId: resolvedModelId,
          thinking: resolvedThinking,
          imageGenerations: resolvedImageGenerations,
          attachmentsCount: requestAttachments.length,
        };
        const campaignProjectId = !metaPlanMode ? projectIdForChat : null;
        const creditCheck = await prepareGenerationCredits(req, "prompt.create", creditContext, {
          sessionId,
          allowFreeGeneration: !metaPlanMode,
          fixedPriceOnly: Boolean(metaPlanMode),
          campaignProjectId,
          campaignPhase: "initial",
          // Planläget räknas inte mot kampanjen, men ett kreditavslag i ett
          // kampanjprojekt ska visas som före H25. Bara för fältet i 402-svaret.
          campaignRefusalProjectId: metaPlanMode ? projectIdForChat : null,
          // D04, point B: a new build order waits out the account's quality-gate build block.
          // B1 on #2290: and the guard on our cost after the account's gate stops on our tooling.
        }, { qualityGateBuildBlock: !metaPlanMode, ourCostBuildBlock: !metaPlanMode });
        if (!creditCheck.ok) {
          if (guidedOrder) {
            const latest = await readGuidedChatStart(projectIdForChat, guidedOrder.userId, guidedOrder.id);
            if (latest?.chatId && !latest.pendingMessage) return reopenGuidedChat(latest.chatId);
          }
          return attachSessionCookie(creditCheck.response);
        }
        acquiredUserGenerationLock = creditCheck.generationLock;
        buildRequest ??= identifyBuildRequest(req, creditCheck.user.id, projectIdForChat, validationResult.data);
        if (guidedOrder || !ownerUser) {
          guidedOrder = await readGuidedChatStart(projectIdForChat, creditCheck.user.id, guidedOrder?.id ?? parsedMeta.promptHandoffId);
          if (guidedOrder?.chatId && !guidedOrder.pendingMessage) return reopenGuidedChat(guidedOrder.chatId);
          if (guidedOrder?.pendingMessage && pendingMessage !== guidedOrder.pendingMessage) {
            // Another request committed between the early read and account admission. Its saved
            // inputs must be reloaded before doing provider work or pricing the retry.
            return attachSessionCookie(NextResponse.json({ error: "Beställningen har sparats. Försök bygga igen." }, { status: 409 }));
          }
        }
        // Once paid preparation can start, a lost response must only reopen this order.
        const accepted = await acceptBuildRequest(buildRequest, undefined, {
          userLock: acquiredUserGenerationLock, message, newSite: true,
          ...(prepared && { preparation: prepared.receipt }),
        });
        if (accepted) return attachSessionCookie(accepted);
        acceptedBuildRequest = buildRequest;
        // The claim and the receipt are two statements: a start whose confirmation got another live order
        // meanwhile fails its own receipt (the tail below would too) and builds nothing.
        if (prepared) {
          const service = await import("@/lib/db/services/build-preparation");
          const otherOrder = await service.findOtherLivePreparationOrder(prepared.owner, prepared.receipt.id, prepared.key);
          if (otherOrder) {
            await failBuildRequest(buildRequest);
            return attachSessionCookie(preparationRefusal(409, "preparation_already_started", PREPARATION_REFUSALS.already_started,
              otherOrder.requestKey ? { startedBy: otherOrder.requestKey } : {}));
          }
          // R1 (G7): a confirmation under a new id may have moved the draft's pointer before this receipt existed.
          if (!await service.holdPreparationAfterAdmission(prepared.owner, prepared.receipt.id, prepared.key)) {
            await failBuildRequest(buildRequest);
            return attachSessionCookie(preparationRefusal(409, "preparation_not_latest", PREPARATION_REFUSALS.not_latest));
          }
        }
        // H24: the build runs on when the customer leaves; Avbryt reaches it through the receipt.
        if (buildRequest) watchGenerationStop(buildRequest.id, () => readBuildStopRequested(buildRequest));
        // `prepareGenerationCredits` holds account admission through the response.
        // Pricing is still only an eligibility check. Prewarm is deliberately
        // lease-bound by the canonical rate-limit subject (verified user, else
        // trusted IP; never the rotatable guest cookie), so an aborted stream
        // cannot repeatedly consume host install capacity before settlement.
        const prewarmLeaseKey = createPreviewPrewarmLeaseKey(req, {
          userId: creditCheck.user.id,
        });
        setLlmUsageContext({
          userId: creditCheck.user.id,
        });
        optimizedMessage = await appendHydratedTextAttachmentExcerpts(
          optimizedMessage,
          requestAttachments,
          { signal: generationAbortSignal(req) },
        );

        const clientBriefFromMeta = parsedMeta.brief;
        const assistModelHint = parsedMeta.promptAssistModel;

        // Compare a shortlist inside the existing Deep Brief call. Explicit
        // choices stay pinned, and Scaffold: Av offers no scaffold variants.
        const scaffoldModeIsOff = parsedMeta.scaffoldMode === "off";
        const preMatchScaffoldRaw = scaffoldModeIsOff
          ? metaBuildIntent === "template" ? null : getScaffoldById(SCAFFOLD_OFF_BASELINE_ID)
          : parsedMeta.scaffoldMode === "manual" && parsedMeta.scaffoldId
            ? getScaffoldById(parsedMeta.scaffoldId)
            : matchScaffold(customerMessage, metaBuildIntent);
        // Same intent guard orchestration applies (`resolve-base`). Without it an
        // explicit Hemsida choice could still let app vocabulary steer the Deep
        // Brief toward `dashboard`, while orchestration rejects that scaffold and
        // generates against the website default — brief and codegen would describe
        // different projects.
        // Fixed entry-method intent and manual selection also bind prematch.
        // Query the existing method owner instead of copying its method list.
        const methodFixesIntent =
          resolveBuildIntentForMethod(metaBuildMethod, "website") ===
          resolveBuildIntentForMethod(metaBuildMethod, "app");
        const preMatchScaffold =
          parsedMeta.buildIntentExplicit || methodFixesIntent || parsedMeta.scaffoldMode === "manual"
          ? scaffoldForExplicitIntent(preMatchScaffoldRaw, metaBuildIntent)
          : preMatchScaffoldRaw;
        const designRequest = canonicalDesignRequest(parsedMeta, customerMessage);
        const briefBuildChoices = {
          ...parsedMeta.initBuildChoices,
          variantId: scaffoldModeIsOff ? undefined : parsedMeta.initBuildChoices?.variantId,
          buildIntent: parsedMeta.buildIntentExplicit && metaBuildIntent !== "template" ? metaBuildIntent : undefined,
          scaffoldId: parsedMeta.scaffoldMode === "manual" ? parsedMeta.scaffoldId ?? undefined : undefined,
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
        const requestStarter = shouldRequestBriefStarter({
          scaffoldMode: parsedMeta.scaffoldMode, buildIntent: metaBuildIntent,
        });
        const { pinned, candidates: designCandidates } = prepareInitDesignChoices(
          preMatchScaffold, designRequest, briefBuildChoices, { starterRequested: requestStarter },
        );
        const preMatchVariant = pinned ?? designCandidates[0] ?? null;
        const variantHints = buildVariantHintsForBrief(preMatchScaffold, pinned, designRequest);
        const buildChoicesText = formatBriefBuildChoicesForPrompt(briefBuildChoices, variantHints);
        const variantHintsText = [
          // L4 PR F: the brief plans from the locked sketch's pages and sections, in the same call.
          prepared?.sketch?.briefOutline,
          buildChoicesText,
          formatDesignVariantChoices(designCandidates),
        ].filter(Boolean).join("\n\n") || undefined;
        const initCapabilities = inferCapabilities(customerMessage);
        const initCapabilityDetection = mergeDossierIdCapabilities(
          detectFollowUpCapabilities(customerMessage, { mode: "init" }),
          customerMessage,
          (id) => getDossierById(id)?.capability ?? null,
        );
        let serverAutoBrief: Record<string, unknown> | null = null;
        let serverAutoBriefModel: string | null = null;
        let serverAutoBriefTrace: BriefTrace | null = null;
        let serverAutoBriefCandidate: unknown;
        if (
          shouldRunServerAutoBrief({
            hasClientBrief: Boolean(clientBriefFromMeta),
            promptSourceTechnical: metaPromptSourceTechnical,
            promptSourcePreservePayload: metaPromptSourcePreservePayload,
            promptType: strategyMeta.promptType,
            orchestrationReason: strategyMeta.reason,
            prompt: customerMessage,
            buildIntent: metaBuildIntent,
          })
        ) {
          const autoBriefStartedAt = Date.now();
          // H09: an attached document carries the content a short order leaves
          // open, so the brief must not fill it in by trade convention. Images
          // and videos can be mood references and keep the scope decision.
          const hasAttachedDocument = requestAttachments.some(
            (attachment) =>
              !isImageRequestAttachment(attachment) && !isVideoRequestAttachment(attachment),
          );
          const generated = await tryGenerateServerAutoBrief({
            prompt: customerMessage,
            originalCustomerPrompt,
            modelTier: resolvedModelTier,
            assistModelHint,
            // H15: facts stated in the wizard (or portal) before the first build.
            businessFacts: prepared ? prepared.businessFacts : await loadBusinessFactsForProject(projectIdForChat),
            imageGenerations: resolvedImageGenerations,
            signal: createServerAutoBriefSignal(generationAbortSignal(req)),
            variantHints: variantHintsText,
            auditContext,
            ...(hasAttachedDocument ? { allowExpansion: false } : {}),
            ...(requestStarter && { requestStarter: true, starterVariantHints: buildChoicesText }),
            ...(prepared && { extraHashFields: prepared.briefHashFields }),
          });
          if (generated) {
            serverAutoBrief = generated.brief;
            serverAutoBriefModel = generated.modelUsed;
            serverAutoBriefTrace = generated.trace;
            serverAutoBriefCandidate = generated.interpretationCandidate;
            debugLog("orchestration", "Server auto brief applied", {
              durationMs: Date.now() - autoBriefStartedAt,
              modelUsed: serverAutoBriefModel,
              traceId: serverAutoBriefTrace.traceId,
              promptHash: serverAutoBriefTrace.promptHash,
              pages: Array.isArray(serverAutoBrief?.pages) ? serverAutoBrief.pages.length : 0,
            });
            devLogAppend("in-progress", {
              type: "orchestration.server_auto_brief",
              status: "applied",
              source: serverAutoBriefTrace.source,
              model: serverAutoBriefModel,
              traceId: serverAutoBriefTrace.traceId,
              promptHash: serverAutoBriefTrace.promptHash,
              durationMs: Date.now() - autoBriefStartedAt,
              pages: Array.isArray(serverAutoBrief?.pages) ? serverAutoBrief.pages.length : 0,
            });
          } else {
            debugLog("orchestration", "Server auto brief skipped or returned empty", {
              durationMs: Date.now() - autoBriefStartedAt,
            });
            devLogAppend("in-progress", {
              type: "orchestration.server_auto_brief",
              status: "skipped_or_empty",
              durationMs: Date.now() - autoBriefStartedAt,
            });
          }
        }
        // Filled only outside `keyword` (tryGenerateCustomerIntent calls back then;
        // on `interpretation` the brief's raw v2 customerIntent comes first).
        // A technical or preserved payload keeps today's capability path (the
        // safe default is for a failed interpretation, D2), and so does a site
        // analysis unless its seeds go through the decision; then they are
        // suggestions only and no customer order is interpreted (plan PR-5).
        const interpretsCustomer = !skipsInterpretationForTurn && !auditPayload;
        const interpretationShadow: Pick<
          OrchestrationInput,
          "interpretationCandidate" | "interpretationExempt" | "interpretationSuggestions"
        > = auditInterpreted
          ? { interpretationSuggestions: auditHints?.requestedCapabilities ?? [] }
          : interpretsCustomer ? {} : { interpretationExempt: true };
        if (interpretsCustomer && serverAutoBriefCandidate !== undefined) {
          interpretationShadow.interpretationCandidate = { value: serverAutoBriefCandidate, source: "brief" };
        }
        const customerIntent = interpretsCustomer
          ? readCustomerIntentForPrompt(serverAutoBrief?.customerIntent, originalCustomerPrompt) ??
            await tryGenerateCustomerIntent({
              originalCustomerPrompt,
              modelTier: resolvedModelTier,
              assistModelHint,
              signal: generationAbortSignal(req),
              onInterpretation: (value) => {
                interpretationShadow.interpretationCandidate = { value, source: "intent" };
              },
              // D2: keep why the safe default applies, beside any earlier candidate.
              onInterpretationFailure: (failure) => {
                const earlier = interpretationShadow.interpretationCandidate;
                interpretationShadow.interpretationCandidate = {
                  value: earlier?.value ?? null, source: earlier?.source ?? "intent", failure,
                };
              },
            })
          : null;
        let effectiveBrief = clientBriefFromMeta ?? serverAutoBrief;
        if (effectiveBrief && auditSeedsCapabilities && auditHints?.requestedCapabilities.length) {
          effectiveBrief = mergeRequestedCapabilities(
            effectiveBrief,
            auditHints.requestedCapabilities,
          );
        }
        // L4 PR F: the brief's pages are the sketch's, before the route plan reads them. Without a brief, nothing to lock.
        if (effectiveBrief && prepared?.sketch) effectiveBrief = lockBriefPagesToSketch(effectiveBrief, prepared.sketch);
        const briefQuality: "full" | "server-auto" | "none" = (() => {
          const clientQuality = clientBriefFromMeta?.briefQuality;
          if (clientQuality === "full" || clientQuality === "server-auto") return clientQuality;
          if (serverAutoBrief) return "server-auto";
          return "none";
        })();

        const creditUser = creditCheck.user;
        const commitCreditsOnce = createCommitCreditsOnce(creditCheck, {
          rejectIfNegativeFixedCommit: Boolean(metaPlanMode),
          briefUsageClaimKey: typeof clientBriefFromMeta?.usageClaimKey === "string"
            ? clientBriefFromMeta.usageClaimKey
            : null,
          // A charge without a version is found again by its order (H20).
          ...(buildRequest && { fixedChargeKey: buildRequest.id }),
        });

        let createChatPromptLogId: string | null = null;
        try {
          const metaPayload =
            meta && typeof meta === "object"
              ? (() => {
                  const copy = { ...(meta as Record<string, unknown>) };
                  delete copy.promptOriginal;
                  delete copy.promptFormatted;
                  delete copy.wizardSnapshot;
                  copy.promptStrategy = strategyMeta.strategy;
                  copy.promptType = strategyMeta.promptType;
                  copy.promptSource = strategyMeta.promptSource;
                  copy.promptBudgetTarget = strategyMeta.budgetTarget;
                  copy.promptOptimizedLength = strategyMeta.optimizedLength;
                  copy.promptReductionRatio = strategyMeta.reductionRatio;
                  copy.promptStrategyReason = strategyMeta.reason;
                  copy.promptComplexityScore = strategyMeta.complexityScore;
                  copy.serverAutoBriefGenerated = Boolean(serverAutoBrief);
                  copy.briefQuality = briefQuality;
                  if (serverAutoBriefModel) copy.serverAutoBriefModel = serverAutoBriefModel;
                  if (serverAutoBriefTrace) {
                    copy.serverAutoBriefTraceId = serverAutoBriefTrace.traceId;
                    copy.serverAutoBriefPromptHash = serverAutoBriefTrace.promptHash;
                  }
                  if (wizardSnapshot) copy.wizardSnapshot = wizardSnapshot;
                  return Object.keys(copy).length > 0 ? copy : null;
                })()
              : {
                  promptStrategy: strategyMeta.strategy,
                  promptType: strategyMeta.promptType,
                  promptSource: strategyMeta.promptSource,
                  promptBudgetTarget: strategyMeta.budgetTarget,
                  promptOptimizedLength: strategyMeta.optimizedLength,
                  promptReductionRatio: strategyMeta.reductionRatio,
                  promptStrategyReason: strategyMeta.reason,
                  promptComplexityScore: strategyMeta.complexityScore,
                  serverAutoBriefGenerated: Boolean(serverAutoBrief),
                  briefQuality,
                  ...(serverAutoBriefModel ? { serverAutoBriefModel } : {}),
                  ...(serverAutoBriefTrace
                    ? {
                        serverAutoBriefTraceId: serverAutoBriefTrace.traceId,
                        serverAutoBriefPromptHash: serverAutoBriefTrace.promptHash,
                      }
                    : {}),
                  ...(wizardSnapshot ? { wizardSnapshot } : {}),
                };
          const metaObj =
            meta && typeof meta === "object" ? (meta as Record<string, unknown>) : null;
          const promptOriginal =
            typeof metaObj?.promptOriginal === "string"
              ? String(metaObj.promptOriginal)
              : (message ?? null);
          const promptFormatted =
            typeof metaObj?.promptFormatted === "string"
              ? String(metaObj.promptFormatted)
              : (optimizedMessage ?? null);
          createChatPromptLogId = await recordCreateChatPromptLog({
            userId: creditUser?.id || null,
            sessionId,
            appProjectId: metaAppProjectId || null,
            v0ProjectId: projectId ?? null,
            chatId: null,
            promptOriginal,
            promptFormatted,
            systemPrompt: trimmedSystemPrompt || null,
            promptAssistModel: parsedMeta.promptAssistModel,
            promptAssistDeep: parsedMeta.promptAssistDeep,
            buildIntent: metaBuildIntent,
            buildMethod: metaBuildMethod,
            modelTier: resolvedModelTier,
            imageGenerations: resolvedImageGenerations,
            thinking: resolvedThinking,
            attachmentsCount: requestAttachments.length,
            meta: metaPayload,
          });
        } catch (error) {
          console.warn("[prompt-log] Failed to record prompt log:", error);
        }

        const buildProfileId = getBuildProfileId(resolvedModelTier);
        debugLog("build", "Chat stream request", {
          buildProfileId,
          buildProfileLabel: MODEL_LABELS[resolvedModelTier],
          internalModelSelection: resolvedModelTier,
          enginePath: "own-engine",
          engineModel: canonicalModelIdToOwnModelId(resolvedModelTier),
          promptLength: optimizedMessage.length,
          originalPromptLength: message.length,
          attachments: requestAttachments.length,
          systemProvided: hasSystemPrompt,
          systemApplied: hasSystemPrompt,
          systemIgnored: false,
          thinking: resolvedThinking,
          imageGenerations: resolvedImageGenerations,
          chatPrivacy: resolvedChatPrivacy,
          promptStrategy: strategyMeta.strategy,
          promptType: strategyMeta.promptType,
        });
        devLogStartNewSite({
          message: optimizedMessage,
          modelId: resolvedModelId,
          thinking: resolvedThinking,
          imageGenerations: resolvedImageGenerations,
          projectId,
          slug: metaBuildMethod || metaBuildIntent || undefined,
        });
        devLogAppend("in-progress", {
          type: "comm.request.create",
          modelId: resolvedModelId,
          modelTier: resolvedModelTier,
          buildProfileId,
          buildProfileLabel: MODEL_LABELS[resolvedModelTier],
          chatPrivacy: resolvedChatPrivacy,
          buildIntent: metaBuildIntent,
          buildMethod: metaBuildMethod,
          message: optimizedMessage,
          slug: metaBuildMethod || metaBuildIntent || undefined,
          promptType: strategyMeta.promptType,
          // Plan 03 (short): mirror promptSource into the init devlog so
          // observability gets the same auto-repair vs user discriminator
          // on init as it does on follow-ups (init is always "user" today
          // since autofix only fires on existing chats, but we surface the
          // field uniformly).
          promptSource: strategyMeta.promptSource,
          promptStrategy: strategyMeta.strategy,
          promptBudgetTarget: strategyMeta.budgetTarget,
          originalLength: strategyMeta.originalLength,
          optimizedLength: strategyMeta.optimizedLength,
          reductionRatio: strategyMeta.reductionRatio,
          strategyReason: strategyMeta.reason,
          attachmentsCount: requestAttachments.length,
          thinking: resolvedThinking,
          imageGenerations: resolvedImageGenerations,
        });
        logRequestKindClassification({
          message,
          operation: parsedMeta.engineOperation,
          generationKind: "init",
        });
        debugLog("orchestration", "Create chat prompt assist + strategy (request meta)", {
          promptAssistModel: parsedMeta.promptAssistModel,
          promptAssistDeep: parsedMeta.promptAssistDeep,
          promptStrategy: strategyMeta.strategy,
          promptType: strategyMeta.promptType,
        });

        // ── Plan Mode Path ────────────────────────────────────────────────
        if (metaPlanMode) {
          const plannerSettings = resolvePlanModePlannerSettings(
            resolvedModelTier,
            resolvedThinking,
          );
          const planModel = plannerSettings.modelId;
          const engineIntent = metaBuildIntent;
          const planBusinessFacts = prepared ? prepared.businessFacts : await loadBusinessFactsForProject(projectIdForChat);
          const planOrchestrationStartedAt = Date.now();
          const planOrchestration = await prepareGenerationContext({
            prompt: optimizedMessage,
            rawPrompt: customerMessage,
            originalCustomerPrompt,
            customerIntent,
            // 2026-04-22 follow-up audit: plan mode saknade tidigare samma
            // rå-signalpaket som huvudflödet fick i fix 07#1 — route-plan,
            // BuildSpec, contracts, capability- och scaffold-match drevs av
            // wrappad `optimizedMessage` i plan-LLM:n medan senare codegen
            // fick rå `message`. Det riskerade planner-vs-codegen-drift när
            // filkontext/bilagor i wrappen drog klassifiering åt annat håll.
            routePlanPrompt: customerMessage,
            buildSpecPrompt: customerMessage,
            contractsPrompt: customerMessage,
            scaffoldMatchPrompt: customerMessage,
            capabilitiesPrompt: customerMessage,
            capabilities: initCapabilities,
            requestedDossierCapabilities: initCapabilityDetection.capabilityIds,
            requestedCapabilityTiers: initCapabilityDetection.tierByCapability,
            buildIntent: engineIntent,
            buildMethod: metaBuildMethod,
            scaffoldMode: parsedMeta.scaffoldMode,
            scaffoldId: parsedMeta.scaffoldId,
            // Byggval (init controls): spegla huvudflödet så plan-läge får
            // samma route-plan, variantmatchning och BuildSpec som vanlig init.
            pageCountHint: parsedMeta.pageCountHint,
            // Samordnarbeslut 2026-12-10: en sajtanalys planerar sidor som före
            // första byggets standard på en sida, för kundens sajt har redan sidor.
            ...(auditPayload && { firstBuildPageCount: null }),
            styleKeywordsHint: parsedMeta.styleKeywordsHint.length
              ? parsedMeta.styleKeywordsHint
              : undefined,
            toneKeywordsHint: parsedMeta.toneKeywordsHint.length
              ? parsedMeta.toneKeywordsHint
              : undefined,
            styleChoiceHint: parsedMeta.styleChoiceHint,
            colorModeHint: parsedMeta.colorModeHint,
            buildIntentExplicit: parsedMeta.buildIntentExplicit,
            initBuildChoices: parsedMeta.initBuildChoices,
            complexityHint: parsedMeta.complexityHint,
            brief: effectiveBrief,
            themeColors: parsedMeta.themeColors,
            // Samma paritet för custom instructions (bär även Byggvals
            // komplexitet/färgläge/ton-direktiv) — annars planerar plan-läget
            // utan direktiv som codegen sedan får.
            customInstructions: trimmedSystemPrompt || undefined,
            businessFacts: planBusinessFacts,
            variantHintId: preMatchVariant?.id ?? null,
            variantBriefCandidateIds: designCandidates.map(({ id }) => id),
            promptStrategyMeta: strategyMeta,
            // Bug 04#3 (2026-04-22 audit): plan mode skickade tidigare inte
            // engineModelId/lifecycleStage. Det gav divergent BuildSpec mellan
            // planerings-LLM (200k-baseline, default livscykel) och faktisk
            // codegen (1M-fönster + F2/F3). Spegla samma fält som huvudflödet.
            engineModelId: resolveEngineModelId(resolvedModelTier),
            lifecycleStage: parsedMeta.lifecycleStage,
          }, { includeRemoteUiRecipes: false });
          debugLog("orchestration", "Plan mode orchestration prepared", {
            durationMs: Date.now() - planOrchestrationStartedAt,
            qualityTarget: planOrchestration.buildSpec.qualityTarget,
            contextPolicy: planOrchestration.buildSpec.contextPolicy,
            scaffoldId: planOrchestration.resolvedScaffold?.id ?? null,
          });

          const { planPreamble, planSystemPrompt } =
            computePlanModePlannerPrompts(planOrchestration);
          dumpPlanModePlannerPrompts(
            planPreamble,
            planOrchestration,
            planSystemPrompt,
            "POST /api/engine/chats/stream",
          );
          logPlanModeGenerationStart({
            planModel,
            promptLength: optimizedMessage.length,
            scaffoldId: planOrchestration.resolvedScaffold?.id ?? null,
            resolvedThinking: plannerSettings.thinking,
          });

          const plannerChatDbStartedAt = Date.now();
          const plannerBoot = await createChatAfterAcquiringInitLock({
            guidedOrder, message, initOptions: submittedOptions,
            projectId: projectIdForChat,
            owner: {
              userId: creditCheck.user.id,
              sessionId,
              isPaidUser: isPaidProjectTier(creditCheck.user),
            },
            model: planModel,
            modelTier: resolvedModelTier,
            systemPrompt: planSystemPrompt,
            scaffoldId: planOrchestration.resolvedScaffold?.id,
          });
          if (plannerBoot.status === "existing") return reopenGuidedChat(plannerBoot.chatId);
          if (plannerBoot.status === "project_limit") {
            return attachSessionCookie(
              NextResponse.json(projectLimitResponseBody(plannerBoot.denial), { status: 403 }),
            );
          }
          if (plannerBoot.status !== "acquired") {
            return attachSessionCookie(chatGenerationLockFailureResponse(plannerBoot.status));
          }
          acquiredGenerationLock = plannerBoot.lock;
          const plannerChat = plannerBoot.chat;
          await bindBuildRequestChat(buildRequest, plannerChat.id, plannerBoot.lock);
          await attachCreateChatPromptLogChatId(createChatPromptLogId, plannerChat.id);
          if (!guidedOrder) await chatRepo.addMessage(plannerChat.id, "user", message, undefined,
            parsedMeta.buildOrder ? [agentBuildOrderPart(parsedMeta.buildOrder)] : undefined);
          // Tredje chat-skapande vägen (utöver own-engine och kontraktsgrinden):
          // brief och scaffold-embeddings har redan kört, och planner-strömmen
          // loggar mer förbrukning efter detta.
          setLlmUsageContext({ chatId: plannerChat.id });
          attachChatToPendingUsage(sessionId, plannerChat.id);
          debugLog("engine", "Chat DB bootstrap complete", {
            durationMs: Date.now() - plannerChatDbStartedAt,
            mode: "plan",
            chatId: plannerChat.id,
          });
          devLogAppend("in-progress", {
            type: "site.chatId",
            chatId: plannerChat.id,
          });

          // Samma persist-kontrakt som follow-up-turen (plan-mode-turn.ts):
          // en icke-plan-utdata ska persistera sin egen text, inte en påhittad
          // plansummering. Entry/exit går via plan-mode-trace.ts.
          generationStarted = true;
          const planModeResponse = await startTracedCreateChatPlanModeResponse({
            onCompleted: () => completeBuildRequest(acceptedBuildRequest),
            chatId: plannerChat.id,
            sessionId,
            userId: creditUser?.id ?? null,
            appProjectId: projectIdForChat,
            modelTier: resolvedModelTier,
            buildProfileId,
            buildProfileLabel: MODEL_LABELS[resolvedModelTier],
            plannerSettings,
            planModel,
            message,
            optimizedMessage,
            planSystemPrompt,
            abortSignal: generationAbortSignal(req),
            referenceAttachments: [
              ...planOrchestration.variantTemplateReferenceAttachments,
              ...requestAttachments,
            ],
            promptStrategyMeta: strategyMeta,
            buildSpec: planOrchestration.buildSpec,
            resolvedScaffold: planOrchestration.resolvedScaffold,
            variantTemplateId: planOrchestration.variantTemplateId,
            scaffoldMode: parsedMeta.scaffoldMode,
            promptSourceKind: parsedMeta.promptSourceKind,
            commitCredits: commitCreditsOnce,
            promptStartedAt: requestStartedAt,
            onResolved: (planData, hasBlockers, accumulatedContent) => {
              const blockerCount = Array.isArray(planData?.blockers)
                ? (planData.blockers as unknown[]).length
                : 0;
              const stepCount = Array.isArray(planData?.steps)
                ? (planData.steps as unknown[]).length
                : 0;
              const assumptionCount = Array.isArray(planData?.assumptions)
                ? (planData.assumptions as unknown[]).length
                : 0;

              devLogAppend("in-progress", {
                type: "plan.generation.done",
                parsed: planData !== null,
                steps: stepCount,
                blockers: blockerCount,
                assumptions: assumptionCount,
                awaitingInput: hasBlockers,
                contentLength: accumulatedContent.length,
              });
            },
          });
          debugLog("engine", "Create chat pre-stream complete", {
            durationMs: Date.now() - requestStartedAt,
            mode: "plan",
            chatId: plannerChat.id,
          });
          return attachSessionCookie(
            bindChatGenerationLockToResponse(
              withPromptToDoneMetricResponse(planModeResponse, {
                kind: "init",
                promptStartedAt: requestStartedAt,
                signal: generationAbortSignal(req),
                chatId: plannerChat.id,
              }),
              plannerBoot.lock,
            ),
          );
        }

        // ── Own Engine Path ───────────────────────────────────────────────
        {
          const engineIntent = metaBuildIntent;
          const metaScaffoldMode = parsedMeta.scaffoldMode;
          const metaScaffoldId = parsedMeta.scaffoldId;
          const metaThemeColors = parsedMeta.themeColors;
          const metaBrief = effectiveBrief;
          const metaDesignThemePreset = parsedMeta.designThemePreset;
          const designReferences = summarizeDesignReferences(requestAttachments);

          const engineModel = resolveEngineModelId(resolvedModelTier);
          // MB-3: the actual codegen + telemetry model is the generator-phase
          // model (manifest phaseRouting). In the current default config it equals
          // `engineModel` on every tier (the anthropic tier's build-default is now
          // Claude Opus 4.8 too after Sonnet was retired 2026-06-28). We keep
          // `engineModel` for `chat.model` so repair/server-verify can round-trip
          // the tier from it via ownModelIdToCanonicalModelId.
          const generatorModel = resolvePhaseModel(resolvedModelTier, "generator").modelId;

          // Restlistan R6: init körs ofta på ett projekt som redan har sparade
          // nycklar (ny chat i samma projekt), så en tom mängd ljög om
          // `configured` och lät Kopplade byggblock rendera sin okonfigurerade
          // placeholder-UI. Läs projektets env-karta i stället — men aldrig
          // `undefined`, som skulle falla tillbaka på plattformens process.env.
          const configuredEnvKeys = await resolveConfiguredEnvKeys(projectIdForChat);
          // Företagsuppgifter (portal) — owner-verified hours/contact for the prompt. A start from a
          // confirmed revision builds the facts frozen at confirmation, never a new read (L2 PR C).
          const businessFacts = prepared ? prepared.businessFacts : await loadBusinessFactsForProject(projectIdForChat);

          const orchestrationInput = {
            prompt: optimizedMessage,
            rawPrompt: customerMessage,
            originalCustomerPrompt,
            customerIntent,
            ...interpretationShadow,
            ...prepared?.orchestration,
            // Bug 07#1 (2026-04-22 audit): init tappade tidigare alla rå-prompt-
            // fält som follow-up skickar explicit. Det innebar att route-plan,
            // build-spec och contract-inferens i init gick på `optimizedMessage`
            // (wrappat med filkontext, guidance, templates) medan follow-up gick
            // på rå `message`. Samma användaravsikt kunde därför få olika
            // BuildSpec/route/contract-beslut beroende på mode. Spegla follow-
            // upens rå-källor så signalerna blir konsekventa.
            routePlanPrompt: customerMessage,
            buildSpecPrompt: customerMessage,
            contractsPrompt: customerMessage,
            scaffoldMatchPrompt: customerMessage,
            // QW-1: capability inference (needsAuth/needsEcommerce/needsCharts…)
            // är keyword-baserad. Använd rå user-message så bifogade text-utdrag
            // (PDFs/.docx) inte triggar capabilities som skuggar prompt-intent.
            capabilitiesPrompt: customerMessage,
            requestedDossierCapabilities: initCapabilityDetection.capabilityIds,
            requestedCapabilityTiers: initCapabilityDetection.tierByCapability,
            buildIntent: engineIntent,
            buildMethod: metaBuildMethod,
            scaffoldMode: metaScaffoldMode,
            scaffoldId: metaScaffoldId,
            // Byggval (init controls): structured hints — page count wins over
            // prompt-text regex in buildRoutePlan; style keywords merge into
            // scaffold-variant matching; complexity biases BuildSpec.
            pageCountHint: parsedMeta.pageCountHint,
            // Samordnarbeslut 2026-12-10: en sajtanalys planerar sidor som före
            // första byggets standard på en sida, för kundens sajt har redan sidor.
            ...(auditPayload && { firstBuildPageCount: null }),
            // L4 PR F: the locked sketch's pages over the limit, as page suggestions for the route plan.
            ...(prepared?.sketch?.pageTopics.length && { pageTopics: prepared.sketch.pageTopics }),
            styleKeywordsHint: parsedMeta.styleKeywordsHint.length
              ? parsedMeta.styleKeywordsHint
              : undefined,
            toneKeywordsHint: parsedMeta.toneKeywordsHint.length
              ? parsedMeta.toneKeywordsHint
              : undefined,
            styleChoiceHint: parsedMeta.styleChoiceHint,
            colorModeHint: parsedMeta.colorModeHint,
            buildIntentExplicit: parsedMeta.buildIntentExplicit,
            initBuildChoices: parsedMeta.initBuildChoices,
            complexityHint: parsedMeta.complexityHint,
            brief: metaBrief,
            themeColors: metaThemeColors,
            imageGenerations: resolvedImageGenerations,
            designThemePreset: metaDesignThemePreset,
            designReferences,
            requestAttachments,
            customInstructions: trimmedSystemPrompt || undefined,
            businessFacts,
            promptStrategyMeta: strategyMeta,
            variantHintId: preMatchVariant?.id ?? null,
            variantBriefCandidateIds: designCandidates.map(({ id }) => id),
            // Q5a + MB-3: pass the generator-phase model id so deriveBuildSpec
            // scales tokenBudgets to the context window of the model that
            // actually generates (e.g. Opus 4.8's larger window on the anthropic
            // tier), not the tier build-default.
            engineModelId: generatorModel,
            configuredEnvKeys,
          };
          const orchestrationStartedAt = Date.now();
          const orchestrationBase = await resolveOrchestrationBase(orchestrationInput);
          debugLog("orchestration", "Orchestration base resolved", {
            durationMs: Date.now() - orchestrationStartedAt,
            qualityTarget: orchestrationBase.buildSpec.qualityTarget,
            contextPolicy: orchestrationBase.buildSpec.contextPolicy,
            scaffoldId: orchestrationBase.resolvedScaffold?.id ?? null,
            serializeMode: orchestrationBase.serializeMode,
            routeCount: orchestrationBase.routePlan.routes.length,
          });
          devLogAppend("in-progress", {
            type: "orchestration.resolved",
            scaffoldId: orchestrationBase.resolvedScaffold?.id ?? null,
            serializeMode: orchestrationBase.serializeMode,
            qualityTarget: orchestrationBase.buildSpec.qualityTarget,
            contextPolicy: orchestrationBase.buildSpec.contextPolicy,
          });
          const { resolvedScaffold, preGenerationContracts } = orchestrationBase;

          debugLog("engine", "Own engine model resolved", {
            resolvedModelTier,
            engineModel,
            generatorModel,
            fallback: false,
          });

          const finalizePromptStartedAt = Date.now();
          const finalized = await finalizeOrchestrationPrompts(
            orchestrationBase,
            orchestrationInput,
          );
          const { engineSystemPrompt } = finalized;
          debugLog("orchestration", "System prompt finalized", {
            durationMs: Date.now() - finalizePromptStartedAt,
            routeCount: orchestrationBase.routePlan.routes.length,
            qualityTarget: orchestrationBase.buildSpec.qualityTarget,
            contextPolicy: orchestrationBase.buildSpec.contextPolicy,
            scaffoldVariant: finalized.variantId,
          });
          if (finalized.variantId) {
            devLogAppend("in-progress", {
              type: "orchestration.styleDirection",
              styleDirection: finalized.variantId,
            });
          }
          const generationInputPackage = buildGenerationInputPackage(
            orchestrationBase,
            { ...orchestrationInput, materializeImages, imageGenerations: resolvedImageGenerations },
            finalized,
          );
          writeOrchestrationDynamicDump(generationInputPackage);
          // L4 PR F: what finalize pins and the receipt checks. Post-processing input, not prompt/hash input.
          if (prepared?.sketch) generationInputPackage.sketchBuild = prepared.sketch.build;
          dumpOwnEngineCodegenFromFullSystem(engineSystemPrompt, {
            route: "POST /api/engine/chats/stream",
            planMode: false,
          });
          const promptLengths = getSystemPromptLengths(engineSystemPrompt);
          debugLog("prompt-cache", "System prompt lengths", promptLengths);

          const engineChatDbStartedAt = Date.now();
          const initBoot = await createChatAfterAcquiringInitLock({
            guidedOrder, message, initOptions: submittedOptions,
            projectId: projectIdForChat,
            owner: {
              userId: creditCheck.user.id,
              sessionId,
              isPaidUser: isPaidProjectTier(creditCheck.user),
            },
            model: engineModel,
            modelTier: resolvedModelTier,
            systemPrompt: engineSystemPrompt,
            scaffoldId: resolvedScaffold?.id,
          });
          if (initBoot.status === "existing") return reopenGuidedChat(initBoot.chatId);
          if (initBoot.status === "project_limit") {
            return attachSessionCookie(
              NextResponse.json(projectLimitResponseBody(initBoot.denial), { status: 403 }),
            );
          }
          if (initBoot.status !== "acquired") {
            return attachSessionCookie(chatGenerationLockFailureResponse(initBoot.status));
          }
          acquiredGenerationLock = initBoot.lock;
          const engineChat = initBoot.chat;
          await bindBuildRequestChat(buildRequest, engineChat.id, initBoot.lock);
          if (creditCheck.campaignBenefit?.phase === "initial") {
            const campaignChatBound = await bindKostnadsfriCampaignInitialChat({
              entitlementId: creditCheck.campaignBenefit.entitlementId,
              projectId: projectIdForChat,
              userId: creditCheck.user.id,
              chatId: engineChat.id,
            });
            if (!campaignChatBound) {
              throw new Error("Campaign entitlement could not be bound to the initial chat");
            }
          }
          await attachCreateChatPromptLogChatId(createChatPromptLogId, engineChat.id);
          if (!guidedOrder) await chatRepo.addMessage(
            engineChat.id,
            "user",
            message,
            undefined,
            auditPayload
              ? [
                  {
                    type: "prompt-source",
                    sourceKind: "audit",
                    domain: resolveAuditHandoffDomain(auditPayload),
                  },
                ]
              : wizardSnapshot
                ? [{ type: "prompt-source", sourceKind: "kostnadsfri" }]
                : parsedMeta.buildOrder ? [agentBuildOrderPart(parsedMeta.buildOrder)] : undefined,
          );
          setLlmUsageContext({ chatId: engineChat.id });
          // Brief och scaffold-embeddings kördes innan chatten fanns — claima dem.
          attachChatToPendingUsage(sessionId, engineChat.id);
          debugLog("engine", "Chat DB bootstrap complete", {
            durationMs: Date.now() - engineChatDbStartedAt,
            mode: "own-engine",
            chatId: engineChat.id,
          });
          devLogAppend("in-progress", {
            type: "site.chatId",
            chatId: engineChat.id,
          });
          // Preview prewarm (FEATURES.previewPrewarm, default OFF): this is the
          // primary init/create path — the chat is created, credits already
          // passed the `prompt.create` gate above, and heavy codegen streaming is
          // about to start. Warm the preview host now so `npm install` overlaps
          // LLM streaming. Orchestration has already resolved above, so pass the
          // selected dossiers — the skeleton's `package.json` is the baseline
          // plus their manifest dependencies (the only packages known before
          // the model writes code). Fire-and-forget +
          // self-gating (flag / tier-2 / dedup); never blocks or throws. Only the
          // own-engine generation path reaches here (plan-mode and the
          // contract-clarification gate return earlier and do not generate a
          // site yet). See src/lib/gen/preview/preview-prewarm.ts.
          void prewarmPreviewSession(engineChat.id, {
            leaseKey: prewarmLeaseKey,
            selectedDossierIds: orchestrationBase.dossierSelection?.selected.map((selected) => selected.entry.id) ?? [],
          });
          devLogAppend("in-progress", {
            type: "contracts.inferred",
            chatId: engineChat.id,
            dataMode: preGenerationContracts.contracts.dataMode,
            databaseProvider: preGenerationContracts.contracts.databaseProvider ?? null,
            authProvider: preGenerationContracts.contracts.authProvider ?? null,
            paymentProvider: preGenerationContracts.contracts.paymentProvider ?? null,
            integrations: preGenerationContracts.contracts.integrations.map(
              (entry) => entry.provider,
            ),
            envVars: preGenerationContracts.contracts.envVars.map((entry) => entry.key),
            unresolvedDecisions: preGenerationContracts.unresolvedDecisions.map(
              (entry) => entry.kind,
            ),
          });
          const compressUrlsStartedAt = Date.now();
          const { compressed: enginePrompt, urlMap } = compressUrls(
            appendAgentBuildReferences(optimizedMessage, parsedMeta.buildOrder ?? null),
          );
          debugLog("engine", "Prompt URL compression complete", {
            durationMs: Date.now() - compressUrlsStartedAt,
            originalPromptLength: optimizedMessage.length,
            compressedPromptLength: enginePrompt.length,
            compressedUrlCount: Object.keys(urlMap).length,
            chatId: engineChat.id,
          });
          const generatorThinking = resolvePhaseThinking(resolvedModelTier, "generator");
          const effectiveGeneratorThinking = resolvedThinking && generatorThinking.thinking;
          const engineStream = createOwnEnginePipelineAndGenerationStream({
            onGenerationStarted: () => { generationStarted = true; },
            // F07 step 5: a new build order that ends without a version at cost 0
            // counts toward the cap. Plan mode returned above, so every start here counts.
            onUnbilledWithoutVersion: createUnbilledOrderRecorder(creditCheck, {
              counts: true,
              chatId: engineChat.id,
              projectId: projectIdForChat,
              buildRequestId: acceptedBuildRequest?.id,
            }),
            onConfirmedNoArtifact: () => failBuildRequest(acceptedBuildRequest),
            onCompleted: (versionId) => completeBuildRequest(acceptedBuildRequest, versionId),
            requestDeadlineEpochMs: requestStartedAt + Math.min(
              getAiModelsManifest().routeTimeouts.engineRouteMaxDurationSeconds.default,
              ENGINE_ROUTE_MAX_DURATION_SECONDS,
            ) * 1000,
            chatId: engineChat.id,
            resolvedTier: resolvedModelTier,
            // F2-init must NEVER surface env-var prompts in chat. Tier-3 env
            // input belongs in the F3 ("Bygg integrationer") flow, which goes
            // through `chat-message-stream-post.ts` with
            // `meta.lifecycleStage: "integrations"` and gates the tools there.
            includeIntegrationSignals: false,
            pipeline: {
              prompt: enginePrompt,
              systemPrompt: engineSystemPrompt,
              model: generatorModel,
              thinking: effectiveGeneratorThinking,
              abortSignal: generationAbortSignal(req),
              maxSteps: resolveOwnEngineMaxSteps({
                buildSpec: orchestrationBase.buildSpec,
                userMessage: message,
                isFollowUp: false,
              }),
              referenceAttachments: [
                ...finalized.variantTemplateReferenceAttachments,
                ...requestAttachments,
              ],
            },
            meta: buildOwnEngineGenerationStreamMeta({
              routeVariant: "new-chat",
              chatPrivacy: resolvedChatPrivacy,
              scaffoldLabel: resolvedScaffold?.label ?? null,
              engineModel: generatorModel,
              resolvedModelTier,
              buildProfileId,
              buildProfileLabel: MODEL_LABELS[resolvedModelTier],
              resolvedThinking: effectiveGeneratorThinking,
              resolvedImageGenerations,
              strategyMeta,
              orchestrationBase,
              buildSpec: orchestrationBase.buildSpec,
              engineSystemPromptLength: engineSystemPrompt.length,
              metaBriefApplied: Boolean(generationInputPackage.brief),
              metaBrief: generationInputPackage.brief,
              customInstructionsLength: trimmedSystemPrompt?.length ?? 0,
              scaffoldId: resolvedScaffold?.id ?? null,
              variantId: finalized.variantId,
              variantSelection: finalized.variantSelection,
              variantTemplateId: finalized.variantTemplateId,
              sources: finalized.sources,
              dynamicContextPruning: finalized.dynamicContextPruning,
            }),
            engineModel: generatorModel,
            optimizedMessage,
            rawPrompt: message,
            engineIntent,
            generationInput: generationInputPackage,
            urlMap,
            commitCredits: commitCreditsOnce,
          });

          debugLog("engine", "Create chat pre-stream complete", {
            durationMs: Date.now() - requestStartedAt,
            mode: "own-engine",
            chatId: engineChat.id,
          });
          return bindChatGenerationLockToResponse(
            buildEngineStreamResponse({
              engineStream,
              req,
              promptStartedAt: requestStartedAt,
              kind: "init",
              attachSessionCookie,
              chatId: engineChat.id,
            }),
            initBoot.lock,
          );
        }
      } catch (err) {
        if (acquiredGenerationLock) {
          await releaseChatGenerationLock(acquiredGenerationLock).catch(() => {});
        }
        if (err instanceof GuidedChatStartError) {
          return attachSessionCookie(NextResponse.json({ error: err.message }, { status: err.status }));
        }
        return buildStreamErrorResponse({
          err,
          req,
          requestId,
          promptStartedAt: requestStartedAt,
          kind: "init",
          logLabel: "Create chat error",
          devLogType: "comm.error.create",
          attachSessionCookie,
        });
      }
      };
      const response = await runGeneration();
      if (!response.ok && !generationStarted) await failBuildRequest(acceptedBuildRequest).catch(() => {});
      if (acceptedBuildRequest) {
        const work = generationComplete();
        // Settle after the build's own cleanup, even when the client has left.
        if (work) keepGenerationCleanupAlive(work.then(() => settleBuildRequest(acceptedBuildRequest)));
        // A successful HTTP response alone is not proof of a persisted result.
        else await settleBuildRequest(acceptedBuildRequest).catch(() => {});
      }
      // Outermost: a closed tab stops the writes, never the build or the lock bindings below.
      return detachGenerationFromClient(bindUserGenerationLockToResponse(
        response, acquiredUserGenerationLock, generationAbortSignal(req), generationComplete(),
      ));
    }), { clientSignal: req.signal, outlivesClient: Boolean(req.headers.get("x-build-request-id")) }),
  );
}
