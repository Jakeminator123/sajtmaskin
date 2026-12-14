import { buildAutoFixPrompt } from "@/lib/hooks/chat/helpers-autofix-prompt";
import {
  checkPostBuildRepairHistory,
  postBuildRepairAttemptPart,
  readPostBuildRepairEvidence,
} from "@/lib/openclaw/post-build-repair.server";
/**
 * Follow-up chat stream handler (own-engine). Split out of the former
 * `chat-message-stream-post.ts` monolith — the phase/turn modules in this
 * folder hold the extracted steps. Account admission precedes paid intent,
 * brief, and generation work.
 */
import { detachGenerationFromClient, followClientAfterAll, generationAbortSignal, keepGenerationCleanupAlive, runWithGenerationWork, watchGenerationStop } from "@/lib/gen/stream/generation-work";
import { AGENT_ORDER_CAPACITY_MESSAGE, agentBuildOrderPart, appendAgentBuildReferences } from "@/lib/openclaw/agent-build-order";
import { registryReferenceCustomerOrder } from "@/lib/openclaw/component-proposal";
import { registryChoiceCustomerOrder } from "@/lib/openclaw/registry-choice";
import { hasVerifiedRegistryChoice, readRegistryChoiceBase, readRegistryChoicePreviousSourceParts, registryBlockInstructions, resolveAcceptedRegistryBlock, wasRegistryChoiceSubmitted } from "@/lib/openclaw/registry-choice.server";
import { buildRegistryReferenceInstructions, readRegistryReferenceSource } from "@/lib/openclaw/registry-reference.server";
import { OPENCLAW } from "@/lib/config";
import { NextResponse } from "next/server";
import { ensureSessionIdFromRequest } from "@/lib/auth/session";
import {
  detectFollowUpCapabilities,
  type FollowUpCapabilityDetection,
} from "@/lib/builder/follow-up-capability-detection";
import { mergeDossierIdCapabilities } from "@/lib/builder/dossier-id-request";
import { MAX_PROMPT_HANDOFF_CHARS } from "@/lib/builder/prompt-limits";
import { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";
import { prepareGenerationCredits } from "@/lib/credits/generation-admission";
import { FREE_GENERATION_ACCOUNT_PROMISE } from "@/lib/credits/pricing";
import { completeBuildRequest, settleBuildRequest, acceptBuildRequest, failBuildRequest, identifyBuildRequest, readBuildStopRequested, replayBuildRequest, validBuildRequestId, type BuildRequest } from "@/lib/db/services/build-request";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import { getGuidedChoicesForFirstChat } from "@/lib/db/services/guided-chat-order";
import { kostnadsfriQuickTierLocked } from "@/lib/db/services/kostnadsfri-campaign";
import { addFirstBuildTurn, admitQuickStartTurn, readCampaignRegisterAddress } from "@/lib/db/services/kostnadsfri-quick-start";
import { collectTurnText, turnHasUnconfirmedRegisterStreet, UNCONFIRMED_REGISTER_ADDRESS_MESSAGE, UNCONFIRMED_REGISTER_ADDRESS_REASON } from "@/lib/kostnadsfri/register-address-guard";
import { OPENCLAW_PREPARED_PROMPT_SOURCE } from "@/lib/openclaw/prepared-prompt";
import { readBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import { getConfirmedHeroSource } from "@/lib/db/services/version-hero-orders";
import type { ConfirmedHeroOrder } from "@/lib/builder/init-build-choices";
import { restoreGuidedInit } from "../restore-guided-init";
import { isShellPageContent } from "@/lib/gen/build-spec";
import { getDefaultThinkingEnabled } from "@/lib/gen/default-thinking";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import { deriveFollowUpStateFromInputs } from "@/lib/gen/follow-up-predicate";
import {
  extractBriefSummaryFromSnapshot,
  prependOrchestrationContinuityToFollowUp,
} from "@/lib/gen/orchestration-snapshot";
import { createPreviewPrewarmLeaseKey } from "@/lib/gen/preview/preview-prewarm";
import { PROMPT_WRAPPER_HEADINGS, wrapWithSection } from "@/lib/gen/prompt-wrapper-contract";
import { normalizeRequestAttachments, summarizeDesignReferences } from "@/lib/gen/request-metadata";
import { appendHydratedTextAttachmentExcerpts } from "@/lib/gen/attachment-text-hydrate";
import { extractAppRoutePathsFromFilePaths } from "@/lib/gen/route-plan";
import {
  resolveChatPreferredVersionId,
  resolveFollowUpPreviousBase,
} from "@/lib/gen/version-manager";
import { KOSTNADSFRI_DRAFT_EDIT_KIND, KOSTNADSFRI_DRAFT_NEEDS_BUILD } from "@/lib/kostnadsfri/draft-version";
import { devLogAppend } from "@/lib/logging/dev-log";
import { PROMPT_SOURCE_UI_PART_TYPE } from "@/lib/builder/types";
import { readRunStatusForChat } from "@/lib/logging/run-status-reader";
import { getBuildProfileId, LEGACY_FALLBACK_MODEL_ID, resolveChatModelTier } from "@/lib/models/catalog";
import { resolveModelSelection } from "@/lib/models/selection";
import {
  acquireChatGenerationLock,
  bindChatGenerationLockToResponse,
  bindUserGenerationLockToResponse,
  chatGenerationLockFailureResponse,
  releaseChatGenerationLock,
  type ChatGenerationLock,
} from "@/lib/gen/stream/generation-lock";
import {
  FOLLOW_UP_CLARIFICATION_ANSWER_HEADING,
  classifyFollowUpClarificationAnswerIntent,
  collectFollowUpClarificationAnswer,
  shouldIgnorePersistedScaffoldForMatch,
} from "@/lib/providers/own-engine/follow-up-clarification";
import { classifyFollowUpIntentWithStrategy } from "@/lib/providers/own-engine/follow-up-intent-router";
import { classifyProviderError, isOurFault } from "@/lib/providers/own-engine/provider-error-messages";
import { withRateLimit } from "@/lib/rate-limit";
import {
  getLlmUsageContext,
  runWithLlmUsageContext,
  safeUsageOwnerId,
  setLlmUsageContext,
} from "@/lib/observability/llm-usage";
import {
  getAppProjectByIdForRequest,
  getEngineChatByIdForRequest,
  getRequestUserId,
} from "@/lib/tenant";
import { debugLog } from "@/lib/utils/debug";
import { sendMessageSchema } from "@/lib/validations/chat-schemas";
import { createCommitCreditsOnce, createUnbilledOrderRecorder } from "../credits-handler";
import {
  SYSTEM_AUTOFIX_UNVERIFIED,
  systemAutofixEditCheckVersionIds,
  systemAutofixPart,
  verifySystemAutofix,
  type VerifiedSystemAutofix,
} from "../system-autofix";
import { hasCustomerFilesEdit } from "@/lib/db/services/customer-files-edit";
import {
  bookWaivedVersionRepair,
  withStreamInterruptionRepairCapNotice,
  type WaivedVersionRepair,
} from "../waived-version-repair";
import { buildFollowUpFileContextDecision } from "../follow-up-file-context";
import { parseChatRequestMeta } from "../parse-chat-request-meta";
import { buildStreamErrorResponse } from "../stream-error-response";
import { readCustomerIntentForPrompt, readOriginalCustomerPrompt } from "@/lib/builder/customer-intent";
import { tryGenerateCustomerIntent } from "@/lib/builder/site-brief-generation";
import type { OrchestrationInput } from "@/lib/gen/orchestrate";
import { skipsCustomerInterpretation } from "@/lib/gen/orchestrate/interpretation";
import { runCodegenTurn } from "./codegen-turn";
import { runCampaignFirstBuildPhase } from "./campaign-first-build-phase";
import { quickStartTurnRefused } from "./quick-start-turn";
import { runClearRedesignDeltaBriefPhase } from "./delta-brief-phase";
import {
  consumeF3MarkerPhaseB,
  handleF3RejectClose,
  prepareF3ApprovalBuildRound,
  resolveF3ContinuationPhaseA,
} from "./f3-continuation-phase";
import { runF3ReadinessGate } from "./f3-readiness-gate";
import { recordFollowUpPromptLog } from "./follow-up-prompt-log";
import { recordPlanModeCreditGateRejectedDetached } from "./plan-mode-trace";
import { runPlanModeTurn } from "./plan-mode-turn";

/** Follow-up chat stream (own-engine). Route files set `runtime` / `maxDuration`. */

export async function handleMessageStreamRequest(
  req: Request,
  ctx: { params: Promise<{ chatId: string }> },
  options: { skipRateLimit?: boolean } = {},
) {
  const requestId = req.headers.get("x-vercel-id") || "unknown";
  const session = ensureSessionIdFromRequest(req);
  const sessionId = session.sessionId;
  const attachSessionCookie = (response: Response) => {
    const setCookies =
      session.setCookies ?? (session.setCookie ? [session.setCookie] : []);
    for (const setCookie of setCookies) {
      response.headers.append("Set-Cookie", setCookie);
    }
    return response;
  };
  const runHandler = () => runWithGenerationWork(async (generationComplete) => {
    let acquiredGenerationLock: ChatGenerationLock | null = null;
    let acquiredUserGenerationLock: ChatGenerationLock | null = null;
    let acceptedBuildRequest: BuildRequest | null = null;
    let generationStarted = false;
    // Ägarbeslut 2026-12-12 («ja 2»): an autofix on a version waived after
    // our fault is one of its two free repairs, or a paid one the customer
    // agreed to (`waived-version-repair.ts`).
    let waivedRepair: WaivedVersionRepair | null = null;
    // Set once the credit gate let the turn in and its build order was
    // accepted. Before that no model work can have run.
    let admitted = false;
    // A refusal before admission gives the booking back. Once admitted, a free
    // booking goes back only when our fault stopped the turn (the stream's
    // `onOurFault`, or the catch below), after the build's own work (finalize
    // and charge). An answer instead of a build uses the slot (granskningsfynd
    // F1 på #2201).
    const finishWaivedRepair = async () => {
      const repair = waivedRepair;
      waivedRepair = null;
      if (!repair) return;
      const outcome = { admitted };
      const work = generationStarted ? generationComplete() : undefined;
      if (work) keepGenerationCleanupAlive(work.then(() => repair.finish(outcome)));
      else await repair.finish(outcome);
    };
    try {
      const response = await runWithLlmUsageContext({ sessionId }, async () => {
        const promptStartedAt = Date.now();
        try {
        const { chatId } = await ctx.params;
        setLlmUsageContext({ chatId });
        const body = await req.json().catch(() => ({}));
        const validationResult = sendMessageSchema.safeParse(body);
        if (!validationResult.success) {
          return attachSessionCookie(
            NextResponse.json(
              { error: "Validation failed", details: validationResult.error.issues },
              { status: 400 },
            ),
          );
        }

        const {
          message: requestedMessage,
          attachments,
          modelId,
          thinking,
          imageGenerations,
          materializeImages,
          system: requestSystem,
          meta,
          promptSource,
        } = validationResult.data;
        const requestAttachments = normalizeRequestAttachments(attachments);
        if (!validBuildRequestId(req.headers.get("x-build-request-id"))) return attachSessionCookie(NextResponse.json({ error: "invalid_build_request_id" }, { status: 400 }));
        let message = requestedMessage;
        let system = requestSystem;
        let parsedMeta = parseChatRequestMeta(meta);
        // Alina's order over a cap is refused whole before chat lookup, locks,
        // credits or model work: never cut into a smaller build.
        if (parsedMeta.buildOrderRejection) {
          return attachSessionCookie(NextResponse.json({
            error: parsedMeta.buildOrderRejection.reason,
            message: AGENT_ORDER_CAPACITY_MESSAGE,
            overflow: parsedMeta.buildOrderRejection.overflow,
          }, { status: 422 }));
        }
        const autofixOrder = parsedMeta.promptSourceKind === "autofix" ? parsedMeta.buildOrder : undefined;
        const firstRepairOrder = meta?.postBuildRepairFilesRevision || meta?.postBuildRepairExecution
          ? undefined : autofixOrder;
        // Keep the original customer order as provenance. The existing technical
        // repair prompt still controls what the engine repairs in this turn.
        if (autofixOrder) {
          parsedMeta = { ...parsedMeta, buildOrder: undefined, originalCustomerPrompt: undefined };
        }
        const engineChat = await getEngineChatByIdForRequest(req, chatId, { sessionId });
        if (!engineChat) {
          return attachSessionCookie(
            NextResponse.json({ error: "Chat not found" }, { status: 404 }),
          );
        }
        // A follow-up in an existing chat: an unreadable or missing tier falls
        // back to Mellan, never to the newer default for new builds (H19).
        const modelSelection = resolveModelSelection({
          requestedModelId: modelId,
          requestedModelTier: parsedMeta.modelTier,
          fallbackTier: modelId || parsedMeta.modelTier
            ? LEGACY_FALLBACK_MODEL_ID
            : resolveChatModelTier(engineChat) ?? LEGACY_FALLBACK_MODEL_ID,
        });
        // Ägaren måste sättas HÄR, inte efter kreditkollen: intent-klassificeraren
        // och brief-deltat kör innan dess och skulle annars bli oattribuerade.
        // `getRequestUserId` ger `users.id` eller `guest:<sessionId>`. Uppslaget är
        // observability och får aldrig fälla turen — därav safeUsageOwnerId.
        const usageOwnerId = await safeUsageOwnerId(() => getRequestUserId(req, { sessionId }));
        setLlmUsageContext({ userId: usageOwnerId ?? `guest:${sessionId}` });
        if (!usageOwnerId || usageOwnerId.startsWith("guest:")) {
          return attachSessionCookie(
            NextResponse.json(
              {
                success: false,
                error:
                  `Skapa ett konto eller logga in för att fortsätta bygga. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
                requiresAuth: true,
              },
              { status: 401 },
            ),
          );
        }

        // The same order must keep its identity across the requested project
        // move and a later refetch. Verify the destination before looking up
        // its receipt, but leave the actual move behind the chat lock/gates.
        const requestedProjectId = parsedMeta.appProjectId;
        const ownedBuildTarget = requestedProjectId && requestedProjectId !== engineChat.project_id
          ? await getAppProjectByIdForRequest(req, requestedProjectId, { sessionId }) : null;
        if (requestedProjectId && requestedProjectId !== engineChat.project_id && !ownedBuildTarget) {
          return attachSessionCookie(NextResponse.json({ error: "forbidden" }, { status: 403 }));
        }
        const buildRequestProjectId = ownedBuildTarget?.id ?? engineChat.project_id;
        const buildRequest = buildRequestProjectId
          ? identifyBuildRequest(req, usageOwnerId, buildRequestProjectId, validationResult.data) : null;
        if (!buildRequest) followClientAfterAll();
        const replay = await replayBuildRequest(buildRequest);
        if (replay) return attachSessionCookie(replay);
        // B9 (dokument 06 §3): registrets gatuadress är Alinas analysunderlag,
        // ingen besöksadress. Spärren gäller bara turer från Alina: hennes
        // oredigerade ifyllning (`promptSource: "openclaw-prepared"`), hennes
        // byggorder (`meta.buildOrder`, också i `request_repair`), hennes
        // oredigerade text när bilder, en inspect-punkt eller en Figma-länk
        // följer med (`meta.agentAuthored`) och hennes
        // reparation efter bygget (`meta.postBuildRepairExecution`). Kundens
        // egna ord är kundens bekräftelse och går igenom, också i Alinas
        // beställning (`originalCustomerPrompt`). Ursprunget kommer från
        // klientens meta; det räcker här, eftersom den enda som kan förfalska
        // det är kunden själv, vars egna ord ändå är tillåtna. Turens text
        // jämförs med exakt den gata samma server gav Alina för chatten;
        // obekräftad i Företagsuppgifter stoppas turen före lås och krediter.
        // Vid ett läsfel går turen igenom.
        const agentOrder = autofixOrder ?? parsedMeta.buildOrder;
        const agentTurn = promptSource === OPENCLAW_PREPARED_PROMPT_SOURCE || Boolean(agentOrder) ||
          meta?.agentAuthored === true || Boolean(meta?.postBuildRepairExecution);
        const registerProjectId = engineChat.project_id;
        if (agentTurn && registerProjectId && await turnHasUnconfirmedRegisterStreet({
          text: collectTurnText([message, system, meta]).join("\n"),
          customerText: agentOrder?.originalCustomerPrompt ?? null,
          readRegisterStreet: async () => (await readCampaignRegisterAddress({
            projectId: registerProjectId, chatId: engineChat.id, userId: usageOwnerId,
          }))?.street ?? null,
          readConfirmed: async () => (await readBusinessFactsForProject(registerProjectId))?.contact.address ?? null,
        })) {
          return attachSessionCookie(NextResponse.json({
            error: UNCONFIRMED_REGISTER_ADDRESS_REASON, reason: UNCONFIRMED_REGISTER_ADDRESS_REASON,
            message: UNCONFIRMED_REGISTER_ADDRESS_MESSAGE,
          }, { status: 409 }));
        }
        const generationLockResult = await acquireChatGenerationLock(engineChat.id);
        if (generationLockResult.status !== "acquired") {
          return attachSessionCookie(
            chatGenerationLockFailureResponse(generationLockResult.status),
          );
        }
        acquiredGenerationLock = generationLockResult.lock;

        // Alina's start (`meta.quickStartId`): one build per start. Decided here,
        // under the chat's lock and before the credit gate, so a second tab or a
        // late send never takes a free slot or builds again on the first build.
        const quickStartId = meta?.quickStartId ?? null;
        if (quickStartId) {
          const admission = engineChat.project_id
            ? await admitQuickStartTurn({ id: quickStartId, projectId: engineChat.project_id, chatId })
            : "not_found";
          if (admission !== "open") return attachSessionCookie(quickStartTurnRefused(admission));
        }

        // P0 stream-abort recovery (2026-04-26). Versionless-chat hard guard.
        // If the most recent generation/repair stream for this chat died
        // before producing a version (provider abort, transport reset,
        // server-restart, lazy-staleness), there is nothing to repair: a
        // followup_general here would route into the variant matcher with
        // priorVariantId:null and trigger a variant_lock_fallback against
        // a chat that has no scaffold-lock to lock to. Hard 409 stops the
        // race at the door — the client is expected to spawn a new chat
        // instead. Read-only check; the fallback "no log on disk" path is
        // treated as live (we err on letting through, never on blocking).
        // The try/catch is defensive against repo-stub mismatches in tests
        // and against transient DB errors — both should fail open (let the
        // followup through) rather than 500 the route.
        let existingVersionsForChat: Awaited<ReturnType<typeof chatRepo.getVersionsByChat>> = [];
        // Distinguishes a genuine empty result (new/versionless chat) from a
        // fail-open catch (transient DB/repo error). Only a CONFIRMED-empty chat
        // may prewarm: a follow-up whose version lookup merely threw must never
        // be treated as new (that would restart its warm preview workspace).
        let versionsQuerySucceeded = false;
        try {
          existingVersionsForChat = await chatRepo.getVersionsByChat(engineChat.id);
          versionsQuerySucceeded = true;
        } catch {
          existingVersionsForChat = [];
        }
        if (existingVersionsForChat.length === 0) {
          const runStatus = readRunStatusForChat(engineChat.id);
          if (runStatus && runStatus.status === "aborted" && !runStatus.versionId) {
            return attachSessionCookie(
              NextResponse.json(
                {
                  error: "versionless_chat_aborted",
                  message:
                    "Den här chatten har ingen version att reparera — generationen avbröts. Starta om i en ny chat.",
                  chatStatus: {
                    status: runStatus.status,
                    statusReason: runStatus.statusReason,
                    hasVersion: false,
                    updatedAt: runStatus.updatedAt,
                  },
                },
                { status: 409 },
              ),
            );
          }
        }

        // Imported-repo detection (verbatim v0-template / ZIP chats): reuses
        // the version list already loaded above. Fail-open to `false` on a
        // failed versions query — same default as finalize's independent
        // `chatHasImportedRepoVersion` lookup (strict scaffold behavior).
        // Computed HERE (before the delta-brief phase) so clear-redesign
        // delta-briefs never seed an imported repo with Sajtmaskin
        // scaffold/variant hints from a keyword pre-match.
        const importedRepoMode =
          versionsQuerySucceeded &&
          existingVersionsForChat.some((v) => v.edit_kind === "imported_repo");

        const resolvedModelId = modelSelection.modelId;
        const resolvedModelTier = modelSelection.modelTier;
        const buildProfileId = getBuildProfileId(resolvedModelTier);
        const resolvedThinking =
          typeof thinking === "boolean" ? thinking : getDefaultThinkingEnabled();
        const resolvedImageGenerations =
          typeof imageGenerations === "boolean" ? imageGenerations : true;
        const metaBuildMethod = parsedMeta.buildMethod;
        const metaPromptSourceKind = parsedMeta.promptSourceKind;
        const metaPromptSourceTechnical = parsedMeta.promptSourceTechnical;
        const metaPromptSourcePreservePayload = parsedMeta.promptSourcePreservePayload;
        const metaPlanMode = parsedMeta.planMode;
        const metaEngineBaseVersionId = parsedMeta.engineBaseVersionId;
        // 5-2: the version the client believes is newest. Read raw (kept out of
        // parse-chat-request-meta to keep this gate self-contained) and only
        // sent by the regular follow-up path — explicit override passes
        // (F3/autofix) omit it and are exempt from the stale-base gate below.
        const metaEngineLatestKnownVersionId =
          meta &&
          typeof meta === "object" &&
          typeof (meta as Record<string, unknown>).engineLatestKnownVersionId === "string"
            ? ((meta as Record<string, unknown>).engineLatestKnownVersionId as string).trim() ||
              null
            : null;
        const metaAppProjectId = parsedMeta.appProjectId;
        // Follow-ups do not carry the init brief inline. For clear-redesign
        // follow-ups, a delta-brief is generated below. Otherwise `metaBrief`
        // stays null — but the original brief still lives in the chat's
        // orchestration_snapshot and is applied to the system prompt
        // downstream. The hasPersistedBrief flag below lets the model-info
        // panel ("Brief: applicerad / Systempromt: NK tecken" — SAJ-6/B5)
        // surface that the brief is still in effect for follow-ups, not just
        // for first prompts and clear-redesign deltas.
        let metaBrief: Record<string, unknown> | null = null;
        const hasPersistedBrief = Boolean(
          extractBriefSummaryFromSnapshot(
            engineChat.orchestration_snapshot as Record<string, unknown> | null,
          ),
        );
        const metaPromptAssistModel = parsedMeta.promptAssistModel;
        const metaPromptAssistDeep = parsedMeta.promptAssistDeep;
        const designReferences = summarizeDesignReferences(requestAttachments);
        // Scope-clarification retry (prod chat e8bd3ba6): when the previous
        // turn stopped on a follow-up scope clarification and the current
        // message is one of its quick-reply options, recover the ORIGINAL
        // detailed request — the option text alone must never become the
        // whole generation prompt.
        const requestedProjectChange = metaAppProjectId && engineChat.project_id !== metaAppProjectId;
        const registryOrder = parsedMeta.buildOrder;
        const acceptedRegistryChoice = registryOrder?.registryChoice;
        if (meta?.buildOrder?.registryChoice && (!acceptedRegistryChoice || importedRepoMode ||
            requestedProjectChange || metaPlanMode || metaPromptSourceKind === "autofix" ||
            parsedMeta.buildIntent !== "website" ||
            metaEngineBaseVersionId !== acceptedRegistryChoice.versionId ||
            message !== registryChoiceCustomerOrder(acceptedRegistryChoice) ||
            parsedMeta.originalCustomerPrompt !== message || !registryOrder ||
            !hasVerifiedRegistryChoice(chatId, registryOrder, OPENCLAW.gatewayToken))) {
          return attachSessionCookie(NextResponse.json({
            error: "invalid_registry_choice", message: "Blockvalet kunde inte bindas till byggordern.",
          }, { status: 409 }));
        }
        // Referensvägen: ett valt block utan verifierad installation. Ordern
        // är den text kunden godkände i förslagsytan; källan läses här, före
        // lås och krediter, så ett oläsbart block aldrig startar ett bygge.
        const acceptedRegistryReference = registryOrder?.registryReference;
        if (meta?.buildOrder?.registryReference && (!acceptedRegistryReference ||
            requestedProjectChange || metaPlanMode || metaPromptSourceKind === "autofix" ||
            parsedMeta.buildIntent !== "website" ||
            message !== registryReferenceCustomerOrder(acceptedRegistryReference) ||
            parsedMeta.originalCustomerPrompt !== message)) {
          return attachSessionCookie(NextResponse.json({
            error: "invalid_registry_reference", message: "Blockvalet kunde inte bindas till byggordern.",
          }, { status: 409 }));
        }
        const registryReferenceSource = acceptedRegistryReference
          ? await readRegistryReferenceSource(acceptedRegistryReference, { signal: generationAbortSignal(req) })
          : null;
        if (acceptedRegistryReference && !registryReferenceSource) {
          return attachSessionCookie(NextResponse.json({
            error: "registry_reference_unavailable",
            message: "Blockets källa gick inte att läsa från registret just nu. Välj ett annat alternativ eller försök igen om en stund.",
          }, { status: 409 }));
        }
        // B4: Alinas förlagor i start_build. Läses här, före lås och krediter,
        // och bara på servern: en licensierad källa når aldrig kundens webbläsare.
        // Ett oläsbart block hoppas över; det är ett förslag, inte kundens blockval.
        const agentComponentSeeds = !acceptedRegistryChoice && !acceptedRegistryReference &&
            registryOrder?.references?.components?.length
          ? await import("@/lib/openclaw/component-source.server")
            .then(({ buildAgentComponentSeeds }) =>
              buildAgentComponentSeeds(registryOrder.references?.components, { signal: generationAbortSignal(req) }))
            .catch(() => null)
          : null;
        const heroCorrectionRevision = meta?.heroCorrectionFilesRevision;
        const postBuildRepairRevision = meta?.postBuildRepairFilesRevision;
        const repairExecution = meta?.postBuildRepairExecution;
        const latestRepairBase = existingVersionsForChat[0];
        if (postBuildRepairRevision || repairExecution) {
          if (!postBuildRepairRevision || !repairExecution ||
              (repairExecution.trigger === "automatic" && repairExecution.attemptId !== repairExecution.agentActionId)) {
            return attachSessionCookie(NextResponse.json({
              error: "post_build_repair_identity_required",
              message: "Den ursprungliga kundturen och reparationsåtgärdens ID krävs.",
            }, { status: 400 }));
          }
          if (requestedProjectChange || metaPlanMode || metaPromptSourceKind !== "autofix" || !latestRepairBase ||
              latestRepairBase.id !== metaEngineBaseVersionId || latestRepairBase.files_revision !== postBuildRepairRevision) {
            return attachSessionCookie(NextResponse.json({
              error: "stale_post_build_repair",
              message: "Det verifierade byggfelet hör inte längre till den senaste filrevisionen.",
            }, { status: 409 }));
          }
          // The chat is already owner-verified and locked. Read its messages
          // after the lock so a concurrent or earlier attempt can never be missed.
          const repairChat = await chatRepo.getChat(engineChat.id);
          const history = checkPostBuildRepairHistory(repairChat?.messages ?? [], latestRepairBase.message_id, repairExecution);
          if (history !== "allowed") {
            return attachSessionCookie(NextResponse.json({
              error: history === "duplicate" ? "duplicate_post_build_repair" : "post_build_repair_origin_mismatch",
              message: history === "duplicate"
                ? "Reparationsförsöket är redan registrerat för kundturen."
                : "Den sparade versionen hör till en annan kundtur eller åtgärd.",
            }, { status: 409 }));
          }
          const repair = await readPostBuildRepairEvidence(latestRepairBase);
          if (!repair || repair.filesRevision !== postBuildRepairRevision) {
            return attachSessionCookie(NextResponse.json({
              error: "stale_post_build_repair",
              message: "Det verifierade byggfelet hör inte längre till den senaste filrevisionen.",
            }, { status: 409 }));
          }
          // Rebuild from the approved current diagnostic rather than trusting prose
          // supplied by the agent or client as the repair instruction.
          message = buildAutoFixPrompt({
            chatId, versionId: latestRepairBase.id, reasons: ["verified_post_build_failure"],
            postBuildRepair: { ...repair, execution: repairExecution },
          });
        }
        if (heroCorrectionRevision && requestedProjectChange) {
          return attachSessionCookie(NextResponse.json({ error: "Korrigeringen hör till ett annat projekt." }, { status: 403 }));
        }
        if (requestedProjectChange) {
          // IDOR guard: the caller can request a re-mapping to any
          // project id, so we must independently verify they actually
          // own the target project before re-pointing the chat row.
          const ownedTarget = ownedBuildTarget;
          if (!ownedTarget) {
            return attachSessionCookie(NextResponse.json({ error: "forbidden" }, { status: 403 }));
          }
          try {
            if (!await chatRepo.updateChatProjectId(engineChat.id, ownedTarget.id)) {
              return attachSessionCookie(NextResponse.json({ error: "project_mapping_unavailable" }, { status: 503 }));
            }
            engineChat.project_id = ownedTarget.id;
          } catch (error) {
            console.warn(
              "[API/engine/chats/:chatId/stream] Failed to repair chat project mapping",
              {
                chatId,
                currentProjectId: engineChat.project_id,
                targetProjectId: ownedTarget.id,
                error: error instanceof Error ? error.message : String(error),
              },
            );
            return attachSessionCookie(NextResponse.json({ error: "project_mapping_unavailable" }, { status: 503 }));
          }
        }

        const previousBase = await resolveFollowUpPreviousBase(chatId, metaEngineBaseVersionId);
        const previousFiles = previousBase.files;
        // Kampanjens utkast är en förlaga (`draft-version.ts`). En reparation
        // skriver över sin målversion och ett integrationsbygge ärver sin
        // designversion, så båda kräver en byggd version: aldrig utkastet som
        // mål, och aldrig en tom bas i en chatt som bara har utkastet.
        if (metaPromptSourceKind === "autofix" || parsedMeta.lifecycleStage === "integrations") {
          const drafts = existingVersionsForChat.filter((v) => v.edit_kind === KOSTNADSFRI_DRAFT_EDIT_KIND);
          if (drafts.length > 0 &&
              (!previousBase.versionId || drafts.some((v) => v.id === metaEngineBaseVersionId))) {
            return attachSessionCookie(NextResponse.json(KOSTNADSFRI_DRAFT_NEEDS_BUILD, { status: 409 }));
          }
        }
        // SM-201, SM-215: the builder's automatic autofix asks to be treated as
        // system-started (`meta.systemAutofix`). The label grants nothing: the
        // server checks the base, its own CSS findings and the chat's earlier
        // receipts, read after the lock (`system-autofix.ts`), and then writes
        // the repair prompt itself, without the client's text or system
        // prompt. A turn that is not shaped as the automatic fix (another
        // source, plan mode, a project change, a build order, post-build or
        // hero fields, attachments, or a paid repair the customer accepted) is
        // the customer's: the label is ignored, and the turn is counted and
        // refused by the account's block like any build start. A turn shaped
        // as the automatic fix that the server cannot verify (an unreadable
        // history, a newer version or revision, a revision that is not from our
        // own generation or repair, a second attempt, no CSS error) runs
        // nothing: 409, so it never becomes the customer's turn with the
        // client's text.
        let systemAutofix: VerifiedSystemAutofix | null = null;
        if (meta?.systemAutofix === true && metaPromptSourceKind === "autofix" && !metaPlanMode &&
            !requestedProjectChange && !meta?.buildOrder && !promptSource && meta?.acceptPaidRepair !== true &&
            !postBuildRepairRevision && !repairExecution && !heroCorrectionRevision && !meta?.heroCorrectionSource &&
            requestAttachments.length === 0) {
          const latestVersion = versionsQuerySucceeded ? existingVersionsForChat[0] : undefined;
          const [systemChat, customerEdited] = latestVersion
            ? await Promise.all([
                chatRepo.getChat(engineChat.id).catch(() => null),
                hasCustomerFilesEdit(systemAutofixEditCheckVersionIds(latestVersion)).catch(() => null),
              ])
            : [null, null];
          systemAutofix = verifySystemAutofix({
            chatId,
            baseVersionId: metaEngineBaseVersionId,
            latest: latestVersion,
            base: previousBase,
            messages: systemChat?.messages ?? null,
            customerEdited,
          });
          if (!systemAutofix) {
            return attachSessionCookie(NextResponse.json(SYSTEM_AUTOFIX_UNVERIFIED, { status: 409 }));
          }
          message = systemAutofix.message;
          system = undefined;
        }
        const followUpClarificationAnswer = collectFollowUpClarificationAnswer(engineChat.messages, message);
        // Kundens sida och placering binds mot den sparade versionens filer:
        // instruktionen namnger sidfilen och filkontexten fäster den nedan.
        const registryReferenceBuild = acceptedRegistryReference && registryReferenceSource
          ? buildRegistryReferenceInstructions(acceptedRegistryReference, registryReferenceSource, previousFiles)
          : null;
        const registryReferenceInstructions = registryReferenceBuild?.instructions ?? null;
        // Refresh under the generation lock. The initial authorization read
        // can predate a competing send whose stream has since released it.
        const registryChat = acceptedRegistryChoice && versionsQuerySucceeded &&
          !heroCorrectionRevision && !postBuildRepairRevision &&
          previousBase.versionId === acceptedRegistryChoice.versionId &&
          previousBase.filesRevision === acceptedRegistryChoice.filesRevision
          ? await getEngineChatByIdForRequest(req, chatId, { sessionId })
          : null;
        const acceptedRegistryBlock = acceptedRegistryChoice && registryChat
          ? resolveAcceptedRegistryBlock(acceptedRegistryChoice,
              await readRegistryChoiceBase(registryChat.id, existingVersionsForChat[0], registryChat.messages),
              previousFiles, registryOrder?.registryCustomerRequest,
              readRegistryChoicePreviousSourceParts(existingVersionsForChat[0], existingVersionsForChat, registryChat.messages))
          : null;
        if (registryChat && parsedMeta.buildOrder) {
          if (wasRegistryChoiceSubmitted(registryChat.messages, parsedMeta.buildOrder)) {
            return attachSessionCookie(NextResponse.json({
              error: "registry_choice_already_submitted", message: "Det här blockförslaget har redan skickats.",
            }, { status: 409 }));
          }
          engineChat.messages = registryChat.messages;
        }
        if (acceptedRegistryChoice && !acceptedRegistryBlock) {
          return attachSessionCookie(NextResponse.json({
            error: "registry_choice_unavailable",
            message: "Blockvalet går inte längre att bygga från den här versionen. Be om ett nytt förslag från den senaste designversionen.",
          }, { status: 409 }));
        }
        if (postBuildRepairRevision && previousBase.filesRevision !== postBuildRepairRevision) {
          return attachSessionCookie(NextResponse.json({
            error: "stale_post_build_repair",
            message: "Den senaste filrevisionen har ändrats. Granska den på nytt före reparation.",
          }, { status: 409 }));
        }
        if (
          !requestedProjectChange && engineChat.project_id &&
          existingVersionsForChat.length === 0 &&
          !previousBase.versionId && previousFiles.length === 0
        ) {
          let order: Awaited<ReturnType<typeof getGuidedChoicesForFirstChat>>;
          try {
            order = await getGuidedChoicesForFirstChat(engineChat.project_id, engineChat.id, usageOwnerId);
            if (order && !versionsQuerySucceeded) {
              // An empty base can also mean an existing version has unreadable files.
              const versions = await chatRepo.getVersionsByChat(engineChat.id);
              if (versions.length > 0) order = null;
            }
          } catch {
            return attachSessionCookie(NextResponse.json({
              error: "guided_order_unavailable",
              message: "Det gick inte att kontrollera dina sparade byggval. Försök igen.",
              retryable: true,
            }, { status: 503 }));
          }
          if (order) {
            ({ parsedMeta, system } = restoreGuidedInit(order, meta, parsedMeta, system));
          }
        }
        let confirmedHeroOrder: ConfirmedHeroOrder | undefined;
        if (meta?.heroCorrectionSource && !heroCorrectionRevision) {
          return attachSessionCookie(NextResponse.json({ code: "hero_correction_unavailable" }, { status: 409 }));
        }
        if (heroCorrectionRevision) {
          const latest = existingVersionsForChat[0];
          // The chat is already owner-checked and locked. Require its actual newest row,
          // the revision read with the base files, and an order for that exact revision.
          if (versionsQuerySucceeded && !importedRepoMode && !metaPlanMode && metaPromptSourceKind !== "autofix" &&
              parsedMeta.lifecycleStage === "design" && latest?.lifecycle_stage === "design" &&
              metaEngineBaseVersionId && latest.id === metaEngineBaseVersionId &&
              previousBase.versionId === latest.id && previousFiles.length &&
              latest.files_revision === heroCorrectionRevision && previousBase.filesRevision === heroCorrectionRevision) {
            const base = { versionId: latest.id, filesRevision: heroCorrectionRevision };
            const source = meta?.heroCorrectionSource ?? base;
            const choice = await getConfirmedHeroSource(engineChat.id, usageOwnerId, base, source);
            if (choice) confirmedHeroOrder = { base, source, choice };
          }
          if (!confirmedHeroOrder) {
            return attachSessionCookie(NextResponse.json({
              error: "Herovalet hör inte längre till den aktuella filrevisionen. Öppna versionsdiagnostiken igen.",
              code: "hero_correction_unavailable",
            }, { status: 409 }));
          }
        }
        const metaBuildIntent = parsedMeta.buildIntent;
        const metaScaffoldMode = parsedMeta.scaffoldMode;
        const metaScaffoldId = parsedMeta.scaffoldId;
        const promptOrchestration = orchestratePromptMessage({
          // On a consumed scope-clarification answer, orchestrate the ORIGINAL
          // request so the follow-up wrapping below carries the user's detailed
          // instructions as the "Requested Changes" body (the chosen option is
          // re-attached in the clarification-answer wrapper further down).
          message: followUpClarificationAnswer?.sourceUserMessage ?? message,
          buildMethod: metaBuildMethod,
          buildIntent: metaBuildIntent,
          isFirstPrompt: false,
          attachmentsCount: requestAttachments.length,
          hardCap: MAX_PROMPT_HANDOFF_CHARS,
          promptSourceKind: metaPromptSourceKind,
          promptSourceTechnical: metaPromptSourceTechnical,
          promptSourcePreservePayload: metaPromptSourcePreservePayload,
        });
        debugLog("orchestration", "Follow-up prompt assist + strategy (request meta)", {
          chatId,
          promptAssistModel: metaPromptAssistModel,
          promptAssistDeep: metaPromptAssistDeep,
          promptStrategy: promptOrchestration.strategyMeta.strategy,
          promptType: promptOrchestration.strategyMeta.promptType,
        });
        let optimizedMessage = promptOrchestration.finalMessage;
        optimizedMessage = prependOrchestrationContinuityToFollowUp(
          optimizedMessage,
          engineChat.orchestration_snapshot ?? null,
        );

        // 5-2 stale-base gate — mirrors finalize-design's `stale_design_version`
        // 409 (finalize-design/route.ts). A follow-up must not silently build
        // on a superseded base when a second writer (other client/agent,
        // background repair) has advanced the chat. The client reports which
        // version it believes is newest (`engineLatestKnownVersionId`); if the
        // server already has a newer preferred/latest version than that, the
        // client's whole view is stale → 409 so the user reloads. Deliberately
        // editing an OLDER version (BuilderShellContent.tsx:181-212) stays
        // allowed: there the client's known-latest still equals the server's,
        // only `engineBaseVersionId` is older — so neither leg below is true.
        if (metaEngineBaseVersionId && metaEngineLatestKnownVersionId) {
          const serverPreferredVersionId = await resolveChatPreferredVersionId(engineChat.id);
          const clientViewIsStale =
            serverPreferredVersionId !== null &&
            metaEngineLatestKnownVersionId !== serverPreferredVersionId &&
            metaEngineBaseVersionId !== serverPreferredVersionId;
          if (clientViewIsStale) {
            debugLog("orchestration", "Follow-up stale base gated (409)", {
              chatId,
              requestedBaseVersionId: metaEngineBaseVersionId,
              clientLatestVersionId: metaEngineLatestKnownVersionId,
              latestVersionId: serverPreferredVersionId,
            });
            return attachSessionCookie(
              NextResponse.json(
                {
                  error: "stale_base_version",
                  reason: "stale_base_version",
                  requestedBaseVersionId: metaEngineBaseVersionId,
                  clientLatestVersionId: metaEngineLatestKnownVersionId,
                  latestVersionId: serverPreferredVersionId,
                  message:
                    "En nyare version finns. Ladda om för att bygga vidare på den senaste versionen.",
                },
                { status: 409 },
              ),
            );
          }
        }
        // PHASE A of the F3-continuation contract (full doc on
        // `resolveF3ContinuationPhaseA` in f3-continuation-phase.ts):
        // classify the reply and provisionally inherit the F3 stage for an
        // approving reply so the env-readiness gate + credit gate run
        // against the real F3 intent.
        // The customer's version-bound design correction cannot approve a pending integration.
        const f3ContinuationDecision = confirmedHeroOrder ? null : await resolveF3ContinuationPhaseA({
          chatId,
          message,
          engineChat,
          parsedMeta,
          metaPlanMode,
          metaPromptSourceKind,
          metaPromptSourcePreservePayload,
          metaPromptSourceTechnical,
          metaEngineBaseVersionId,
        });
        // P2 F3-loop (åtgärd 4): a REJECT-classified reply ends F3 calmly
        // WITHOUT any generation (see `handleF3RejectClose`).
        const f3RejectResponse = await handleF3RejectClose({
          f3ContinuationDecision,
          engineChat,
          chatId,
          message,
          promptStartedAt,
          req,
          attachSessionCookie,
        });
        if (f3RejectResponse) {
          return f3RejectResponse;
        }
        // M#818-2: F3 env-readiness gate (see `runF3ReadinessGate`). Early
        // Response on every gated path; otherwise the file-derived build
        // spec is threaded to the generation's dynamic context.
        const f3GateResult = await runF3ReadinessGate({
          chatId,
          message,
          engineChat,
          parsedMeta,
          metaPlanMode,
          metaEngineBaseVersionId,
          f3ContinuationDecision,
          previousFiles,
          attachSessionCookie,
        });
        if (f3GateResult instanceof Response) {
          return f3GateResult;
        }
        // The autofix overwrites its base version. On a version waived after
        // our fault, book the repair before the credit gate: past the two
        // free ones it is refused here, before any work, until the customer
        // agrees to pay (`acceptPaidRepair`); then it is an ordinary repair.
        // Any autofix that is not a free one is refused here too while the
        // version's repair cap holds (SM-200).
        let openOrderRepair = false;
        if (!metaPlanMode && metaPromptSourceKind === "autofix" && metaEngineBaseVersionId) {
          const booking = await bookWaivedVersionRepair({
            chatId,
            versionId: metaEngineBaseVersionId,
            claimKey: getLlmUsageContext().claimKey,
            acceptPaid: meta?.acceptPaidRepair === true,
          });
          if (booking.kind === "refused") return attachSessionCookie(booking.response);
          if (booking.kind === "booked") waivedRepair = booking.repair;
          if (booking.kind === "none") openOrderRepair = booking.openOrder === true;
        }
        // A free booking exists only on a waived version's marker, written on
        // the server above: one of the version's two free repairs.
        const freeWaivedRepair = waivedRepair !== null && !waivedRepair.paid;
        // D04, point B, and the coordinator's decision on fynd F5 (#2231): the
        // build block refuses a new build start and a paid repair the customer
        // explicitly accepted (a paid booking on a waived version). It never
        // refuses the plan dialog, one of the two free repairs, a system
        // autofix the server verified above of a version whose own order is
        // still open (checked on its marker above), or a post-build repair
        // whose identity and evidence the server matched above. The client's
        // autofix meta alone is a build start, whether the order is closed
        // (fynd F3 on #2210) or open (SM-201): an own client must not pass the
        // block with free text.
        const verifiedPostBuildRepair = metaPromptSourceKind === "autofix" &&
          Boolean(postBuildRepairRevision && repairExecution);
        const buildBlockExempt = metaPlanMode || freeWaivedRepair ||
          (!waivedRepair?.paid && ((openOrderRepair && systemAutofix !== null) || verifiedPostBuildRepair));
        const creditContext = {
          modelId: resolvedModelId,
          thinking: resolvedThinking,
          imageGenerations: resolvedImageGenerations,
          attachmentsCount: requestAttachments.length,
        };
        // D5 (2026-12-07): a direct-link quick builder is free only on Låg,
        // Mellan and Hög. Above that the campaign stays out of the gate, so the
        // run is an ordinary paid run and never takes a free quick slot.
        const campaignTierLocked = !metaPlanMode && await kostnadsfriQuickTierLocked({
          projectId: engineChat.project_id,
          chatId,
          modelTier: resolvedModelId,
        });
        const creditCheck = await prepareGenerationCredits(req, "prompt.refine", creditContext, {
          sessionId,
          allowFreeGeneration: !metaPlanMode,
          fixedPriceOnly: Boolean(metaPlanMode),
          campaignProjectId: !metaPlanMode && !campaignTierLocked ? engineChat.project_id : null,
          campaignPhase: "continuation",
          campaignChatId: chatId,
          // Planläget och en direktlänksbyggare över Hög räknas inte mot
          // kampanjen, men ett kreditavslag i ett kampanjprojekt ska visas som
          // före H25: kampanjkontot kan inte köpa. Bara för fältet i 402-svaret.
          campaignRefusalProjectId: metaPlanMode || campaignTierLocked ? engineChat.project_id : null,
          // One of the two free repairs of a waived version needs no balance,
          // as on the manual repair route. Only that booking: a paid one, an
          // unbooked autofix and every other run keep the start requirement.
          ...(waivedRepair && !waivedRepair.paid && { startRequirementWaived: true }),
        }, {
          qualityGateBuildBlock: !buildBlockExempt,
          // B1 on #2290: the guard on our cost refuses a build start after the
          // account's stops on our install tooling, never a paid repair the
          // customer accepted (an ordinary repair under the usual rules) or a
          // system autofix the server verified. An autofix the server could
          // not verify is the customer's build start, as for the caps.
          ourCostBuildBlock: !buildBlockExempt && !waivedRepair?.paid && systemAutofix === null,
        });
        if (!creditCheck.ok) {
          // Grinden ligger före prompt-loggen och före user-raden, så ett avslag
          // i plan-läget lämnade tidigare inget durabelt spår alls — en av de
          // öppna kandidaterna bakom prod-chatten 785c8d7a. Se plan-mode-trace.
          if (metaPlanMode) {
            recordPlanModeCreditGateRejectedDetached({
              chatId,
              sessionId,
              userId: usageOwnerId,
              appProjectId: metaAppProjectId,
              modelTier: resolvedModelTier,
              status: creditCheck.response.status,
              cost: creditCheck.cost,
              promptChars: message.length,
            });
          }
          // A paid repair the customer agreed to: say why it is not free.
          // Its booking goes back below, since nothing started.
          if (waivedRepair?.paid) {
            return attachSessionCookie(await withStreamInterruptionRepairCapNotice(creditCheck.response));
          }
          return attachSessionCookie(creditCheck.response);
        }
        acquiredUserGenerationLock = creditCheck.generationLock;
        const accepted = await acceptBuildRequest(buildRequest, engineChat.id, {
          userLock: acquiredUserGenerationLock, chatLock: acquiredGenerationLock, message: requestedMessage,
        });
        if (accepted) return attachSessionCookie(accepted);
        acceptedBuildRequest = buildRequest;
        admitted = true;
        // H24: the build runs on when the customer leaves; Avbryt reaches it through the receipt.
        if (buildRequest) watchGenerationStop(buildRequest.id, () => readBuildStopRequested(buildRequest));
        const { fileDerivedTier3BuildSpec, f3ResolvedBaseVersionId } = f3GateResult;
        // OMTAG Fas 2·A / E2: unified follow-up predicate. `isOrchestrationFollowUp`
        // drives routing + orchestration decisions in this function;
        // `hasMergeablePrevious` is forwarded (via `previousFilesCount`) to
        // orchestrate and, downstream, to finalize-merge so all three lanes
        // agree on the same answer for the same inputs. Every local
        // `previousFiles.length > 0` check below reads from the predicate
        // result instead of re-deriving it inline.
        const followUpPredicate = deriveFollowUpStateFromInputs({
          persistedScaffoldId: engineChat.scaffold_id ?? null,
          previousFilesCount: previousFiles.length,
        });
        const hasFollowUpBase = followUpPredicate.isOrchestrationFollowUp;
        const existingRoutePaths = hasFollowUpBase
          ? extractAppRoutePathsFromFilePaths(previousFiles.map((file) => file.path))
          : [];

        const existingShellRoutePaths = hasFollowUpBase
          ? extractAppRoutePathsFromFilePaths(
              previousFiles
                .filter((file) => isShellPageContent(file.content ?? ""))
                .map((file) => file.path),
            )
          : [];

        const skipIntentClassification =
          metaPromptSourcePreservePayload || metaPromptSourceTechnical;
        // Scope-clarification answers send a short reply as the current
        // message. Classify intent against the original gated request so
        // clear-redesign keeps its delta-brief/scaffold-unlock semantics on
        // turn 2.
        const followUpIntentMessage =
          acceptedRegistryBlock || registryReferenceInstructions ? message :
            followUpClarificationAnswer?.sourceUserMessage ?? readOriginalCustomerPrompt(parsedMeta, message);
        // Backoffice 2.0 fas 6: strategy-aware classification. Default
        // manifest config is "keyword", so this resolves to the exact same
        // deterministic result as before; only an explicit `small-llm` opt-in
        // takes the LLM path (with fail-safe fallback to the same keyword
        // classifier). See follow-up-intent-router.ts.
        const followUpIntent = acceptedRegistryBlock || registryReferenceInstructions ? "clear-refine" :
          hasFollowUpBase && !skipIntentClassification
            ? followUpClarificationAnswer
              ? // The chosen quick-reply carries the intent the original prompt
                // lacked ("Gör en tydlig redesign …" → clear-redesign). Classify
                // answer-first so delta-brief/scaffold-unlock still fire, while
                // capability detection and the wrapper below keep reading the
                // original detailed request.
                classifyFollowUpClarificationAnswerIntent(
                  followUpClarificationAnswer.answer,
                  followUpClarificationAnswer.sourceUserMessage,
                )
              : await classifyFollowUpIntentWithStrategy(followUpIntentMessage)
            : "neutral";
        // Plan 06 (2026-04-24): detect dossier-mappable capabilities in the
        // follow-up text so `selectDossiersForRequest` actually sees the
        // signal even when the snapshot-hydrated brief and the keyword-based
        // `inferCapabilities` pass both miss it (Plan 01 smoke run 2). Skip
        // when intent classification is suppressed (auto-repair / payload
        // preservation passes) — those re-enter the same pipeline and would
        // otherwise re-trigger capability injection on every repair pass.
        // Katalogval från Byggblock-panelen skickar det deterministiska
        // formatet `Lägg till byggblocket "<label>" (id: <dossier-id>)`.
        // De flesta manifest-etiketter matchar ingen vokabulär, så utan
        // id-pre-detektorn vore ett katalogval en tyst no-op (ingen
        // capability begärd → ingen dossier injicerad). Id:t slås upp mot
        // registret; okända id:n ignoreras fail-safe.
        const followUpCapabilityDetection: FollowUpCapabilityDetection =
          hasFollowUpBase && !skipIntentClassification
            ? mergeDossierIdCapabilities(
                detectFollowUpCapabilities(followUpIntentMessage),
                followUpIntentMessage,
                (id) => getDossierById(id)?.capability ?? null,
              )
            : {
                capabilities: [],
                capabilityIds: [],
                tierByCapability: {},
                wordCount: 0,
                referencesExistingCapability: false,
                modifyReferenceMatches: [],
              };
        if (followUpCapabilityDetection.capabilityIds.length > 0) {
          devLogAppend("in-progress", {
            type: "followup.capability.detected",
            chatId,
            followUpIntent,
            capabilityIds: followUpCapabilityDetection.capabilityIds,
            tierByCapability: followUpCapabilityDetection.tierByCapability,
            referencesExistingCapability: followUpCapabilityDetection.referencesExistingCapability,
            modifyReferenceMatches: followUpCapabilityDetection.modifyReferenceMatches,
          });
        }
        // Follow-ups no longer stop on a canned scope-clarification card
        // ("Vad vill du att jag fokuserar på…" / "…riktig redesign?"). Prod
        // chats 28af0778 and e8bd3ba6 got that card for "fixa.. grafiken e
        // ful" and a hydration bug report — irrelevant questions that dropped
        // the user's context. `ambiguous-*` intents now generate directly and
        // stay design-locked (build-dynamic-context treats everything except
        // `clear-redesign` as keep-current-design); the assistant summary at
        // the end of the turn is where interpretation gets communicated.

        // Delta-brief for clear-redesign follow-ups (see
        // `runClearRedesignDeltaBriefPhase` — also writes back to
        // `parsedMeta.brief`). The phase may skip its LLM pass for an
        // OpenClaw-prepared prompt (`promptSource: "openclaw-prepared"`,
        // OC_EDIT-gated) — `skipReason` is telemetry-only.
        const deltaBriefPhase = await runClearRedesignDeltaBriefPhase({
          chatId,
          engineChat,
          followUpIntent,
          hasFollowUpBase,
          followUpIntentMessage,
          message,
          importedRepoMode,
          requestPromptSource: typeof promptSource === "string" ? promptSource : null,
          metaScaffoldMode,
          metaScaffoldId,
          metaBuildIntent,
          metaPromptAssistModel,
          resolvedModelTier,
          resolvedImageGenerations,
          req,
          parsedMeta,
        });
        metaBrief = deltaBriefPhase.brief;
        // Kampanjens första bygge efter Alinas frågor: chattens enda version är
        // utkastet, som är en referens och ingen bas. Servern skriver briefen
        // och lägger företagets uppgifter, svaren och utkastets utseende till
        // kodgenereringen (se `campaign-first-build-phase.ts`).
        const campaignFirstBuild =
          !hasFollowUpBase && versionsQuerySucceeded && !metaPlanMode && metaPromptSourceKind !== "autofix" &&
          !parsedMeta.brief && engineChat.project_id &&
          existingVersionsForChat.some((v) => v.edit_kind === KOSTNADSFRI_DRAFT_EDIT_KIND)
            ? await runCampaignFirstBuildPhase({
                chatId,
                projectId: engineChat.project_id,
                message: followUpIntentMessage,
                metaPromptAssistModel,
                resolvedModelTier,
                resolvedImageGenerations,
                req,
                parsedMeta,
              })
            : null;
        // The invitation's draft could not be read: stop before the user row,
        // so the turn is ours and never the customer's failed attempt.
        if (campaignFirstBuild instanceof Response) return attachSessionCookie(campaignFirstBuild);
        if (campaignFirstBuild) {
          metaBrief = campaignFirstBuild.brief ?? metaBrief;
          optimizedMessage = [optimizedMessage, campaignFirstBuild.context].join("\n\n");
        }
        let versionExcerptBudget = 0;
        if (hasFollowUpBase) {
          const followUpFileContext = buildFollowUpFileContextDecision({
            message: followUpIntentMessage,
            submittedOrder: parsedMeta.buildOrder ? message : undefined,
            orderPagePath: acceptedRegistryBlock?.pagePath ?? registryReferenceBuild?.pagePath ?? undefined,
            previousFiles,
            followUpIntent,
            skipIntentClassification,
          });
          const fileCtx = followUpFileContext.fileContext;
          if (!skipIntentClassification) {
            // Current source has first claim on the file-context budget.
            versionExcerptBudget = followUpFileContext.maxChars - fileCtx.summary.length - 2;
          }

          // OMTAG Fas 2·A / E1: follow-up rules live in the system prompt's
          // `## Generation Mode: Follow-Up` block (intro.ts). Previously this
          // user-turn section restated the same guidance (~4 lines × 2 branches
          // = ~900 chars) as `elementPreservationReminder` + the intro lines
          // below. We keep only (a) a single pointer to the system-prompt
          // section so the LLM can re-anchor, and (b) genuinely unique
          // guidance — the `clear-redesign` aggressive-rewrite lines, which
          // are NOT in the system prompt. Measured saving: ~250 tokens per
          // non-redesign follow-up (see docs/plans/active/llm-flow-quickwins.md
          // Q11.1 and gpt_review/filer/E-easy-medium-layer.md E1).
          const FOLLOW_UP_SYSTEM_POINTER =
            "(Follow-up rules: see system prompt § Generation Mode: Follow-Up.)";

          if (skipIntentClassification) {
            optimizedMessage = wrapWithSection({
              heading: PROMPT_WRAPPER_HEADINGS.existingProjectFilesReference,
              introLines: [
                "Apply the requested change precisely. Do not modify unrelated sections or files.",
                FOLLOW_UP_SYSTEM_POINTER,
              ],
              body: fileCtx.summary,
              divider: true,
              trailingBody: optimizedMessage,
            });
          } else {
            const redesignLines =
              followUpIntent === "clear-redesign"
                ? [
                    "The user wants a genuine redesign of the existing site, not a small refinement.",
                    "Replace the visual identity, background treatment, layout rhythm, and dominant UI patterns where needed.",
                    "Rewrite the main experience aggressively enough that the result feels new. You may replace globals.css, app/page.tsx, and other dominant UI files.",
                    "Do not preserve the previous design language unless the user explicitly asked to keep parts of it.",
                    "You may still reuse useful content or information architecture from the current project when relevant.",
                  ]
                : [FOLLOW_UP_SYSTEM_POINTER];
            optimizedMessage = [
              wrapWithSection({
                heading: PROMPT_WRAPPER_HEADINGS.followUpEditingMode,
                introLines: redesignLines,
                body: fileCtx.summary,
              }),
              "",
              PROMPT_WRAPPER_HEADINGS.requestedChanges,
              "",
              optimizedMessage,
            ].join("\n");
          }
        }

        if (followUpClarificationAnswer) {
          // The trailing body is the ORIGINAL request (already orchestrated +
          // follow-up-wrapped above), so the LLM sees both the detailed
          // instructions and the chosen scope option.
          optimizedMessage = wrapWithSection({
            heading: FOLLOW_UP_CLARIFICATION_ANSWER_HEADING,
            introLines: [
              "The user is answering the previous scope clarification question about their follow-up request.",
              `Question: ${followUpClarificationAnswer.question}`,
              `Answer: ${followUpClarificationAnswer.answer}`,
              "",
              "Apply the user's original request below with this confirmed scope. Do not ask the same clarification again.",
            ],
            divider: true,
            trailingBody: optimizedMessage,
          });
        }

        optimizedMessage = await appendHydratedTextAttachmentExcerpts(
          optimizedMessage,
          requestAttachments,
          { signal: generationAbortSignal(req) },
        );

        // The host enforces this opaque subject lease before it creates a
        // prewarm session. The digest reuses rate-limit.ts identity (verified
        // user, else trusted IP), never the rotatable guest cookie.
        const prewarmLeaseKey = createPreviewPrewarmLeaseKey(req, {
          userId: creditCheck.user.id,
        });
        await recordFollowUpPromptLog({
          chatId,
          engineChat,
          message,
          optimizedMessage,
          system,
          // The campaign brief's outcome is saved with the rest of the build's foundation.
          meta: campaignFirstBuild ? { ...(meta && typeof meta === "object" ? meta : {}), campaignBrief: campaignFirstBuild.briefOutcome } : meta,
          sessionId,
          creditCheck,
          metaAppProjectId,
          metaPromptAssistModel,
          metaPromptAssistDeep,
          metaBuildIntent,
          metaBuildMethod,
          resolvedModelTier,
          resolvedImageGenerations,
          resolvedThinking,
          requestAttachments,
          promptOrchestration,
        });
        const chargeOnce = createCommitCreditsOnce(creditCheck, {
          rejectIfNegativeFixedCommit: Boolean(metaPlanMode),
          // A charge without a version is found again by its order (H20).
          ...(buildRequest && { fixedChargeKey: buildRequest.id }),
        });
        const commitCreditsOnce = waivedRepair ? waivedRepair.wrapCommit(chargeOnce) : chargeOnce;

        const persistedScaffoldId = engineChat.scaffold_id;
        const ignorePersistedScaffoldForMatch = shouldIgnorePersistedScaffoldForMatch({
          hasPreviousFiles: hasFollowUpBase,
          followUpIntent,
          message: followUpIntentMessage,
          scaffoldMode: metaScaffoldMode,
          scaffoldId: metaScaffoldId,
        });

        const explicitOriginal = readOriginalCustomerPrompt(parsedMeta, "");
        const originalCustomerPrompt = explicitOriginal || followUpIntentMessage;
        const isPlanContinuation = !hasFollowUpBase && !metaPlanMode && Boolean(persistedScaffoldId);
        // Filled only outside `keyword` (tryGenerateCustomerIntent calls back then;
        // on `interpretation` a fresh delta brief's raw v2 customerIntent comes first).
        const interpretationShadow: Pick<OrchestrationInput, "interpretationCandidate" | "interpretationExempt"> = {};
        const skipsCustomerIntent = skipsCustomerInterpretation({
          technical: Boolean(metaPromptSourceTechnical),
          confirmedHeroOrder: Boolean(confirmedHeroOrder),
          acceptedRegistryBlock: Boolean(acceptedRegistryBlock),
          registryReferenceInstructions: Boolean(registryReferenceInstructions),
          explicitOriginal: Boolean(explicitOriginal),
          preservePayload: Boolean(metaPromptSourcePreservePayload),
          planContinuation: isPlanContinuation,
        });
        // A turn that skips the customer interpretation on purpose keeps
        // today's capability path on `interpretation` (finding F1 on #2068).
        if (skipsCustomerIntent) interpretationShadow.interpretationExempt = true;
        // The turn's fresh brief: a delta brief on a follow-up, or the
        // campaign's first-build brief (never both: the campaign phase needs a
        // chat without a build). Its interpretation is read as on the ordinary
        // first build, so the turn makes no interpretation call of its own.
        const freshBriefCandidate = deltaBriefPhase.interpretationCandidate ?? campaignFirstBuild?.interpretationCandidate;
        if (!skipsCustomerIntent && freshBriefCandidate !== undefined) {
          interpretationShadow.interpretationCandidate = { value: freshBriefCandidate, source: "brief" };
        }
        const freshBriefIntent = deltaBriefPhase.skipReason === "structured_prompt"
          ? null
          : (deltaBriefPhase.brief ?? campaignFirstBuild?.brief)?.customerIntent;
        const customerIntent = skipsCustomerIntent
          ? null
          : readCustomerIntentForPrompt(freshBriefIntent, originalCustomerPrompt) ?? await tryGenerateCustomerIntent({
              originalCustomerPrompt,
              modelTier: resolvedModelTier,
              assistModelHint: metaPromptAssistModel,
              signal: generationAbortSignal(req),
              previousFilePaths: previousFiles.map(({ path }) => path),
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
            });

        if (metaPlanMode) {
          generationStarted = true;
          return runPlanModeTurn({
            onCompleted: () => completeBuildRequest(acceptedBuildRequest),
            chatId,
            engineChat,
            message,
            optimizedMessage,
            followUpIntentMessage,
            originalCustomerPrompt,
            customerIntent,
            interpretationExempt: interpretationShadow.interpretationExempt,
            interpretationFailure: interpretationShadow.interpretationCandidate?.failure,
            metaBuildIntent,
            metaScaffoldMode,
            parsedMeta,
            resolvedImageGenerations,
            resolvedModelTier,
            resolvedThinking,
            buildProfileId,
            designReferences,
            persistedScaffoldId,
            importedRepoMode,
            previousFiles,
            hasFollowUpBase,
            ignorePersistedScaffoldForMatch,
            promptOrchestration,
            existingRoutePaths,
            existingShellRoutePaths,
            followUpCapabilityDetection,
            followUpIntent,
            requestAttachments,
            commitCreditsOnce,
            promptStartedAt,
            sessionId,
            usageOwnerId,
            req,
            attachSessionCookie,
          });
        }

        // Auto-repair prompts are still a real "user" turn for every other
        // reader of engine_messages (F3-continuation, contract answers,
        // OpenClaw context, chat history) — only the additive uiParts marker
        // changes, so those readers keep working unmodified (Spår 03 Steg 4,
        // risk table: "additivt metadatafält är säkrare än en ny roll").
        const userUiParts =
          metaPromptSourceKind === "autofix"
            ? [
                { type: PROMPT_SOURCE_UI_PART_TYPE, sourceKind: "autofix" },
                ...(firstRepairOrder ? [agentBuildOrderPart(firstRepairOrder)] : []),
                ...(postBuildRepairRevision && repairExecution
                  ? [postBuildRepairAttemptPart(repairExecution, latestRepairBase.id, postBuildRepairRevision)]
                  : []),
                ...(systemAutofix ? [systemAutofixPart(systemAutofix.receipt)] : []),
              ]
            : parsedMeta.buildOrder ? [agentBuildOrderPart(parsedMeta.buildOrder)] : undefined;
        if ((campaignFirstBuild || quickStartId) && engineChat.project_id) {
          // The customer's turn, the start's `sentAt` and the campaign's
          // `byggstart` in one transaction: they cannot part, and a failure
          // stops the turn before the build. A turn of the start that lost
          // the race after all is refused like at the door.
          const turn = await addFirstBuildTurn({
            projectId: engineChat.project_id,
            chatId,
            userId: usageOwnerId,
            sessionId,
            userAgent: req.headers.get("user-agent") ?? undefined,
            quickStartId,
            firstBuild: Boolean(campaignFirstBuild),
            addTurn: (tx) => chatRepo.addMessage(engineChat.id, "user", message, undefined, userUiParts, tx),
          });
          if (turn === "taken") return attachSessionCookie(quickStartTurnRefused("taken"));
        } else {
          await chatRepo.addMessage(engineChat.id, "user", message, undefined, userUiParts);
        }

        // PHASE B — atomic F3-marker consume at the persistence boundary
        // (see `consumeF3MarkerPhaseB` for the full contract). True when this
        // generation is a CONFIRMED approval continuation.
        const f3ApprovalBuildRound = await consumeF3MarkerPhaseB({
          f3ContinuationDecision,
          engineChat,
          chatId,
          parsedMeta,
        });

        // P2 F3-loop (åtgärd 1): the approval round must BUILD, not
        // re-propose (see `prepareF3ApprovalBuildRound`).
        const f3ApprovalRound = await prepareF3ApprovalBuildRound({
          onCompleted: () => completeBuildRequest(acceptedBuildRequest),
          f3ApprovalBuildRound,
          f3ContinuationDecision,
          engineChat,
          chatId,
          previousFiles,
          optimizedMessage,
          promptStartedAt,
          req,
          attachSessionCookie,
        });
        if (f3ApprovalRound instanceof Response) {
          return f3ApprovalRound;
        }
        optimizedMessage = f3ApprovalRound.optimizedMessage;
        const { f3ApprovedDossierCapabilities, f3EffectiveApprovedProviders } = f3ApprovalRound;

        return await runCodegenTurn({
          onGenerationStarted: () => { generationStarted = true; },
          ...(waivedRepair && { onOurFault: waivedRepair.noteOurFault }),
          // F07 step 5: only an order the build block would refuse counts toward its cap.
          // A verified system autofix counts toward no cap; its ending without a version
          // goes to the journal (SM-201, SM-215, the coordinator's decision 2026-12-14).
          // A free repair writes no row.
          onUnbilledWithoutVersion: createUnbilledOrderRecorder(creditCheck, {
            counts: !buildBlockExempt && systemAutofix === null,
            journalOnly: systemAutofix !== null,
            chatId,
            projectId: engineChat.project_id ?? null,
            buildRequestId: acceptedBuildRequest?.id,
          }),
          onConfirmedNoArtifact: () => failBuildRequest(acceptedBuildRequest),
          onCompleted: (versionId) => completeBuildRequest(acceptedBuildRequest, versionId),
          acceptedRegistryBlock,
          registryReferenceOrder: Boolean(registryReferenceInstructions),
          confirmedHeroOrder,
          req,
          chatId,
          promptStartedAt,
          attachSessionCookie,
          engineChat,
          message,
          system,
          optimizedMessage: acceptedRegistryBlock
            ? [optimizedMessage, registryBlockInstructions(acceptedRegistryBlock, registryOrder?.registryImageRedactions)].join("\n\n")
            : registryReferenceInstructions
              ? [optimizedMessage, registryReferenceInstructions].join("\n\n")
              : [appendAgentBuildReferences(optimizedMessage, parsedMeta.buildOrder ?? null), agentComponentSeeds]
                .filter(Boolean).join("\n\n"),
          followUpIntentMessage,
          originalCustomerPrompt,
          customerIntent,
          // Named fields, not a spread, so the compiler checks that the codegen
          // turn carries both (finding 1 on #2068, 51a151697).
          interpretationCandidate: interpretationShadow.interpretationCandidate,
          interpretationExempt: interpretationShadow.interpretationExempt,
          metaBuildIntent,
          metaBuildMethod,
          metaPromptSourceKind,
          metaEngineBaseVersionId,
          parsedMeta,
          metaBrief,
          ...(campaignFirstBuild && { confirmedBusinessFacts: campaignFirstBuild.confirmedFacts }),
          deltaBriefSkipReason: deltaBriefPhase.skipReason,
          hasPersistedBrief,
          resolvedModelId,
          resolvedModelTier,
          resolvedThinking,
          resolvedImageGenerations,
          materializeImages: materializeImages && versionsQuerySucceeded && !importedRepoMode,
          buildProfileId,
          requestAttachments,
          designReferences,
          promptOrchestration,
          previousFiles,
          previousVersionId: hasFollowUpBase ? previousBase.versionId : null,
          previousFilesRevision: hasFollowUpBase ? previousBase.filesRevision : null,
          versionExcerptBudget,
          previousSelectedDossierEnvKeys: hasFollowUpBase
            ? previousBase.selectedDossierEnvKeys
            : undefined,
          hasFollowUpBase,
          existingRoutePaths,
          existingShellRoutePaths,
          followUpCapabilityDetection,
          followUpIntent,
          persistedScaffoldId,
          importedRepoMode,
          ignorePersistedScaffoldForMatch,
          f3ContinuationDecision,
          f3ApprovalBuildRound,
          f3ApprovedDossierCapabilities,
          f3EffectiveApprovedProviders,
          fileDerivedTier3BuildSpec,
          f3ResolvedBaseVersionId,
          commitCreditsOnce,
          prewarmLeaseKey,
          versionsQuerySucceeded,
          existingVersionsForChat,
        });
      } catch (err) {
        // Granskningsfynd F2 på #2201: an error of ours that ends an admitted
        // turn before the stream took over gives a free repair back, like the
        // stream's own signal. After the build started only our wiring runs
        // here (image prefetch, pipeline, stream), so anything but the
        // customer's stop is ours; before it, the stream's rule decides
        // (`isOurFault`: provider, database, network), since a plain error
        // there can be the model's empty answer to a question.
        if (waivedRepair && admitted && generationAbortSignal(req)?.aborted !== true &&
            (generationStarted || isOurFault(err, classifyProviderError(err)))) {
          waivedRepair.noteOurFault();
        }
        return buildStreamErrorResponse({
          err,
          req,
          requestId,
          promptStartedAt,
          kind: "followup",
          logLabel: "Send message error",
          devLogType: "comm.error.send",
          devLogExtras: { chatId: null },
          attachSessionCookie,
        });
      }
    });
      if (!response.ok && !generationStarted) await failBuildRequest(acceptedBuildRequest).catch(() => {});
      await finishWaivedRepair();
      if (acceptedBuildRequest) {
        const work = generationComplete();
        // Settle after the build's own cleanup, even when the client has left.
        if (work) keepGenerationCleanupAlive(work.then(() => settleBuildRequest(acceptedBuildRequest)));
        // A successful HTTP response alone is not proof of a persisted result.
        else await settleBuildRequest(acceptedBuildRequest).catch(() => {});
      }
      // Outermost: a closed tab stops the writes, never the build or the lock bindings below.
      return detachGenerationFromClient(bindUserGenerationLockToResponse(
        bindChatGenerationLockToResponse(response, acquiredGenerationLock),
        acquiredUserGenerationLock,
        generationAbortSignal(req),
        generationComplete(),
      ));
    } catch (err) {
      await finishWaivedRepair();
      if (acquiredGenerationLock) {
        await releaseChatGenerationLock(acquiredGenerationLock).catch(() => {});
      }
      if (acquiredUserGenerationLock) {
        const lock = acquiredUserGenerationLock;
        const completion = generationComplete();
        if (completion) {
          keepGenerationCleanupAlive(completion.then(() => releaseChatGenerationLock(lock)));
        } else {
          await releaseChatGenerationLock(lock);
        }
      }
      throw err;
    }
  }, { clientSignal: req.signal, outlivesClient: Boolean(req.headers.get("x-build-request-id")) });

  return options.skipRateLimit ? runHandler() : withRateLimit(req, "message:send", runHandler);
}

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return handleMessageStreamRequest(req, ctx);
}
