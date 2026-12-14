import { keepGenerationCleanupAlive, trackGenerationWork } from "@/lib/gen/stream/generation-work";
import { BUILDER_STREAM_PING_INTERVAL_MS, CHANGE_NOT_APPLIED_REASON } from "@/lib/gen/stream/builder-stream-contract";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { formatSSEEvent } from "@/lib/streaming";
import { parseSSEBuffer, SuspenseLineProcessor } from "@/lib/gen/stream/sse-parser";
import {
  EmptyGenerationError,
  PartialFileOutputError,
  type FinalizeResult,
} from "@/lib/gen/stream/finalize-version";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import type { OpeningAiImageSession } from "@/lib/gen/post-process/ai-opening-image";
import type { OrchestrationContract } from "@/lib/gen/orchestration-contract";
import { finalizeOrHandleEmptyGeneration } from "@/lib/gen/stream/shared-own-engine-helpers";
import type {
  ChangeNotAppliedError,
  CustomerFormReplacementScopeError,
  RegistryBlockUnverifiedError,
} from "@/lib/gen/stream/finalize-version/errors";
import { applyPostMergeF3DetailCardEvidence } from "@/lib/gen/stream/f3-detail-card";
import {
  buildF3AwaitingInputUiPart,
  F3_CONTINUATION_EMPTY_QUESTION,
  F3_CONTINUATION_EXHAUSTED_MESSAGE,
  F3_CONTINUATION_FIRST_QUESTION,
  F3_CONTINUATION_LOOP_QUESTION,
  F3_CONTINUATION_PARENT_HAS_CODE_QUESTION,
  F3_EMPTY_NO_CODE_REASON,
  F3_TOOL_ONLY_EXHAUSTED_REASON,
} from "@/lib/gen/stream/f3-continuation";
import { resolveDossiersPresentInVersion } from "@/lib/gen/dossiers/version-presence";
import { dossierRequiresF3 } from "@/lib/gen/dossiers/types";
import { devLogAppend, devLogFinalizeSite } from "@/lib/logging/dev-log";
import { errorLog, warnLog } from "@/lib/utils/debug";
import { emitOwnEngineToolCallSse } from "./generation-stream-tools";
import { runOwnEngineStreamPostFinalize } from "./generation-stream-post-finalize";
import {
  classifyProviderError,
  isOurFault,
  isRequestTooLarge,
  OUTPUT_TRUNCATED_CODE,
  STREAM_INCOMPLETE_CODE,
} from "./provider-error-messages";
import { OUR_FAULT_LOG_PREFIX } from "@/lib/db/chat-repository/generation-logs";
import type { GenerationChargeTarget } from "@/lib/api/engine/chats/credits-handler";
import type { UnbilledOrderKind } from "@/lib/db/services/unbilled-order-block";
import type { BuildIntent } from "@/lib/builder/build-intent";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import type { CodeFile } from "@/lib/gen/parser";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { isCanonicalModelId, type CanonicalModelId } from "@/lib/models/catalog";
import * as chatRepo from "@/lib/db/chat-repository-pg";

type UrlMap = Record<string, string>;

/**
 * `done`-event reason for a round whose only tool-call activity was a
 * MALFORMED suggestIntegration/requestEnvVar call (C1, prod chat e298da50).
 * Distinct from `tool_only_empty_generation` (well-formed signal) and
 * `f3_empty_no_code_generation` (truly silent F3 round, `f3-continuation.ts`)
 * — this is "the model tried to signal something but the call was garbage".
 */
const MALFORMED_INTEGRATION_TOOL_CALL_REASON = "malformed_integration_tool_call_empty_generation";

/**
 * `done`-event reason when finalize could not verify the customer's accepted
 * registry block in the model's answer (`RegistryBlockUnverifiedError`, `SM-214`).
 */
const REGISTRY_BLOCK_UNVERIFIED_REASON = "registry_block_unverified";

/**
 * User-facing copy for {@link MALFORMED_INTEGRATION_TOOL_CALL_REASON} (C1/C3).
 * Points the user at a concrete next step instead of the generic "no code,
 * try the same prompt again" dead end — same copy whether the malformed call
 * happened in F2 (free-text "Bygg integrationer" outside the button flow) or
 * F3 (isSilentF3NoCode already handles zero-tool-call F3 rounds separately;
 * this only fires when F2's own tool-only branch doesn't apply).
 */
const MALFORMED_INTEGRATION_TOOL_CALL_MESSAGE =
  "Integrationsförslaget kunde inte tolkas — försök igen eller starta integrationsbygget via knappen.";

/**
 * Pulls a non-negative reasoning-token count out of whatever shape the
 * upstream pipeline forwarded in its `done` event. Both the OpenAI
 * Responses API (`usage.reasoning_tokens`) and the AI-SDK wrappers
 * (`tokenUsage.reasoningTokens`) eventually reach us as a flat object on
 * the `done` SSE payload, but the exact key has historically drifted
 * between providers/wrappers. We normalise it here so downstream summaries
 * see "visible output tokens" (`outputTokens` / `completionTokens`) and
 * "reasoning tokens" as two distinct numbers — without that, a thinking
 * model that emits 38 files from a 600-token visible response looks
 * suspiciously cheap in the logs.
 */
function extractReasoningTokens(streamResponse: unknown): number | undefined {
  if (!streamResponse || typeof streamResponse !== "object") return undefined;
  const root = streamResponse as Record<string, unknown>;

  const candidates: unknown[] = [root.reasoningTokens, root.reasoning_tokens];

  const usage =
    typeof root.usage === "object" && root.usage !== null
      ? (root.usage as Record<string, unknown>)
      : null;
  if (usage) {
    candidates.push(usage.reasoningTokens, usage.reasoning_tokens);
  }

  const tokenUsage =
    typeof root.tokenUsage === "object" && root.tokenUsage !== null
      ? (root.tokenUsage as Record<string, unknown>)
      : null;
  if (tokenUsage) {
    candidates.push(tokenUsage.reasoningTokens, tokenUsage.reasoning_tokens);
  }

  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return undefined;
}

export interface GenerationStreamMeta extends Record<string, unknown> {
  modelId: string;
  modelTier: string;
  buildProfileId: string;
  buildProfileLabel: string;
  enginePath: string;
  thinking: boolean;
  removedCapabilities?: string[];
  readdedCapabilities?: string[];
  /** Explicit instruction-only dossiers selected in this turn. */
  instructionDossierIds?: string[];
  /**
   * Integration capabilities the F2 mute deferred this round. Persisted onto
   * the orchestration snapshot so the Byggblock panel and the chat's final
   * steps can show them with the shared `planned` wording
   * (`describeDossierStatus`) instead of the mute being invisible to the user.
   */
  mutedCapabilities?: string[];
  /** Provider-specific dossier ids deferred by the F2 mute. */
  mutedDossierIds?: string[];
  /**
   * First build only: planned pages left for later (`RoutePlan.suggestedPages`).
   * Persisted on the orchestration snapshot, where Alina's context reads them.
   */
  suggestedPages?: import("@/lib/gen/route-plan/route-plan-types").SuggestedPage[];
  /** Swedish user-facing names for `mutedCapabilities` (dossier labels). */
  mutedCapabilityLabels?: string[];
  /**
   * Dossier capabilities with real file evidence. The early `meta` SSE
   * carries the BASE version's evidence (true about the parent); finalize
   * re-emits meta with the post-merge evidence (SM-009) and overwrites the
   * orchestration snapshot.
   */
  fileEvidenceCapabilities?: string[];
  /**
   * Exact dossier ids with file evidence in the final persisted version.
   * Finalize owns this signal because selection happens before the post-merge
   * file set exists.
   */
  fileEvidenceDossierIds?: string[];
  removedDossierIds?: string[];
  f3ApprovedCapabilities?: string[];
  f3ApprovedProviders?: string[];
}

