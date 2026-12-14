"use client";

import { useCallback, useEffect, useRef } from "react";
import { ALINA_SPEECH_HEADER, splitAlinaSpeech } from "@/lib/openclaw/alina-speech";
import {
  readActiveOpenClawPowerIds,
  readOpenClawPowers,
  revokeOpenClawBuildConsent,
  useOpenClawStore,
  type OpenClawMessage,
} from "@/lib/openclaw/openclaw-store";
import {
  KOSTNADSFRI_ADVICE_EXHAUSTED_COPY,
  shouldEnforceCampaignAdviceQuota,
  shouldRecordCampaignFollowupInScope,
} from "@/lib/kostnadsfri/agent-campaign-script";
import { describeQuickEditReceipt } from "@/lib/openclaw/quick-edit-receipt";
import { staleProposalModelNote } from "@/lib/openclaw/historic-proposal";
import { collectOpenClawClientContext } from "@/lib/openclaw/client-context";
import {
  consumeGatewayStream,
  logOpenClawChatStreamEnd,
  OPENCLAW_CHAT_LIMIT,
  OPENCLAW_READ_TASK_LIMIT,
  openClawRateLimitAnswer,
  retryAfterSeconds,
  OPENCLAW_DISPATCH_HEADER,
  OPENCLAW_FAST_UNAVAILABLE,
  OPENCLAW_DISPATCH_NOT_STARTED,
  OPENCLAW_DISPATCH_STARTED,
  OPENCLAW_EMPTY_REPLY_COPY,
  OPENCLAW_TRUNCATED_REPLY_COPY,
  type GatewayErrorDescription,
  type OpenClawDispatchOutcome,
} from "@/lib/openclaw/gateway-response";
import {
  createArmedMandate,
  parseArmingDirective,
  parseStopDirective,
} from "@/lib/openclaw/debug/armed-mandate";
import {
  buildArmedHandshakePrompt,
  decideArmedHandshakeWake,
  hasArmedHandshakeWoken,
  releaseArmedHandshakeWake,
  reserveArmedHandshakeWake,
  settleArmedHandshakeWake,
} from "@/lib/openclaw/debug/armed-continuation";
import { agentOrderCapacityModelNote, parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";
import {
  readActiveBuilderTarget,
  readBuilderAnchor,
  readBuilderAnchorIndex,
  readBuilderTurnSnapshot,
} from "@/lib/openclaw/builder-target";
import {
  normalizeOpenClawClientMessages,
  OPENCLAW_CHAT_MAX_MESSAGES,
} from "@/lib/openclaw/message-validation";
import { compactOpenClawReadHistory } from "@/lib/openclaw/read-files";
import {
  composerAllowsAgentBuild,
  hasScopedComposerChangeRestriction,
  isExplicitArmedFollowupOrder,
  isReadOnlyComposerRequest,
} from "@/lib/builder/composer-route";
import { resolveAgentActionConsent } from "@/lib/openclaw/agent-action-consent";
import { isPostBuildDigestTurn } from "@/lib/openclaw/agent-message-kind";
import { describeRejectedPostBuildAction, rejectPostBuildAction } from "@/lib/openclaw/post-build-digest";
import type { PostBuildRepairGrant } from "@/lib/openclaw/post-build-repair";
import type { AgentProposalReference } from "@/lib/builder/composer-route-reference";
import { resolveOpenClawReadTask, type OpenClawReadTask } from "@/lib/openclaw/read-task-input";
import { carriedSourceImageOf, carriedSourceImageRefs } from "@/lib/openclaw/source-page";

function makeId() {
  return `oc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface OpenClawSendOptions {
  /** Alina's stage is on in the chat panel. The server verifies access to hosted voice. */
  alinaVoice?: boolean;
  readTask?: OpenClawReadTask;
  /** Bind a builder send to the chat which owns its history and preferences. */
  builderChatId?: string;
  /** Snapshot from the builder that dispatched this turn, including automatic build summaries. */
  builderAnchor?: { messageId: string | null; position: number };
  fastMode?: boolean;
  onFastModeUnavailable?: () => void;
  /**
   * Trusted local composer consent: the turn was sent in Auto or Bygg, so the
   * agent may act on it directly (`agent-action-consent.ts`). Missing metadata
   * never authorizes an action — a surface without a composer mode (the
   * floating panel) therefore only ever gets approval cards.
   */
  allowBuild?: boolean;
  /** Explicit Fråga/no-change cancels older pending automatic work too. */
  restrictBuild?: boolean;
  /**
   * Internal turns only: the build this turn reports was started by the agent
   * under the mission owned by `rootTurnId`. The reply can only repair the
   * verified failure for the supplied version and files revision.
   * Set by `SajtagentProvider` for an internal result.
   */
  mission?: { rootTurnId: string; repair: PostBuildRepairGrant };
  /** Pin a machine turn to its actual file/build source, even if the UI moved. */
  builderTarget?: import("@/lib/openclaw/builder-target").OpenClawBuilderTarget;
  originatingTurnId?: string;
  /** Existing advice selected by the user, bound to its original chat/version. */
  proposalReference?: AgentProposalReference;
  /** Positive transport acceptance, independent of the eventual model reply. */
  onDispatchAccepted?: () => void;
  /**
   * The caller's composer keeps text, markings and attachments until
   * `onDispatchAccepted` (the builder). Only then may a refused turn say they
   * are still there.
   */
  keepsDraftUntilAccepted?: boolean;
  /** Keep rejected automatic digests out of the conversation while their receipt is retried. */
  hideUnacceptedResponse?: boolean;
  /**
   * Whether this turn may arm or disarm autonomy. Only a message the user
   * actually typed carries that consent — the machine-generated continuation
   * turn passes `false` so a mandate can never renew itself into a loop.
   * Defaults to true.
   */
  allowArming?: boolean;
  /**
   * Whether a successful campaign-advice turn burns one of the five client-side
   * rounds. Armed continuation wake-ups pass `false` so a machine resume cannot
   * spend the invited customer's quota. Defaults to true.
   */
  countTowardCampaignQuota?: boolean;
  /**
   * Machine-generated turn (continuation, handshake wake, post-build digest).
   * The model still receives it as a user turn, but the chat renders it as a
   * status row instead of a user bubble (`agent-message-kind.ts`).
   */
  internal?: boolean;
  /** Internal receipt for the armed-handshake reservation. */
  onDispatchOutcome?: (outcome: OpenClawDispatchOutcome) => void;
  /** A stable snapshot after this turn finishes or is cancelled, before another
   * turn can change the store. Also called for nested handshake turns. */
  onConversationSettled?: (messages: readonly OpenClawMessage[]) => void;
}

interface ActiveTurn {
  scopeKey: string;
  assistantId: string;
  controller: AbortController;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  onSettled?: OpenClawSendOptions["onConversationSettled"];
}

export function useOpenClawChat() {
  const {
    messages,
    isStreaming,
    addMessage,
    updateAssistantMessage,
    setAssistantDelivery,
    clearMessages,
    setStreaming,
    setArmedMandate,
    consumeCampaignAdviceRound,
  } = useOpenClawStore();
  const activeTurnRef = useRef<ActiveTurn | null>(null);
  const sendRef = useRef<
    ((text: string, options?: OpenClawSendOptions) => Promise<void>) | null
  >(null);

  const cancelActiveTurn = useCallback(
    (previousMessages?: readonly OpenClawMessage[]) => {
      const turn = activeTurnRef.current;
      if (!turn) return;
      // Release ownership before aborting: the old promise may settle after a
      // new send has already acquired the composer, even within the same scope.
      activeTurnRef.current = null;
      turn.controller.abort();
      void turn.reader?.cancel().catch(() => undefined);
      const state = useOpenClawStore.getState();
      if (state.scopeKey === turn.scopeKey)
        setAssistantDelivery(turn.assistantId, "interrupted");
      const snapshot = previousMessages
        ? previousMessages.map((message) =>
            message.id === turn.assistantId
              ? { ...message, delivery: "interrupted" as const }
              : message,
          )
        : state.scopeKey === turn.scopeKey
          ? useOpenClawStore.getState().messages
          : null;
      if (snapshot) turn.onSettled?.(snapshot);
      if (useOpenClawStore.getState().scopeKey === turn.scopeKey)
        setStreaming(false);
    },
    [setStreaming, setAssistantDelivery],
  );

  useEffect(() => {
    // Observe scope changes synchronously. A render effect for the old scope
    // could otherwise run after a new send and abort that new request instead.
    const unsubscribe = useOpenClawStore.subscribe((state, previous) => {
      if (state.scopeKey !== previous.scopeKey)
        cancelActiveTurn(previous.messages);
    });
    return () => {
      unsubscribe();
      cancelActiveTurn();
    };
  }, [cancelActiveTurn]);

  const send = useCallback(
    async (text: string, options?: OpenClawSendOptions) => {
      let dispatchOutcome: OpenClawDispatchOutcome = "not-started";
      let dispatchOutcomeReported = false;
      const reportDispatchOutcome = () => {
        if (dispatchOutcomeReported) return;
        dispatchOutcomeReported = true;
        options?.onDispatchOutcome?.(dispatchOutcome);
      };
      const trimmed = text.trim();
      if (!trimmed) {
        reportDispatchOutcome();
        return;
      }

      const target = options?.builderTarget;
      const clientContext = target
        ? {
            page: "builder", chatId: target.chatId, activeVersionId: target.versionId,
            ...(target.filesRevision !== undefined ? { expectedFilesRevision: target.filesRevision } : {}),
          }
        : collectOpenClawClientContext();
      const builderChatId = options?.builderChatId;
      if (builderChatId && (
        !useOpenClawStore.getState().scopeKey.endsWith(`::${builderChatId}`) ||
        (typeof clientContext?.chatId === "string" && clientContext.chatId !== builderChatId) ||
        (options.fastMode && clientContext?.chatId !== builderChatId)
      )) {
        // The composer keeps the draft until dispatch is accepted.
        reportDispatchOutcome();
        return;
      }
      const readTask = options?.internal ? options.readTask : resolveOpenClawReadTask(trimmed, options?.readTask);
      const buildRestricted = !options?.internal &&
        (Boolean(readTask) || options?.restrictBuild === true || isReadOnlyComposerRequest(trimmed));
      // Ett stopp gäller oavsett befogenhet: det återkallar också ett pågående
      // uppdrag, så nästa byggresultat inte för det vidare.
      const stopRequested = !options?.internal && options?.allowArming !== false &&
        Boolean(parseStopDirective(trimmed));
      // Read the live values rather than the render-time ones: the continuation
      // loop calls `send` from a timer, and a closure that has not caught up
      // with the store would drop that turn silently. The powers follow the
      // same rule for a sharper reason — a grant the user withdrew a moment ago
      // must not ride along on a turn that is only now being sent.
      const streaming = useOpenClawStore.getState().isStreaming;
      const powers = readOpenClawPowers();
      const armingDirective = !options?.internal && options?.allowArming !== false && !buildRestricted
        ? parseArmingDirective(trimmed) : null;
      const explicitFollowupOrder = powers.armedAutonomy && Boolean(armingDirective) && isExplicitArmedFollowupOrder(trimmed);
      const proposalInstruction = options?.proposalReference?.instruction;
      const allowBuild = !buildRestricted && !stopRequested && (explicitFollowupOrder ||
        (options?.allowBuild === true && composerAllowsAgentBuild({ mode: "auto", text: trimmed, proposalInstruction })));
      // The builder composer marks every customer turn with a decision.
      // Standalone arming/continuation callers may omit it.
      const composerDeniedBuild = options?.allowBuild !== undefined && !allowBuild;
      const customerRevokesBuild = options?.allowArming !== false &&
        (buildRestricted || stopRequested || composerDeniedBuild || hasScopedComposerChangeRestriction(trimmed));
      if (!options?.internal && (readTask || options?.restrictBuild === true || customerRevokesBuild)) {
        revokeOpenClawBuildConsent();
      }

      // Armed autonomy (Mode A): the user's own message is the consent. A stop
      // directive disarms IMMEDIATELY — handled before the streaming guard so
      // the user can cancel an in-flight autonomous run by typing "stopp" even
      // while OpenClaw is still responding. An arming directive creates a
      // bounded mandate. Without BOTH gates — OC_EDIT and the granted power —
      // this never arms.
      if (powers.armedAutonomy && options?.allowArming !== false && !buildRestricted) {
        if (parseStopDirective(trimmed)) {
          setArmedMandate(null);
        } else if (!streaming) {
          if (armingDirective && (armingDirective.mode === "review_next" || explicitFollowupOrder)) {
            setArmedMandate(createArmedMandate(armingDirective));
          }
        }
      }

      if (streaming) {
        reportDispatchOutcome();
        return;
      }

      const campaignScript = useOpenClawStore.getState().campaignScript;
      const shouldChargeQuota =
        options?.countTowardCampaignQuota !== false &&
        shouldEnforceCampaignAdviceQuota(clientContext, campaignScript);
      if (shouldChargeQuota && (campaignScript?.remaining ?? 0) <= 0) {
        addMessage({
          id: makeId(),
          role: "user",
          content: trimmed,
          timestamp: Date.now(),
        });
        addMessage({
          id: makeId(),
          role: "assistant",
          content: KOSTNADSFRI_ADVICE_EXHAUSTED_COPY,
          timestamp: Date.now(),
        });
        options?.onConversationSettled?.(useOpenClawStore.getState().messages);
        reportDispatchOutcome();
        return;
      }

      const live = useOpenClawStore.getState();
      if (
        live.campaignScript &&
        shouldRecordCampaignFollowupInScope(live.campaignScript, live.scopeKey)
      ) {
        live.recordCampaignFollowupReply(trimmed);
      }

      // Ett uppdrag förs bara vidare när dess ägartur fortfarande bär ett
      // levande medgivande; annars är den interna turen en vanlig väckning.
      const repairMission = options?.internal ? options.mission : undefined;
      const missionRootTurnId = repairMission
        ? (useOpenClawStore.getState().messages.some(
            (message) =>
              message.id === repairMission.rootTurnId &&
              message.role === "user" &&
              message.allowBuild === true &&
              !message.hydrated,
          )
            ? repairMission.rootTurnId
            : null)
        : null;

      // Samma ankare för frågan och svaret: båda hör hemma efter det
      // buildermeddelande som var senast när turen skickades.
      const anchorBuilderMessageId = options?.builderAnchor
        ? options.builderAnchor.messageId
        : readBuilderAnchor();
      const anchorBuilderMessageIndex = options?.builderAnchor?.position ?? readBuilderAnchorIndex();
      const userMsg: OpenClawMessage = {
        id: makeId(),
        role: "user",
        content: trimmed,
        timestamp: Date.now(),
        kind: options?.internal ? "internal" : "chat",
        // En riktig tur bär medgivandet från komposerns läge. En intern tur bär
        // det bara när providern bundit den till ett pågående uppdrag vars
        // ägartur fortfarande gäller.
        ...(options?.internal
          ? missionRootTurnId && repairMission
            ? { allowBuild: true, missionTurnId: missionRootTurnId, postBuildRepair: repairMission.repair }
            : { allowBuild: false }
          : { allowBuild, ...(allowBuild && proposalInstruction && { proposalInstruction }) }),
        anchorBuilderMessageId,
        anchorBuilderMessageIndex,
      };
      const currentMessages = useOpenClawStore.getState().messages;
      const nextConversation = [...currentMessages, userMsg];
      addMessage(userMsg);

      const placeholderId = makeId();
      // Same rule that decides whether an action card runs by itself, so the
      // server can tell the model the truth about this turn
      // (`[BYGGMEDGIVANDE]`). It is prompt text only: the card re-checks the
      // rule before anything runs, so a forged value cannot start a build.
      // Decided before the placeholder exists, from the turn it will answer,
      // and stored on the reply so the card cannot act on a turn whose model
      // was told that its actions only become proposals.
      const buildConsent = powers.any &&
        resolveAgentActionConsent(
          [...nextConversation, { id: placeholderId, role: "assistant", content: "", timestamp: Date.now() }],
          placeholderId,
        ).allowed;
      addMessage({
        id: placeholderId,
        role: "assistant",
        delivery: "streaming",
        content: "",
        timestamp: Date.now(),
        kind: "chat",
        consentAtSend: buildConsent,
        anchorBuilderMessageId,
        anchorBuilderMessageIndex,
        // Bind svaret till builder-målet som gäller NÄR turen skickas — samma
        // kontext som `collectOpenClawClientContext()` ger modellen. Quick-
        // edit-kortet använder detta så ett förslag appliceras mot versionen
        // modellen såg, inte mot vad som råkar vara aktivt vid godkännandet.
        builderTarget: target ?? readActiveBuilderTarget(),
        turnId: userMsg.id,
        originatingTurnId: options?.internal ? (options.originatingTurnId ?? missionRootTurnId ?? undefined) : userMsg.id,
      });
      const turn: ActiveTurn = {
        scopeKey: live.scopeKey,
        assistantId: placeholderId,
        controller: new AbortController(),
        reader: null,
        onSettled: options?.onConversationSettled,
      };
      activeTurnRef.current = turn;
      const ownsTurn = () =>
        activeTurnRef.current === turn &&
        useOpenClawStore.getState().scopeKey === turn.scopeKey &&
        !turn.controller.signal.aborted;
      setStreaming(true);

      const reference = options?.proposalReference;
      const selectedContext = reference
        ? `\n\n[Valt agentförslag – underlag för den här turen]\n${JSON.stringify(reference)}\nUtgå enbart från denna valda del. Om något är oklart, fråga. Om åtgärden körs direkt eller visas som ett förslag står under [BYGGMEDGIVANDE].`
        : "";
      // The card for a proposal also loses its button when the customer looks at
      // an older version; the builder says so for the version this turn sees.
      const liveView = readBuilderTurnSnapshot();
      const proposalView = {
        activeVersionId: clientContext?.activeVersionId,
        versionIsLatest:
          liveView && liveView.activeVersionId === clientContext?.activeVersionId
            ? liveView.versionIsLatest
            : undefined,
      };
      // H23: older read rounds become a short marker, and over the message cap
      // they give way first, so the conversation itself keeps its places.
      const apiMessages = normalizeOpenClawClientMessages(compactOpenClawReadHistory(
        nextConversation.map((m) => ({
          role: m.role,
          content: m.content + (m.id === userMsg.id ? selectedContext : "") +
            (m.quickEditReceipt && m.quickEditReceipt.actionId === m.id
              ? `\n\n[Utfall för åtgärd i den här turen] ${describeQuickEditReceipt(m.quickEditReceipt)}`
              : "") +
            // A proposal made against an older version has no usable card; the
            // model must not send the customer back to it.
            staleProposalModelNote(m, proposalView) +
            // A start_build over a cap was rejected, never cut: Alina gets the tool error.
            agentOrderCapacityModelNote(m),
        })),
        { maxMessages: OPENCLAW_CHAT_MAX_MESSAGES },
      ));

      let accumulated = "";
      let streamSucceeded = false;
      let dispatchAccepted = false;
      try {
        const responsePromise = fetch("/api/openclaw/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: apiMessages,
            // Only the chat panel asks for Alina's spoken summary, and only while
            // her stage is on where `/api/alina/config` answered. The builder's
            // avatar speaks from the full reply and keeps the ordinary routing.
            ...(options?.alinaVoice ? { alinaVoice: true } : {}),
            context: clientContext,
            readTask,
            // A read turn only reads. Later turns say here which saved pictures
            // wait for the next build, so the agent orders them instead of
            // asking the customer to upload them again. Its own field: the
            // customer's words stay as typed for every rule that reads them.
            ...(!readTask && live.carriedSourceImages.length > 0
              ? { carriedSourceImages: carriedSourceImageRefs(live.carriedSourceImages) } : {}),
            ...(options?.fastMode && builderChatId && !options.internal && !readTask ? { fastMode: true } : {}),
            // Which extra powers the user granted for THIS turn. The server ANDs
            // the list with its own OC_EDIT, so it can only narrow the edit
            // instructions — never unlock anything the deployment forbids.
            powers: readActiveOpenClawPowerIds(),
            buildConsent,
            ...(buildConsent && missionRootTurnId && { repairOnly: true }),
          }),
          signal: turn.controller.signal,
        });
        // Once fetch returned a promise the browser may already have delivered
        // the request. Only an explicit server receipt can narrow this again.
        dispatchOutcome = "uncertain";
        const res = await responsePromise;
        const dispatchReceipt = res.headers.get(OPENCLAW_DISPATCH_HEADER);
        dispatchOutcome =
          dispatchReceipt === OPENCLAW_DISPATCH_NOT_STARTED
            ? "not-started"
            : dispatchReceipt === OPENCLAW_DISPATCH_STARTED
              ? "started"
              : "uncertain";

        if (!ownsTurn()) {
          void res.body?.cancel().catch(() => undefined);
          return;
        }

        if (res.ok && res.body && dispatchOutcome !== "not-started") {
          const versionId = res.headers.get("x-sajtmaskin-version-id");
          const filesRevision = res.headers.get("x-sajtmaskin-files-revision");
          if (builderChatId && versionId) {
            useOpenClawStore.setState((state) => ({
              messages: state.messages.map((message) => message.id === placeholderId
                ? { ...message, builderTarget: { chatId: builderChatId, versionId, filesRevision } }
                : message),
            }));
          }
          dispatchAccepted = true;
          // The read turn changes nothing on the site. Keep the saved picture
          // for the next build of this chat instead of dropping it here.
          const carried = carriedSourceImageOf(readTask?.source);
          if (carried) useOpenClawStore.getState().carrySourceImage(carried);
          options?.onDispatchAccepted?.();
        }

        if (!res.ok || !res.body) {
          const errText = await res.text().catch(() => "");
          if (!ownsTurn()) return;
          const ctype = res.headers.get("content-type") ?? "";
          const looksLikeHtml =
            ctype.includes("text/html") ||
            errText.trimStart().startsWith("<!DOCTYPE") ||
            errText.trimStart().startsWith("<html");
          let detail = "";
          let parsedCode: unknown = null;
          let parsedRetryAfter: unknown = null;
          if (errText && !looksLikeHtml) {
            try {
              const parsed = JSON.parse(errText);
              parsedCode = parsed?.code;
              parsedRetryAfter = parsed?.retryAfter;
              if (parsed?.code === OPENCLAW_FAST_UNAVAILABLE && typeof parsed.error === "string") {
                options?.onFastModeUnavailable?.();
                updateAssistantMessage(placeholderId, parsed.error.slice(0, 280));
                return;
              }
              // Alina's daily caps answer in plain Swedish (H04); no error code.
              if (parsed?.code === OPENCLAW_CHAT_LIMIT && typeof parsed.error === "string") {
                updateAssistantMessage(placeholderId, parsed.error.slice(0, 280));
                return;
              }
              const candidate =
                (typeof parsed?.error === "string" && parsed.error) ||
                (typeof parsed?.detail === "string" && parsed.detail) ||
                (typeof parsed?.message === "string" && parsed.message) ||
                "";
              detail = candidate.slice(0, 280);
            } catch {
              detail = errText.replace(/\s+/g, " ").trim().slice(0, 280);
            }
          }
          // Fel 12: en gräns som nås får ett svenskt besked med väntetid, inte
          // «fel (429)» och serverns engelska text.
          if (res.status === 429) {
            updateAssistantMessage(placeholderId, openClawRateLimitAnswer({
              readTaskLimit: parsedCode === OPENCLAW_READ_TASK_LIMIT,
              retryAfterSeconds: retryAfterSeconds(res.headers.get("Retry-After"), parsedRetryAfter),
              draftKept: options?.keepsDraftUntilAccepted === true,
            }));
            return;
          }
          const friendly =
            res.status === 404
              ? process.env.NODE_ENV === "development"
                ? "Alina svarar inte just nu (404). Kontrollera att dev-servern och OpenClaw-gatewayen är igång."
                : "Alina svarar inte just nu (404). Försök igen om en stund."
              : res.status === 503
                ? "Alina är tillfälligt avstängd (503)."
                : res.status >= 500
                  ? `Alina kunde inte svara (${res.status}). Försök igen om en stund.`
                  : `Hm, jag fick ett fel (${res.status}). Försök igen om en stund.`;
          updateAssistantMessage(
            placeholderId,
            detail ? `${friendly}\n\n${detail}` : friendly,
          );
          return;
        }

        const lane = res.headers.get("X-Alina-Lane");
        const voice = Boolean(lane) || res.headers.get(ALINA_SPEECH_HEADER) === "1";
        const patchVoice = (fields: Pick<OpenClawMessage, "alinaWait" | "alinaSpoken">) =>
          useOpenClawStore.setState(s => ({messages: s.messages.map(m =>
            m.id === placeholderId ? { ...m, ...fields } : m)}));
        if (lane && lane !== "fast") patchVoice({alinaWait: true});
        let voiceResponse = "";
        const reader = res.body.getReader();
        turn.reader = reader;
        const streamError: { current: GatewayErrorDescription | null } = {
          current: null,
        };

        const streamSummary = await consumeGatewayStream(reader, (event) => {
          if (!ownsTurn()) return;
          if (event.type === "error") {
            streamError.current = event.description;
            return;
          }
          if (voice) {
            voiceResponse += event.text;
            accumulated = splitAlinaSpeech(voiceResponse).full;
          } else accumulated += event.text;
          updateAssistantMessage(placeholderId, accumulated);
        });
        if (!ownsTurn()) return;
        const gatewayError = streamError.current;
        if (voice && !gatewayError) patchVoice({alinaSpoken: splitAlinaSpeech(voiceResponse).spoken});

        // The gateway answers 200 with a valid stream even when every model in
        // the fallback chain failed, so the reason lives in an error chunk
        // rather than in the HTTP status. Show the classified message —
        // otherwise a provider quota wall is indistinguishable from a silent
        // model. Only `message` is safe here; `detail` names internal models
        // and subscriptions.
        if (gatewayError) {
          const hasIncompleteAction =
            parseOpenClawMessage(accumulated).hasIncompleteAction;
          updateAssistantMessage(
            placeholderId,
            hasIncompleteAction
              ? `${gatewayError.message}\n\n${accumulated}`
              : accumulated
                ? `${accumulated}\n\n${gatewayError.message}`
                : gatewayError.message,
          );
        } else if (!accumulated) {
          // Keep the fallback out of `accumulated`. A1's handshake wake
          // keys on a hunt-only reply; an empty or truncated stream must
          // not look like one and start a wake loop.
          updateAssistantMessage(placeholderId, OPENCLAW_EMPTY_REPLY_COPY);
        } else if (!streamSummary.sawDoneMarker) {
          // The connection closed before the gateway's end marker (H04): show
          // the partial reply as interrupted, not as Alina's complete answer.
          // The note stays out of `accumulated` for the same reason as above.
          updateAssistantMessage(placeholderId, `${accumulated}\n\n${OPENCLAW_TRUNCATED_REPLY_COPY}`);
        } else {
          if (isPostBuildDigestTurn(userMsg) && rejectPostBuildAction(
            parseOpenClawMessage(accumulated), buildConsent && Boolean(repairMission),
          )) {
            accumulated = describeRejectedPostBuildAction(target?.versionId);
            updateAssistantMessage(placeholderId, accumulated);
          }
          streamSucceeded = true;
        }

        const parsedEnd = parseOpenClawMessage(accumulated);
        logOpenClawChatStreamEnd({
          accumulatedChars: accumulated.length,
          visibleChars: parsedEnd.visibleContent.length,
          hasIncompleteAction: parsedEnd.hasIncompleteAction,
          leftoverChars: streamSummary.leftoverChars,
          ended: streamSummary.ended,
          sawDone: streamSummary.sawDoneMarker,
          aborted: false,
          contentForms: streamSummary.contentForms,
          errorKind: gatewayError?.kind ?? streamSummary.errorKind,
        });

        // Charge only after a stream that produced visible assistant text.
        // HTTP errors, abort, empty streams, error envelopes and a truncated
        // action-only body must not burn a campaign round.
        if (
          shouldChargeQuota &&
          streamSucceeded &&
          parsedEnd.visibleContent.length > 0
        ) {
          consumeCampaignAdviceRound();
        }
      } catch (e) {
        const aborted =
          turn.controller.signal.aborted ||
          (e instanceof DOMException && e.name === "AbortError");
        if (aborted) {
          // Keep whatever was already streamed
        } else if (ownsTurn()) {
          updateAssistantMessage(
            placeholderId,
            "Något gick fel och svaret kom inte fram. Försök igen om en stund.",
          );
        }
        const parsedEnd = parseOpenClawMessage(accumulated);
        logOpenClawChatStreamEnd({
          accumulatedChars: accumulated.length,
          visibleChars: parsedEnd.visibleContent.length,
          hasIncompleteAction: parsedEnd.hasIncompleteAction,
          leftoverChars: 0,
          ended: false,
          sawDone: false,
          aborted,
          contentForms: [],
          errorKind: null,
        });
      } finally {
        if (ownsTurn()) {
          activeTurnRef.current = null;
          if (options?.hideUnacceptedResponse && !dispatchAccepted) {
            useOpenClawStore.setState((state) => ({
              messages: state.messages.filter((message) => message.id !== userMsg.id && message.id !== placeholderId),
            }));
          } else {
            setAssistantDelivery(placeholderId, streamSucceeded ? "complete" : "interrupted");
          }
          turn.onSettled?.(useOpenClawStore.getState().messages);
          setStreaming(false);
        }
        // The parser may finish at [DONE] before the HTTP body closes.
        void turn.reader?.cancel().catch(() => undefined);
        reportDispatchOutcome();
      }

      // Path (b): a confirmation-only `start_bug_hunt` never sends or watches.
      // Wake once with `allowArming: false` so the first fill can be authored.
      // The wake must not create, renew or extend the mandate.
      if (
        accumulated &&
        !turn.controller.signal.aborted &&
        useOpenClawStore.getState().scopeKey === turn.scopeKey
      ) {
        const liveAfter = useOpenClawStore.getState();
        const mandate = liveAfter.armedMandate;
        const parsed = parseOpenClawMessage(accumulated);
        const decision = decideArmedHandshakeWake({
          actionType: parsed.action?.type ?? null,
          mandate,
          editEnabled: readOpenClawPowers().armedAutonomy,
          alreadyWoken: mandate
            ? hasArmedHandshakeWoken(mandate.createdAt)
            : false,
          openClawStreaming: liveAfter.isStreaming,
          streamSucceeded,
        });
        if (decision.kind === "wake" && mandate) {
          const reservation = reserveArmedHandshakeWake(mandate.createdAt);
          const nestedSend = sendRef.current;
          if (reservation && nestedSend) {
            let receiptReported = false;
            try {
              await nestedSend(
                buildArmedHandshakePrompt({ remaining: mandate.remaining }),
                {
                  allowArming: false,
                  countTowardCampaignQuota: false,
                  internal: true,
                  onConversationSettled: options?.onConversationSettled,
                  onDispatchOutcome: (outcome) => {
                    receiptReported = true;
                    if (outcome === "not-started") {
                      releaseArmedHandshakeWake(reservation);
                    } else {
                      settleArmedHandshakeWake(reservation);
                    }
                  },
                },
              );
            } finally {
              // No receipt means an exceptional/unknown path, never safe retry.
              if (!receiptReported) settleArmedHandshakeWake(reservation);
            }
          } else if (reservation) {
            releaseArmedHandshakeWake(reservation);
          }
        }
      }
    },
    [
      addMessage,
      updateAssistantMessage,
      setAssistantDelivery,
      setStreaming,
      setArmedMandate,
      consumeCampaignAdviceRound,
    ],
  );
  sendRef.current = send;

  const stop = useCallback(() => {
    cancelActiveTurn();
    // Stop also disarms (Codex P2): clicking stop must cancel armed autonomy so
    // the next assistant action can't keep auto-sending under the old mandate —
    // mirroring the typed "stopp" path above. It ends a running mission too:
    // earlier turns lose their consent, so nothing more acts until the user
    // asks again.
    revokeOpenClawBuildConsent();
  }, [cancelActiveTurn]);

  const clearConversation = useCallback(() => {
    cancelActiveTurn();
    clearMessages();
    // Clearing the conversation must also disarm autonomy (Bugbot): an armed
    // mandate that survived a reset could let a later assistant action auto-send
    // when the user believed autonomy was cleared.
    setArmedMandate(null);
  }, [cancelActiveTurn, clearMessages, setArmedMandate]);

  return { messages, isStreaming, send, stop, clearConversation };
}