export interface GenerationStreamParams {
  requestDeadlineEpochMs: number;
  chatId: string;
  pipelineStream: ReadableStream<Uint8Array>;
  abortSignal?: AbortSignal;
  meta: GenerationStreamMeta;
  engineModel: string;
  optimizedMessage: string;
  rawPrompt?: string;
  engineIntent: BuildIntent;
  /** Modern callers carry the decided package; absent only on legacy calls. */
  generationInput?: GenerationFinalizeInput;
  buildSpec: BuildSpec;
  routePlan: RoutePlan | null;
  orchestrationContract?: OrchestrationContract | null;
  resolvedScaffold: ScaffoldManifest | null;
  urlMap: UrlMap;
  commitCredits: (target?: GenerationChargeTarget) => Promise<void>;
  /**
   * Told when the turn failed because of our provider or infrastructure
   * (`recordOurFault`). A free repair booking on a waived version goes back
   * only then (`waived-version-repair.ts`).
   */
  onOurFault?: () => void;
  /**
   * F07 step 5: told once the order ended for good without a version at
   * cost 0 (`chargeRunWithoutVersion`, `handleChangeNotApplied`), never after
   * our own infrastructure fault, a provider fault, the customer's stop, a
   * question to the customer or a round the system left open for the
   * customer (not final). `kind` names where it goes (`unbilled-order-block.ts`):
   * `counted` toward the five; `repeated` toward the cap of ten for an ending
   * the customer can repeat (a follow-up the guards reverted, a request the
   * provider refused as too long or too large, `SM-214`); `journal` for an
   * ending after any other error beside the model's answer, which no cap
   * reads. Awaited after `done`; a failure is logged and never fails the
   * stream's ending.
   */
  onUnbilledWithoutVersion?: (reason: string, kind: UnbilledOrderKind) => Promise<void>;
  /** Durable receipt update, owned by execution rather than by delivery of SSE frames. */
  onConfirmedNoArtifact?: () => Promise<void>;
  onCompleted?: (versionId?: string) => Promise<void>;
  previousFiles?: CodeFile[];
  previousVersionId?: string | null;
  previousFilesRevision?: string | null;
  previousSelectedDossierEnvKeys?: string[];
  /** SHA-256 of deterministic generation inputs (prompt lineage). */
  lineageHash?: string | null;
  /** When set, repair replaces this version in-place instead of creating a new one. */
  targetVersionId?: string | null;
  /** F3 only: parent F2 version id, forwarded into `engine_versions.parent_version_id`. */
  lifecycleParentVersionId?: string | null;
  /**
   * F3 loop-breaker (P2 F3-loop): number of no-code rounds (tool-only OR
   * completely silent) this F3 kick has ALREADY produced (read from the
   * consumed continuation marker by the follow-up route). `0`/absent for
   * the initial F3 kick. If THIS stream also ends without code, the
   * persisted marker carries `prior + 1` — and at `prior >= 2` no new
   * marker is persisted at all (calm terminal close).
   */
  f3PriorToolOnlyRounds?: number | null;
  /**
   * Providers carried by the consumed F3 marker (Bugbot HIGH follow-up):
   * a SILENT no-code approval round signals nothing itself, so the new
   * marker forwards these — a retry-approval keeps its provider→dossier
   * mapping instead of losing the verbatim templates.
   */
  f3PriorSuggestedProviders?: string[] | null;
  /**
   * Env keys carried by the consumed F3 marker. Forwarded into a new
   * marker on a silent/tool-only retry so an env-only proposal keeps
   * its keys across reload/approve.
   */
  f3PriorRequestedEnvKeys?: string[] | null;
  /**
   * Mutable container holding the concatenated reasoning emitted by the
   * pipeline. The pipeline writes into `current` once the stream completes
   * (success/abort/error); the finalize step reads it just before persisting
   * the assistant message so the chain-of-thought survives a page refresh.
   */
  accumulatedThinkingRef?: { current: string | null };
  /**
   * BILD 2 B: the opening image started with the code generation. Finalize
   * takes it; at the end of the run an image nobody took is logged unused.
   */
  openingAiImageSession?: OpeningAiImageSession;
}

export function createOwnEngineGenerationStream(
  params: GenerationStreamParams,
): ReadableStream<Uint8Array> {
  const {
    chatId,
    pipelineStream,
    abortSignal,
    meta,
    engineModel,
    optimizedMessage,
    rawPrompt,
    engineIntent,
    generationInput,
    buildSpec,
    routePlan,
    orchestrationContract,
    resolvedScaffold,
    urlMap,
    commitCredits,
    previousFiles,
    previousVersionId,
    previousFilesRevision,
    previousSelectedDossierEnvKeys,
    lineageHash,
    targetVersionId,
    lifecycleParentVersionId,
    f3PriorToolOnlyRounds,
    f3PriorSuggestedProviders,
    f3PriorRequestedEnvKeys,
    accumulatedThinkingRef,
    requestDeadlineEpochMs,
    openingAiImageSession,
  } = params;

  const engineStartedAt = Date.now();
  const pipelineReader = pipelineStream.getReader();
  const pipelineDecoder = new TextDecoder();
  let engineControllerClosed = false;
  /** The consumer cancelled this body: a customer stop or a client that left. */
  let cancelledByConsumer = false;
  let enginePingTimer: ReturnType<typeof setInterval> | null = null;
  const stopEnginePing = () => {
    if (!enginePingTimer) return;
    clearInterval(enginePingTimer);
    enginePingTimer = null;
  };

  return new ReadableStream({
    cancel() {
      cancelledByConsumer = true;
      engineControllerClosed = true;
      stopEnginePing();
      pipelineReader.cancel().catch(() => {});
    },
    async start(controller) {
      const run = trackGenerationWork(async () => {
      const enc = new TextEncoder();
      let sseBuffer = "";
      let accumulatedContent = "";
      let didSendDone = false;
      let postFinalizeError: unknown = null;
      let artifactMayExist = false;
      let hadPipelineError = false;
      /**
       * The coordinator's decision on fynd 2 in the review of #2237 (not the
       * owner's words): the account's cap counts only an ending where the
       * model answered and no version came of it. A thrown error, and a
       * pipeline error that is not the model's own outcome (a cut answer or a
       * silent model), set this; the ending after it is not counted, because
       * such an error is more often ours than the customer's. It still costs
       * 0 (F07, `chargeRunWithoutVersion`), and is written to the journal only
       * (the coordinator's decision 2026-12-14).
       */
      let errorBesideModelAnswer = false;
      /**
       * `SM-214`: one of those errors was the provider refusing the request as
       * too long or too large (`isRequestTooLarge`). The customer can repeat
       * that, so the ending counts toward the cap of ten instead of the journal.
       */
      let requestTooLarge = false;
      let terminalMessagePersisted = false;
      // An unknown finalization error can occur after persistence. Never turn
      // that uncertainty (or a saved/recovered version) into permission to rebuild.
      const finalizeGeneration = async (input: Parameters<typeof finalizeOrHandleEmptyGeneration>[0]) => {
        try {
          const result = await finalizeOrHandleEmptyGeneration(input);
          if (result) artifactMayExist = true;
          return result;
        } catch (error) {
          artifactMayExist = true;
          throw error;
        }
      };
      const confirmNoArtifact = async () => {
        if (artifactMayExist) return false;
        await params.onConfirmedNoArtifact?.();
        return true;
      };
      /**
       * For a branch that never wrote the receipt before it marked an
       * interrupted stream (#2192 F1): a failed receipt write must skip
       * neither the charge decision nor `done`. The order then stays
       * unconfirmed, as it did before.
       */
      const confirmNoArtifactKeepingCharge = async () => {
        try {
          return await confirmNoArtifact();
        } catch (error) {
          warnLog("engine", "Could not mark the build order failed; ending the turn as before", {
            chatId,
            error: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      };
      const confirmCompletion = async (versionId?: string) => {
        try { await params.onCompleted?.(versionId); }
        catch { warnLog("engine", "Could not confirm build receipt completion", { chatId }); }
      };
      let fallbackVerificationSummary =
        "Återställd ofullständig version efter streamavbrott. Automatisk verifiering hoppades över.";
      const toolSignaledProviders = new Set<string>();
      // Codex P2 (PR #383): full-set inkl. env-lösa välformade förslag —
      // används av F3-markern (provider→dossier), inte av detektorn.
      const allSignaledProviders = new Set<string>();
      // Same source as tool-SSE `envVars` (generation-stream-tools.ts).
      const requestedEnvKeys = new Set<string>();
      const toolCallNames = new Set<string>();
      let sawBlockingToolCall = false;
      // C1 (empty-output tool feedback, prod chat e298da50 "Bygg
      // integrationer nu" as free text): counts suggestIntegration/
      // requestEnvVar calls dropped for being MALFORMED — these never reach
      // `toolCallNames`, so a round that only produced garbage tool-call
      // JSON still looked completely silent to `handleEmptyGeneration`.
      let malformedIntegrationToolCallCount = 0;
      /**
       * The model stream stopped before the provider's final event and wrote
       * no code in its last step (`STREAM_INCOMPLETE_CODE`). Held until
       * finalize shows there is no code at all: a run that still saved a
       * version, or that ends with a question to the customer, shows no error.
       * The code is a provider fault (ägarbeslut 2026-12-12), so a run without
       * a version charges nothing, and a version saved from the earlier steps
       * is waived (`waiverForVersionAfterIncompleteStream`).
       */
      let streamIncompleteError: { message: string; code: string } | null = null;
      const suspense = new SuspenseLineProcessor(undefined, { urlMap });
      const toolOnlyIntegrationTools = new Set(["suggestIntegration", "requestEnvVar"]);

      const safeEnqueue = (data: Uint8Array) => {
        if (engineControllerClosed) return;
        try {
          controller.enqueue(data);
        } catch {
          engineControllerClosed = true;
          stopEnginePing();
        }
      };

      const safeClose = () => {
        if (engineControllerClosed) return;
        engineControllerClosed = true;
        stopEnginePing();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      const safeError = (error: unknown) => {
        if (engineControllerClosed) return;
        engineControllerClosed = true;
        stopEnginePing();
        try {
          controller.error(error);
        } catch {
          /* already closed or errored */
        }
      };

      const emitProgress = (event: string, data: Record<string, unknown>) => {
        safeEnqueue(enc.encode(formatSSEEvent("progress", { step: event, ...data })));
      };

      /** Sends the held interruption error once; true when there was one. */
      const emitStreamIncompleteError = (): boolean => {
        if (!streamIncompleteError) return false;
        safeEnqueue(enc.encode(formatSSEEvent("error", streamIncompleteError)));
        streamIncompleteError = null;
        return true;
      };

      /**
       * Set when the run failed because OUR account or the provider failed —
       * a revoked key, a spent quota, a capacity response — as opposed to the
       * model answering nothing. The no-version charge paths below read it,
       * and so does the fallback flush: a recovered version saved after our
       * fault is not charged (`interruptedByOurFault`, ägarbeslut 2026-12-12).
       *
       * Prod 2026-07-28: a revoked `OPENAI_API_KEY` failed every generation
       * for ~10 hours. Each attempt charged the user for zero output and left
       * no row in `engine_generation_logs`, so the outage was invisible
       * outside Vercel's logs.
       */
      let providerFault: { message: string; code: string | null } | null = null;
      /**
       * Our infrastructure failed in this stream: a database connection or
       * network error thrown in the stream or in finalize, the fallback flush
       * included (`isOurFault`). Like `providerFault`, the turn is not the
       * customer's failure. A pipeline `error` event sets it only when the
       * pipeline marked it `infrastructureFault`. Any other pipeline error,
       * and a plain `Error` from finalize refusing the model's answer, never
       * sets it: those stay the customer's turn for the campaign guard, like a
       * silent model. Without a version none of them is charged (F07,
       * `chargeRunWithoutVersion`).
       */
      let internalFault: { message: string; code: string | null } | null = null;
      const noteStreamFault = (
        classified: ReturnType<typeof classifyProviderError>,
        options: {
          forcedProviderFault?: boolean;
          thrown?: { error: unknown };
          /** The pipeline's verdict on an `error` event: our network or database. */
          infrastructureFault?: boolean;
        } = {},
      ) => {
        if (classified.providerFault || options.forcedProviderFault) {
          providerFault = { message: classified.userMessage, code: classified.code };
        } else if (
          (options.infrastructureFault || (options.thrown && isOurFault(options.thrown.error, classified))) &&
          !postFinalizeError
        ) {
          // A post-finalize failure is the campaign's own refusal of an
          // ineligible version (`credits-handler.ts`) or a billing write; we
          // cannot tell them apart here, so it keeps counting as before.
          internalFault = { message: classified.userMessage, code: classified.code };
        }
      };
      /**
       * Jakobs beslut 2026-12-10: a turn that failed because of us must not
       * count against the campaign's three failed attempts or its day cap.
       * The failed generation row carries `OUR_FAULT_LOG_PREFIX`; one per turn.
       */
      let ourFaultRecorded = false;
      const recordOurFault = async (fault: { message: string; code: string | null }) => {
        if (ourFaultRecorded) return;
        ourFaultRecorded = true;
        try {
          params.onOurFault?.();
        } catch (error) {
          warnLog("engine", "Could not report our fault to the caller", {
            chatId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        await chatRepo
          .logGeneration(
            chatId,
            engineModel,
            {},
            Date.now() - engineStartedAt,
            false,
            `${OUR_FAULT_LOG_PREFIX}${fault.code ? `${fault.message} (${fault.code})` : fault.message}`,
          )
          .catch((err: unknown) => {
            warnLog("engine", "Could not persist our-fault generation log", {
              chatId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      };
      /** The customer stopped the run: Avbryt, or a client that left (`cancel`). */
      const stoppedByCustomer = () => abortSignal?.aborted === true || cancelledByConsumer;
      /**
       * Ägarbeslut 2026-12-12: a version recovered after a stream that WE
       * interrupted is not charged. A customer Avbryt, or a client that left,
       * aborts `abortSignal` (`generation-work.ts`) or cancels this body, and
       * the AI SDK then reports that as an `abort` part with no fault. Such a
       * turn, a truncated answer and an unclassified error keep the charge.
       * Read when the charge is written, so a stop at any point before it
       * keeps the charge too.
       */
      const interruptedByOurFault = () => Boolean(providerFault ?? internalFault) && !stoppedByCustomer();
      /**
       * Ägarbeslut 2026-12-12: the provider's stream stopped before its final
       * event, yet finalize saved the code the earlier steps wrote. The
       * provider cut that version short just as it cuts a recovered one, so
       * it gets the same waiver, unless the customer stopped the run. Any
       * other `done` charges as before, also after a provider fault early in
       * a run that then finished (ägarbeslut 2026-07-30).
       */
      const waiverForVersionAfterIncompleteStream = () =>
        streamIncompleteError !== null && interruptedByOurFault()
          ? { interruptedByOurFault: true }
          : undefined;

      /**
       * `endedAsDesigned` marks the terminal states the run CHOSE rather than
       * fell into: the model made a blocking tool call and we are asking the
       * user something. That matters because the flag above outlives the event
       * that set it — the `error` case only breaks its `switch`, so the stream
       * keeps reading, and a transient 429 early in the run is still recorded
       * when the run later ends exactly the way it was supposed to.
       *
       * A generation row must describe the OUTCOME, not the worst moment along
       * the way (ägarbeslut 2026-07-30). Filing `success=false` with the
       * provider's message for a run that ended as designed is a false-red, and
       * `generation_telemetry` is the same table other decisions are measured
       * from — innehållsrevisionens steg 3 counts mismatch frequency out of it.
       *
       * The same rule governs credits (ägarbeslut 2026-07-30, credit-halvan):
       * a run that ended as designed charges like any other run that ended that
       * way. Skipping the charge would price two identical user-visible outcomes
       * differently based on a blip the user never saw. The guard below withholds
       * credits only for the runs it was built for — the ones that produced
       * nothing BECAUSE the provider or our account failed.
       */
      const commitCreditsUnlessProviderFault = async (options?: { endedAsDesigned?: boolean }) => {
        if (!providerFault) {
          await commitCredits();
          return;
        }
        if (options?.endedAsDesigned) {
          warnLog("engine", "Provider fault survived — run ended as designed, charging normally", {
            chatId,
            code: providerFault.code,
            message: providerFault.message,
          });
          await commitCredits();
          return;
        }
        warnLog("engine", "Credits not charged — provider fault produced no version", {
          chatId,
          code: providerFault.code,
          message: providerFault.message,
        });
        // Make the failure visible where generations are counted. Without this
        // row the run exists only as an `engine_chats` entry, which reads as
        // "user never generated" rather than "generation was impossible".
        // The prefix keeps the turn out of the campaign's failed attempts.
        await recordOurFault(providerFault);
      };

      /**
       * Ägarbeslut F07 («Återbetalning när strömmen slutar utan version»,
       * dokument 05, antaget 2026-12-12): an accepted build or repair order
       * that ends for good without a version costs 0 and takes no free
       * version. Charged as before: a question the model asked the customer
       * (the run ended as designed, ägarbeslut 2026-07-30) and a run the
       * customer stopped (Avbryt or a client that left, N2 on #2230). Every
       * other ending charges nothing: empty or cut output, text without code,
       * a form scope we could not bound, a partial file, the F3 loop-breaker,
       * an unclassified error, a provider fault and our own infrastructure.
       * Their usage stays our cost in `llm_usage`. Plan mode and the
       * answer-only path never come here.
       *
       * The coordinator's decisions on the review of #2236 (not the owner's
       * words): a question the system asks after the model failed (a silent F3
       * round, a repeated proposal, a malformed integration call) is no
       * question to the customer (`customerQuestion`, fynd 1); and a fault of
       * the provider or of our infrastructure goes before the customer's stop:
       * Avbryt during our fault costs 0 (fynd 3 and 4). Our fault writes its
       * our-fault row here, so a partial file after our fault gets it too
       * (fynd 2).
       *
       * F07 step 5 (the coordinator's limit): an order that ended for good
       * with cost 0 is told to the caller (`onUnbilledWithoutVersion`), which
       * counts it toward the account's cap. Never told: our fault, a provider
       * fault, the customer's stop, a question, and a round the system left
       * open for the customer (`awaitingInput` without a customer question):
       * such a round is not final, so the cap counts orders, not rounds. An
       * ending after an error beside the model's answer
       * (`errorBesideModelAnswer`) stays out of the five (the coordinator's
       * decision on fynd 2, #2237): told as `repeated` (the cap of ten) when
       * the provider refused the request as too long or too large, else as
       * `journal`, which no cap reads (the coordinator's decision 2026-12-14,
       * `SM-214`). A failed report is logged and the stream ends as before;
       * the cap then misses that order (fail-open).
       */
      const reportUnbilledWithoutVersion = async (reason: string, kind: UnbilledOrderKind) => {
        if (!params.onUnbilledWithoutVersion) return;
        try {
          await params.onUnbilledWithoutVersion(reason, kind);
        } catch (error) {
          errorLog("engine", "Could not count the unbilled order toward the account's cap (F07 step 5)", {
            chatId,
            reason,
            kind,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };
      const chargeRunWithoutVersion = async (options: {
        customerQuestion: boolean;
        awaitingInput: boolean;
        reason: string;
      }) => {
        if (options.customerQuestion) {
          await commitCreditsUnlessProviderFault({ endedAsDesigned: true });
          return;
        }
        if (providerFault) {
          await commitCreditsUnlessProviderFault();
          return;
        }
        if (internalFault) {
          // Our own code failed and nothing was saved: not the customer's failure.
          await recordOurFault(internalFault);
          return;
        }
        if (stoppedByCustomer()) {
          await commitCredits();
          return;
        }
        warnLog("engine", "Credits not charged — the build order ended without a version (F07)", { chatId });
        if (options.awaitingInput) return;
        await reportUnbilledWithoutVersion(options.reason,
          !errorBesideModelAnswer ? "counted" : requestTooLarge ? "repeated" : "journal");
      };

      const finishWithoutVersion = async (
        reason: string,
        options?: {
          userMessage?: string;
          awaitingInput?: boolean;
          /**
           * The model asked the customer (charged as a question). Defaults to
           * `awaitingInput`; false when the system asks after the model failed
           * (the coordinator's decision on fynd 1, #2236).
           */
          customerQuestion?: boolean;
          awaitingInputPrompt?: string;
          confirmedFailure?: boolean;
          /** A failed receipt write falls back to an unconfirmed order (`confirmNoArtifactKeepingCharge`). */
          keepChargeIfReceiptFails?: boolean;
        },
      ) => {
        didSendDone = true;
        const toolCalls = Array.from(toolCallNames);
        const awaitingInput = options?.awaitingInput ?? sawBlockingToolCall;
        // "Output existed but could not be saved" är inte samma sak som
        // "ingen output": när strömmen levererade innehåll men ingen version
        // persisterades (reason `stream_ended_without_version` från
        // finally-vägen) får varken progress-fasen eller devloggen kalla det
        // empty-output — användaren SER ju text i chatten.
        const streamedWithoutVersion = !awaitingInput &&
          (reason === "stream_ended_without_version" || reason === "customer_form_scope_unresolved" ||
            reason === REGISTRY_BLOCK_UNVERIFIED_REASON);
        emitProgress("generation", {
          phase: awaitingInput
            ? "awaiting-input"
            : streamedWithoutVersion
              ? "stream-without-version"
              : "empty-output",
          reason,
        });

        if (options?.userMessage) {
          safeEnqueue(enc.encode(formatSSEEvent("content", options.userMessage)));
        }
        const confirmedFailure = options?.confirmedFailure && !awaitingInput
          ? await (options.keepChargeIfReceiptFails ? confirmNoArtifactKeepingCharge() : confirmNoArtifact())
          : false;

        safeEnqueue(
          enc.encode(
            formatSSEEvent("done", {
              chatId,
              versionId: null,
              messageId: null,
              ...previewUrlField(null),
              awaitingInput,
              ...(options?.awaitingInputPrompt
                ? { awaitingInputPrompt: options.awaitingInputPrompt }
                : {}),
              toolCalls,
              reason,
              ...(confirmedFailure ? { buildRequestOutcome: "failed" } : artifactMayExist ? { buildRequestOutcome: "unknown" } : {}),
            }),
          ),
        );

        devLogAppend("in-progress", {
          type: awaitingInput
            ? "site.awaiting_input"
            : streamedWithoutVersion
              ? "site.stream_without_version"
              : "site.empty_generation",
          chatId,
          reason,
          toolCalls,
          awaitingInputPrompt: options?.awaitingInputPrompt ?? null,
          message: options?.userMessage ?? null,
        });
        devLogFinalizeSite();
        await chargeRunWithoutVersion({
          customerQuestion: options?.customerQuestion ?? awaitingInput,
          awaitingInput,
          reason,
        });
        if (terminalMessagePersisted && !confirmedFailure && !artifactMayExist &&
            (awaitingInput || reason === F3_TOOL_ONLY_EXHAUSTED_REASON)) await confirmCompletion();
      };

      const handleCustomerFormScopeError = async (error: CustomerFormReplacementScopeError) => {
        safeEnqueue(enc.encode(formatSSEEvent("error", { message: error.message })));
        await finishWithoutVersion("customer_form_scope_unresolved", { awaitingInput: false, confirmedFailure: true });
      };

      // `SM-214`: like the form scope above, finalize refused the model's
      // delivery after a full call, before anything was saved. The model's
      // outcome, not an error beside it, so it counts toward the five.
      const handleRegistryBlockUnverified = async (error: RegistryBlockUnverifiedError) => {
        safeEnqueue(enc.encode(formatSSEEvent("error", { message: error.message })));
        await finishWithoutVersion(REGISTRY_BLOCK_UNVERIFIED_REASON, { awaitingInput: false, confirmedFailure: true });
      };

      // Ägarbeslut 2026-12-10: the guards reverted the whole follow-up, so
      // finalize saved only the receipt. No version, so no `commitCredits`
      // (neither credits nor the campaign's free turn) and no postchecks,
      // preview, product-postcheck or live review. The base stays current.
      const handleChangeNotApplied = async (error: ChangeNotAppliedError) => {
        didSendDone = true;
        if (error.turnSummary) {
          safeEnqueue(enc.encode(formatSSEEvent("turn-summary", { text: error.turnSummary })));
        }
        safeEnqueue(
          enc.encode(
            formatSSEEvent("done", {
              chatId,
              versionId: null,
              messageId: error.messageId,
              ...previewUrlField(null),
              awaitingInput: false,
              toolCalls: Array.from(toolCallNames),
              reason: CHANGE_NOT_APPLIED_REASON,
              changeNotApplied: { reason: error.reason },
              ...(error.baseVersionId ? { baseVersionId: error.baseVersionId } : {}),
            }),
          ),
        );
        devLogAppend("in-progress", {
          type: "site.change_not_applied",
          chatId,
          baseVersionId: error.baseVersionId,
          reason: CHANGE_NOT_APPLIED_REASON,
          message: error.reason,
        });
        devLogFinalizeSite();
        // The receipt is saved and nothing else will be: the order is done.
        await confirmCompletion();
        // `SM-214`: the reverted follow-up is our system's refusal, not the
        // customer's failure (the coordinator's decision on fynd 3, #2237),
        // so it stays out of the five; the customer can repeat it, so it
        // counts toward the cap of ten (the coordinator's decision 2026-12-14);
        // never after a fault of ours or the provider's, or the customer's stop.
        if (!providerFault && !internalFault && !stoppedByCustomer()) {
          await reportUnbilledWithoutVersion(CHANGE_NOT_APPLIED_REASON, "repeated");
        }
      };

      const handleEmptyGeneration = async (reason: string, error: EmptyGenerationError) => {
        const toolCalls = Array.from(toolCallNames);
        warnLog("engine", "No code emitted before finalize", {
          chatId: error.chatId,
          scaffold: error.scaffoldId,
          reason,
          toolCalls,
        });

        const hasOnlyIntegrationToolCalls =
          toolCalls.length > 0 && toolCalls.every((name) => toolOnlyIntegrationTools.has(name));
        const isF3Round = buildSpec.stage === "integrations";
        // Bugbot HIGH (PR #383): a completely SILENT F3 round — zero tool
        // calls AND zero code (the prod "Model produced no text events"
        // case, and any approval round where the model answers empty even
        // with the integration tools removed) — must take the SAME
        // loop-breaker path as tool-only rounds. Previously it fell into
        // the generic "Försök igen med samma prompt" dead end: the marker
        // was already atomically consumed and the round counter was never
        // applied, leaving the user stranded in F3.
        const isSilentF3NoCode = isF3Round && toolCalls.length === 0;

        if (hasOnlyIntegrationToolCalls || isSilentF3NoCode) {
          const priorRounds =
            typeof f3PriorToolOnlyRounds === "number" && f3PriorToolOnlyRounds > 0
              ? Math.floor(f3PriorToolOnlyRounds)
              : 0;
          const noCodeRounds = priorRounds + 1;

          // Loop-breaker (P2 F3-loop, åtgärd 3): max ONE repeated no-code
          // round per F3 kick — tool-only and silent-empty share the same
          // counter. The SECOND repeat closes F3 calmly with a terminal
          // message and does NOT persist a new marker — the next user
          // message runs as a plain F2 follow-up instead of an identical
          // "Svar krävs" loop. A NEW explicit "Bygg integrationer" kick
          // starts a fresh counter (no pending marker → prior = 0).
          if (isF3Round && noCodeRounds >= 3) {
            await chatRepo
              .addMessage(chatId, "assistant", F3_CONTINUATION_EXHAUSTED_MESSAGE)
              .then(() => { terminalMessagePersisted = true; })
              .catch(() => null);
            await finishWithoutVersion(F3_TOOL_ONLY_EXHAUSTED_REASON, {
              awaitingInput: false,
              userMessage: F3_CONTINUATION_EXHAUSTED_MESSAGE,
            });
            return;
          }

          // Task 1c (F3 parent-has-code honesty): a first-round F3 no-code
          // result must NOT claim "modellen skrev inga kodfiler" when the
          // parent design version already carries the integration/dossier
          // artifacts — the code exists, it just lived in F2. `previousFiles`
          // is the parent version's file set (loaded upstream for the
          // follow-up). Only overrides the FIRST round's copy; the
          // loop/exhausted copy stays as-is.
          const parentHasIntegrationCode =
            isF3Round &&
            noCodeRounds < 2 &&
            resolveDossiersPresentInVersion(previousFiles ?? []).some((selected) =>
              dossierRequiresF3(selected.entry),
            );
          if (parentHasIntegrationCode) {
            warnLog("engine", "F3 no-code round but parent version has integration code", {
              chatId,
              toolCalls,
              parentVersionId: lifecycleParentVersionId ?? null,
            });
          }

          // Honest copy per variant: tool-only round 1 keeps the classic
          // "Integrationer signalerades…" proposal question; a repeated
          // tool-only round offers closure; a silent round never claims
          // integrations were signaled (nothing was); and when the parent
          // version already holds the integration code we say so instead of
          // falsely claiming no code files.
          const awaitingInputPrompt = parentHasIntegrationCode
            ? F3_CONTINUATION_PARENT_HAS_CODE_QUESTION
            : isSilentF3NoCode
              ? F3_CONTINUATION_EMPTY_QUESTION
              : noCodeRounds >= 2
                ? F3_CONTINUATION_LOOP_QUESTION
                : F3_CONTINUATION_FIRST_QUESTION;
          // P1 F3-entry (BUG-SWARM-BACKLOG): persist the awaiting-input
          // question WITH the F3-continuation marker. Without a version and
          // without this message the F3 stage only lived in the client's
          // volatile stream state, so the user's "Godkänn förslag" reply came
          // back as a plain F2 follow-up and the SDK codegen ran in the wrong
          // lane. The follow-up route reads this marker server-side
          // (`resolvePendingF3Continuation`) to inherit the stage for the
          // direct reply. The marker also carries the signaled providers
          // (approval → dossier-capability injection; silent rounds forward
          // the PRIOR marker's providers so a retry-approval keeps its
          // dossier mapping) and the no-code round counter (loop-breaker).
          // Best-effort: a persist failure degrades to the old behavior
          // instead of breaking the stream.
          if (isF3Round) {
            const markerSuggestedProviders = Array.from(
              new Set([
                ...(f3PriorSuggestedProviders ?? []),
                // Full-set (Codex P2, PR #383): env-lösa välformade förslag
                // ska också bära provider→dossier-mappningen in i markern.
                ...allSignaledProviders,
                ...toolSignaledProviders,
              ]),
            );
            const markerRequestedEnvKeys = Array.from(
              new Set([...(f3PriorRequestedEnvKeys ?? []), ...requestedEnvKeys]),
            );
            await chatRepo
              .addMessage(chatId, "assistant", awaitingInputPrompt, undefined, [
                buildF3AwaitingInputUiPart({
                  question: awaitingInputPrompt,
                  parentVersionId: lifecycleParentVersionId ?? null,
                  suggestedProviders: markerSuggestedProviders,
                  requestedEnvKeys: markerRequestedEnvKeys,
                  toolOnlyRounds: noCodeRounds,
                }),
              ])
              .then(() => { terminalMessagePersisted = true; })
              .catch(() => null);
          }
          await finishWithoutVersion(
            isSilentF3NoCode ? F3_EMPTY_NO_CODE_REASON : "tool_only_empty_generation",
            {
              awaitingInput: true,
              // Only the model's well-formed proposal in its first round asks
              // the customer; a silent round or a repeated proposal is the
              // model failing (the coordinator's decision on fynd 1, #2236).
              customerQuestion: hasOnlyIntegrationToolCalls && noCodeRounds === 1,
              awaitingInputPrompt,
              userMessage: awaitingInputPrompt,
            },
          );
          return;
        }

        // C1/C3 (empty-output tool feedback, prod chat e298da50): the F3
        // branch above already owns "zero surviving tool calls" via
        // `isSilentF3NoCode`, so this only fires for F2 (or a `stage`
        // that never entered F3 at all) — exactly the reported bug, where
        // free chat text like "Bygg integrationer nu" runs the default F2
        // lane and a malformed suggestIntegration call gets dropped silently.
        // Replaces the generic "Försök igen med samma prompt" dead end with
        // a message that tells the user what actually happened and points
        // them at the F3 button.
        if (toolCalls.length === 0 && malformedIntegrationToolCallCount > 0) {
          await finishWithoutVersion(MALFORMED_INTEGRATION_TOOL_CALL_REASON, {
            awaitingInput: true,
            // A broken call is the model failing, not a question (fynd 1, #2236).
            customerQuestion: false,
            awaitingInputPrompt: MALFORMED_INTEGRATION_TOOL_CALL_MESSAGE,
            userMessage: MALFORMED_INTEGRATION_TOOL_CALL_MESSAGE,
          });
          return;
        }

        if (toolCalls.length > 0) {
          // An interrupted stream after tool calls used to end here without
          // any error and with an open build order. A question to the
          // customer stays exactly as before, and so does `done` when the
          // receipt write fails. The interruption itself is a provider fault
          // (ägarbeslut 2026-12-12): no charge, and the turn is ours.
          const interrupted = !sawBlockingToolCall && emitStreamIncompleteError();
          await finishWithoutVersion(reason, {
            awaitingInput: sawBlockingToolCall,
            ...(interrupted ? { confirmedFailure: true, keepChargeIfReceiptFails: true } : {}),
          });
          return;
        }

        const interrupted = emitStreamIncompleteError();
        await finishWithoutVersion(reason, {
          confirmedFailure: true,
          ...(interrupted
            ? {}
            : { userMessage: "Ingen kod genererades i första försöket. Försök igen med samma prompt." }),
        });
      };

      const handlePartialFileOutput = async (error: PartialFileOutputError) => {
        const toolCalls = Array.from(toolCallNames);
        const reason = "partial_file_output";
        warnLog("engine", "Partial file output detected before persist", {
          chatId: error.chatId,
          scaffold: error.scaffoldId,
          issues: error.issues,
          toolCalls,
        });

        didSendDone = true;
        const confirmedFailure = await confirmNoArtifact();
        emitProgress("generation", {
          phase: "partial-file-output",
          reason,
          issueCount: error.issues.length,
        });

        safeEnqueue(
          enc.encode(
            formatSSEEvent("error", {
              message: previousFiles?.length
                ? "Minst en fil var ofullständig. Uppföljningen sparades inte och din tidigare version finns kvar."
                : "Genereringen stoppades innan sparning eftersom minst en fil såg ut som en delsnutt i stället för en komplett fil.",
            }),
          ),
        );
        safeEnqueue(
          enc.encode(
            formatSSEEvent("done", {
              chatId,
              versionId: null,
              messageId: null,
              ...previewUrlField(null),
              awaitingInput: false,
              toolCalls,
              reason,
              buildRequestOutcome: confirmedFailure ? "failed" : "unknown",
            }),
          ),
        );

        devLogAppend("in-progress", {
          type: "site.partial_file_output",
          chatId,
          reason,
          issues: error.issues,
          toolCalls,
          message:
            "Genereringen stoppades innan version skapades eftersom en eller flera filer såg ut som partiel snippet-output.",
        });
        devLogFinalizeSite();
        await chargeRunWithoutVersion({ customerQuestion: false, awaitingInput: false, reason });
      };

      safeEnqueue(enc.encode(formatSSEEvent("chatId", { id: chatId })));
      // SM-009: the early meta carries BASE-version file evidence — true
      // about the parent, and the only truth available before finalize
      // (stripping it made the card wrong for already-delivered
      // integrations on every stream, and permanently on error/abort —
      // Bugbot on #1023). Finalize re-emits meta with post-merge evidence
      // so a same-round delivery never reads as `planned` after landing.
      safeEnqueue(enc.encode(formatSSEEvent("meta", meta)));
      emitProgress("generation", { phase: "start" });

      enginePingTimer = setInterval(() => {
        if (engineControllerClosed) return;
        safeEnqueue(enc.encode(formatSSEEvent("ping", { ts: Date.now() })));
      }, BUILDER_STREAM_PING_INTERVAL_MS);

      const resolvedTier: CanonicalModelId | undefined = isCanonicalModelId(meta.modelTier)
        ? (meta.modelTier as CanonicalModelId)
        : undefined;
      const buildFinalizeParams = (
        content: string,
        doneData: Record<string, unknown> | null,
        extra?: { logNote?: string; runAutofix?: boolean },
      ) => ({
        accumulatedContent: content,
        chatId,
        model: engineModel,
        resolvedTier,
        originalPrompt: rawPrompt ?? optimizedMessage,
        buildIntent: engineIntent,
        generationInput,
        ...(openingAiImageSession && { openingAiImage: openingAiImageSession.generate }),
        buildSpec,
        routePlan,
        orchestrationContract,
        resolvedScaffold,
        urlMap,
        startedAt: engineStartedAt,
        orchestrationStreamMeta: meta as Record<string, unknown>,
        tokenUsage: {
          prompt: typeof doneData?.promptTokens === "number" ? doneData.promptTokens : undefined,
          completion:
            typeof doneData?.completionTokens === "number" ? doneData.completionTokens : undefined,
        },
        previousFiles,
        previousVersionId,
        previousFilesRevision,
        previousSelectedDossierEnvKeys,
        onProgress: emitProgress,
        lineageHash,
        targetVersionId,
        lifecycleParentVersionId,
        // SAJ-25: propagate repairPassIndex so finalize-version's `logPassId`
        // bucket stops collapsing follow-up passes under `:repair-0:` and
        // pruneStaleVersionErrorLogs can drop earlier-pass rows when the
        // current pass clears `verificationBlocked`. Mirrors the value used
        // in runOwnEngineStreamPostFinalize so both sides agree.
        repairPassIndex: targetVersionId ? 1 : 0,
        accumulatedThinking: accumulatedThinkingRef?.current ?? null,
        // Serverns efterkontroll (`runVersionPostchecks`) äger versionens enda
        // VM-typkontroll efter `done`, så finalize hoppar över dubbel warm-tsc.
        willRunQualityGate: true,
        // Wave 7 R2 guard: stark signal att en typkontroll nedströms faktiskt
        // är planerad. Den gäller även med SAJTMASKIN_DISABLE_QUALITY_GATE:
        // då kör kedjan en loggande typkontroll i bakgrunden
        // (`runBackgroundDesignTypecheck`) i stället för RenderGate. Värdet
        // följer därför inte flaggan: `false` skulle inte ändra F2 (warm-tsc
        // kräver SAJTMASKIN_PRE_VM_TYPECHECK) men tvinga en andra typkontroll
        // i F3 (`forceTsc` i fast-path.ts).
        qualityGatePlanned: true,
        ...extra,
      });

      const emitDoneWithVersion = async (
        finalized: FinalizeResult,
        options?: { recoveredAfterStreamAbort?: boolean; interruptedByOurFault?: boolean },
      ) => {
        let doneEmitted = false;
        try {
          if (finalized.filesJson?.trim()) {
            try {
              safeEnqueue(
                enc.encode(
                  formatSSEEvent(
                    "meta",
                    applyPostMergeF3DetailCardEvidence(meta, finalized.filesJson),
                  ),
                ),
              );
            } catch {
              /* keep the early meta without file evidence */
            }
          }
          await runOwnEngineStreamPostFinalize({
            sse: { enc, safeEnqueue },
            chatId,
            finalized,
            accumulatedContent,
            toolSignaledProviders,
            engineStartedAt,
            requestDeadlineEpochMs,
            commitCredits,
            buildSpec,
            onDoneEmitted: async () => {
              doneEmitted = true;
              didSendDone = true;
              await confirmCompletion(finalized.version.id);
            },
            recoveredAfterStreamAbort: options?.recoveredAfterStreamAbort === true,
            interruptedByOurFault: options?.interruptedByOurFault === true,
            repairPassIndex: targetVersionId ? 1 : 0,
          });
        } catch (error) {
          if (!doneEmitted) postFinalizeError = error;
          throw error;
        }
      };

      try {
        while (true) {
          if (engineControllerClosed || abortSignal?.aborted) break;
          const { done, value } = await pipelineReader.read();
          if (done) break;

          sseBuffer += pipelineDecoder.decode(value, { stream: true });
          const { events, remaining } = parseSSEBuffer(sseBuffer);
          sseBuffer = remaining;

          for (const evt of events) {
            if (engineControllerClosed) break;

            switch (evt.event) {
              case "thinking": {
                const text =
                  typeof (evt.data as Record<string, unknown>)?.text === "string"
                    ? (evt.data as Record<string, string>).text
                    : "";
                if (text) {
                  safeEnqueue(enc.encode(formatSSEEvent("thinking", text)));
                }
                break;
              }

              case "content": {
                const text =
                  typeof (evt.data as Record<string, unknown>)?.text === "string"
                    ? (evt.data as Record<string, string>).text
                    : "";
                if (text) {
                  const processed = suspense.process(text);
                  accumulatedContent += processed;
                  if (processed) {
                    safeEnqueue(enc.encode(formatSSEEvent("content", processed)));
                  }
                }
                break;
              }

              case "tool-call": {
                const toolData = evt.data as Record<string, unknown>;
                emitOwnEngineToolCallSse(
                  {
                    enc,
                    safeEnqueue,
                    toolCallNames,
                    toolSignaledProviders,
                    allSignaledProviders,
                    requestedEnvKeys,
                    setBlockingToolCall: () => {
                      sawBlockingToolCall = true;
                    },
                    registerMalformedIntegrationToolCall: () => {
                      malformedIntegrationToolCallCount += 1;
                    },
                    lifecycleStage:
                      buildSpec.stage === "integrations" ? "integrations" : "design",
                  },
                  toolData,
                );
                safeEnqueue(
                  enc.encode(
                    formatSSEEvent("progress", {
                      step: "generation",
                      phase: "tool",
                      toolName:
                        typeof toolData?.toolName === "string" ? toolData.toolName : undefined,
                    }),
                  ),
                );
                break;
              }

              case "progress": {
                const progressData = evt.data as Record<string, unknown>;
                const step =
                  typeof progressData?.step === "string" ? progressData.step : "generation";
                const phase =
                  typeof progressData?.phase === "string" ? progressData.phase : "streaming";
                emitProgress(step, { ...progressData, phase });
                break;
              }

              case "done": {
                const flushed = suspense.flush();
                if (flushed) {
                  accumulatedContent += flushed;
                  safeEnqueue(enc.encode(formatSSEEvent("content", flushed)));
                }

                const doneData = evt.data as Record<string, unknown> | null;
                const reasoningTokens = extractReasoningTokens(doneData);
                if (typeof reasoningTokens === "number") {
                  // Emit reasoning-token usage as a first-class signal so the
                  // generationslogg summary can show "visible output tokens"
                  // (`outputTokens`) and "reasoning tokens" as two distinct
                  // numbers — the previous summary made a thinking model that
                  // emitted dozens of files from a 600-token visible response
                  // look suspiciously cheap. The downstream `tokenUsage` shape
                  // is intentionally left untouched here; finalize-version
                  // still receives the visible (prompt/completion) totals.
                  devLogAppend("in-progress", {
                    type: "stream.token-usage",
                    chatId,
                    promptTokens:
                      typeof doneData?.promptTokens === "number" ? doneData.promptTokens : null,
                    outputTokens:
                      typeof doneData?.completionTokens === "number"
                        ? doneData.completionTokens
                        : null,
                    reasoningTokens,
                  });
                }
                const finalized = await finalizeGeneration({
                  finalizeParams: buildFinalizeParams(accumulatedContent, doneData),
                  emptyGenerationReason: "done_empty_output",
                  handleEmptyGeneration,
                  handlePartialFileOutput,
                  handleCustomerFormScopeError,
                  handleRegistryBlockUnverified,
                  handleChangeNotApplied,
                });
                if (!finalized) break;

                await emitDoneWithVersion(finalized, waiverForVersionAfterIncompleteStream());
                break;
              }

              case "error": {
                hadPipelineError = true;
                const data = evt.data as Record<string, unknown> | undefined;
                const rawMsg =
                  typeof data?.message === "string"
                    ? (data.message as string)
                    : "Engine generation failed";
                const classified = classifyProviderError(
                  // Pass the whole data shape so classifier can read code/status.
                  { ...(data ?? {}), message: rawMsg },
                );
                errorLog("engine", "Pipeline stream failed", data);
                // The pipeline already classified this once; trust its verdict
                // when present so a fault cannot be lost in re-wrapping. Our
                // network in the model call is ours for the campaign guard,
                // never a provider fault: a turn without a version costs 0
                // (F07), a recovered version is not charged (`interruptedByOurFault`).
                noteStreamFault(classified, {
                  forcedProviderFault: data?.providerFault === true,
                  infrastructureFault: data?.infrastructureFault === true,
                });
                // The model's own outcome: a cut answer, or a model that said
                // nothing (`silentModel`, `stream-format.ts`). Any other error
                // keeps the ending out of the account's cap (fynd 2, #2237).
                if (classified.code !== OUTPUT_TRUNCATED_CODE && data?.silentModel !== true) {
                  errorBesideModelAnswer = true;
                  if (isRequestTooLarge(classified)) requestTooLarge = true;
                }
                fallbackVerificationSummary = `Återställd ofullständig version efter streamfel: ${classified.userMessage}`;
                if (classified.code === STREAM_INCOMPLETE_CODE) {
                  streamIncompleteError = { message: classified.userMessage, code: classified.code };
                } else {
                  safeEnqueue(
                    enc.encode(
                      formatSSEEvent("error", {
                        message: classified.userMessage,
                        ...(classified.code ? { code: classified.code } : {}),
                        ...(classified.permanent ? { permanent: true } : {}),
                      }),
                    ),
                  );
                }
                devLogAppend("in-progress", {
                  type: "comm.error.create",
                  chatId,
                  message: classified.userMessage,
                  providerCode: classified.code,
                  permanent: classified.permanent,
                });
                break;
              }
            }
          }
        }
      } catch (error) {
        hadPipelineError = true;
        errorBesideModelAnswer = true;
        errorLog("engine", "Engine streaming error", error);
        const classified = classifyProviderError(error, "Engine streaming failed");
        if (isRequestTooLarge(classified)) requestTooLarge = true;
        noteStreamFault(classified, { thrown: { error } });
        fallbackVerificationSummary = `Återställd ofullständig version efter streamfel: ${classified.userMessage}`;
        safeEnqueue(
          enc.encode(
            formatSSEEvent("error", {
              message: classified.userMessage,
              ...(classified.code ? { code: classified.code } : {}),
              ...(classified.permanent ? { permanent: true } : {}),
            }),
          ),
        );
      } finally {
        try {
          pipelineReader.releaseLock();
        } catch {
          /* Reader may already be released */
        }

        // A persisted version may only close successfully after post-finalize
        // has created its durable billing marker. Re-running finalize cannot
        // repair a failed post-finalize step and risks a duplicate version or
        // a second `done`, so surface the original terminal error instead.
        if (postFinalizeError) {
          safeError(postFinalizeError);
          return;
        }

        if (sseBuffer.trim()) {
          const { events: finalEvents } = parseSSEBuffer(sseBuffer + "\n");
          for (const evt of finalEvents) {
            if (evt.event === "content") {
              const text =
                typeof (evt.data as Record<string, unknown>)?.text === "string"
                  ? (evt.data as Record<string, string>).text
                  : "";
              if (text) {
                const processed = suspense.process(text);
                accumulatedContent += processed;
                if (processed) {
                  safeEnqueue(enc.encode(formatSSEEvent("content", processed)));
                }
              }
            } else if (evt.event === "done" && !didSendDone) {
              const flushed = suspense.flush();
              if (flushed) {
                accumulatedContent += flushed;
                safeEnqueue(enc.encode(formatSSEEvent("content", flushed)));
              }

              const doneData = evt.data as Record<string, unknown> | null;
              const bufFinalized = await finalizeGeneration({
                finalizeParams: buildFinalizeParams(accumulatedContent, doneData, {
                  logNote: "Done from buffer flush",
                }),
                emptyGenerationReason: "buffer_flush_empty_output",
                handleEmptyGeneration,
                handlePartialFileOutput,
                handleCustomerFormScopeError,
                handleRegistryBlockUnverified,
                handleChangeNotApplied,
              });
              if (!bufFinalized) break;

              try {
                await emitDoneWithVersion(bufFinalized, waiverForVersionAfterIncompleteStream());
              } catch {
                break;
              }
            }
          }
        }

        if (postFinalizeError) {
          safeError(postFinalizeError);
          return;
        }

        if (!didSendDone) {
          const flushed = suspense.flush();
          if (flushed) accumulatedContent += flushed;

          if (accumulatedContent) {
            try {
              const fallbackFinalized = await finalizeGeneration({
                finalizeParams: buildFinalizeParams(accumulatedContent, null, {
                  runAutofix: false,
                  logNote: "Done from fallback flush",
                }),
                emptyGenerationReason: "fallback_flush_empty_output",
                handleEmptyGeneration,
                handlePartialFileOutput,
                handleCustomerFormScopeError,
                handleRegistryBlockUnverified,
                handleChangeNotApplied,
              });
              if (fallbackFinalized) {
                // A partial version saved after our fault never holds a free
                // campaign slot, so mark the turn as ours (`recordOurFault`).
                const fault = providerFault ?? internalFault;
                if (fault) await recordOurFault(fault);
                // The saved row is not a recovered failure until the mark is
                // confirmed. Null and thrown marks leave passed/promoted
                // untouched — emitting that stale version, or running
                // post-finalize from it, would claim a clean finish. Keep the
                // one saved version, write its credit marker once, and fail
                // the stream. Do not invent a persisted failed status.
                let failedVersion: Awaited<
                  ReturnType<typeof chatRepo.failVersionVerification>
                > = null;
                let verificationMarkError: unknown = null;
                try {
                  failedVersion = await chatRepo.failVersionVerification(
                    fallbackFinalized.version.id,
                    fallbackVerificationSummary,
                  );
                } catch (error) {
                  verificationMarkError = error;
                }
                if (!failedVersion) {
                  try {
                    // F07 (N2 on #2230): a stop that was not our fault is
                    // charged as before, and its order is closed at the source.
                    await commitCredits({
                      chatId,
                      versionId: fallbackFinalized.version.id,
                      campaignGenerationEligible: false,
                      ...(interruptedByOurFault()
                        ? { interruptedByOurFault: true }
                        : { recoveredAfterStreamAbort: true }),
                    });
                  } catch (markerError) {
                    postFinalizeError = markerError;
                    safeError(markerError);
                    return;
                  }
                  safeError(
                    verificationMarkError ??
                      new Error("Recovered version verification was not confirmed"),
                  );
                  return;
                }
                await emitDoneWithVersion(
                  { ...fallbackFinalized, version: failedVersion },
                  { recoveredAfterStreamAbort: true, interruptedByOurFault: interruptedByOurFault() },
                );
              }
            } catch (fallbackError) {
              if (postFinalizeError) {
                safeError(postFinalizeError);
                return;
              }
              // The turn still ends without a version below; a database or
              // network error here is ours by the same rule as in the stream.
              errorBesideModelAnswer = true;
              noteStreamFault(classifyProviderError(fallbackError, "Engine streaming failed"), {
                thrown: { error: fallbackError },
              });
            }
          }

          if (!didSendDone) {
            // Last resort: the stream ended and no version was persisted.
            // `finishWithoutVersion` gives the client and the logs a reason, a
            // progress event and a devlog row. The order failed for good, so
            // it costs 0 unless the customer stopped it (F07,
            // `chargeRunWithoutVersion`). `awaitingInput: false`: only a dead
            // stream comes here; a question to the customer sends its own done.
            await finishWithoutVersion(
              accumulatedContent ? "stream_ended_without_version" : "stream_ended_empty_output",
              { awaitingInput: false, confirmedFailure: !accumulatedContent || hadPipelineError },
            );
          }
        }
        safeClose();
      }
      });
      // BILD 2 B: whatever way the run ends, a prefetched opening image that
      // finalize did not take is stopped and settled. Not tracked: the user's
      // build lock and the build receipt wait for tracked work, and must not
      // wait for the image. The platform keeps the invocation alive
      // (`waitUntil`) until its cost row is written.
      if (openingAiImageSession) {
        keepGenerationCleanupAlive(run.catch(() => {}).then(() => openingAiImageSession.settle()));
      }
      return run;
    },
  });
}
