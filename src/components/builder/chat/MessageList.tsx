"use client";

import {
  Conversation,
  ConversationContent,
  ConversationItem,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Sources, SourcesContent, SourcesTrigger, Source } from "@/components/ai-elements/sources";
import { Button } from "@/components/ui/button";
import {
  Plan,
  PlanAction,
  PlanContent,
  PlanDescription,
  PlanFooter,
  PlanHeader,
  PlanTitle,
  PlanTrigger,
} from "@/components/ai-elements/plan";
import { BuildPlanCard } from "@/components/builder/chat/BuildPlanCard";
import {
  CompactToolParts,
  StructuredToolParts,
  getLatestEnvRequirement as getLatestEnvRequirementFromTooling,
  getLatestPendingReply as getLatestPendingReplyFromTooling,
  hasUserMessageAfter as hasUserMessageAfterFromTooling,
  isActionableToolPart,
  buildAgentLogItems as buildAgentLogItemsFromTooling,
  getActiveAgentLogLabel,
} from "@/components/builder/BuilderMessageTooling";
import { openDossiersPanel } from "@/lib/builder/project-env-events";
import {
  F3_CONTINUATION_APPROVE_OPTION,
  F3_CONTINUATION_KIND,
} from "@/lib/gen/stream/f3-continuation";
import { GenerationSummary } from "@/components/builder/chat/GenerationSummary";
import { VersionFeedback } from "@/components/builder/chat/VersionFeedback";
import { Streamdown } from "streamdown";
import { STREAMDOWN_PLAIN_COMPONENTS } from "./message-markdown";
import { GenerationSurface } from "./GenerationSurface";
import { SketchReceiptCard } from "./SketchReceiptCard";
import { sketchEffectControl } from "./SketchEffectSwitch";
import { useSketchReceiptFreshness } from "./sketch-receipt-freshness";
import { readSketchBuildReceipt } from "@/lib/gen/verify/sketch-receipt";
import { readSketchRenderReceipt } from "@/lib/gen/verify/sketch-render-receipt";
import { useFullBuildLog, useFullBuildLogGesture } from "@/lib/builder/full-build-log";
import { isGenerationReviewPart, reconcileCanonicalPreviewParts, type CanonicalGenerationStatus, type GenerationTurnKind } from "./generation-surface-state";
import { code as streamdownCode } from "@streamdown/code";
import { planIsVerifiedReady, toAIElementsFormat } from "@/lib/builder/message-adapter";
import type { MessagePart } from "@/lib/builder/message-adapter";
import {
  getAuditPromptDomain,
  isAuditPromptMessage,
  isAutoRepairPromptMessage,
  isF3KickPromptMessage,
  isKostnadsfriPromptMessage,
  type ChatMessage,
} from "@/lib/builder/types";
import type { EngineVersionLifecycleStage } from "@/lib/db/engine-version-lifecycle";
import { buildUnifiedTimeline } from "@/lib/builder/unified-timeline";
import { hasAgentBuildOrderPart } from "@/lib/openclaw/agent-build-order";
import { customerViewOfFocusPointMessage } from "@/lib/builder/focus-point-prompt";
import { usePreviewVisibleVersion } from "@/lib/builder/preview-visible-version";

/**
 * Så länge väntar «Hur blev resultatet?» på att förhandsvisningen ska visa
 * versionen. Därefter frågar vi ändå, så att ett trasigt bygge kan få svaret
 * «Förhandsgranskning trasig» och scaffold-statistiken inte blir för positiv.
 */
export const VERSION_FEEDBACK_PREVIEW_WAIT_MS = 150_000;
/** Utan förhandsvisning så här länge räknas frågan som visad för versionen. */
const VERSION_FEEDBACK_ABSENT_LATCH_MS = 3_000;
import type { OpenClawMessage as AgentMessage } from "@/lib/openclaw/openclaw-store";
import { SajtagentRow } from "./sajtagent/SajtagentRow";
import { useSajtagent } from "./sajtagent/SajtagentProvider";
import { Bot } from "lucide-react";
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Globe,
  Loader2,
  MessageSquare,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";

interface MessageListProps {
  chatId: string | null;
  versionId?: string | null;
  /** The shown version's `files_revision` (versions list): the sketch receipt card's freshness check (N4). */
  versionFilesRevision?: string | null;
  canonicalVersionStatus?: CanonicalGenerationStatus | null;
  /** The active version's live preview is on screen (preview lifecycle `live`). */
  previewVisible?: boolean;
  /** The shown version is the chat's newest: only then may the receipt's effect switches edit it. */
  activeVersionIsLatest?: boolean;
  messages?: Array<ChatMessage>;
  showStructuredParts?: boolean;
  onQuickReply?: (text: string, options?: { planMode?: boolean }) => Promise<void> | void;
  onApproveBuildPlan?: (plan: Record<string, unknown>) => Promise<void> | void;
  quickReplyDisabled?: boolean;
  /**
   * F2 vs F3 lifecycle gate. Forwarded to plan / tooling cards so their
   * env / integrations buttons are hidden during F2, and used to gate
   * the env-requirement auto-open side effect.
   */
  lifecycleStage?: EngineVersionLifecycleStage | null;
  /**
   * True while a generation stream is running in this session. Gates the F3
   * auto-continue: a marker may only auto-approve after a stream has actually
   * run here (bugbot high på #460 — staged history hydration must never read
   * as "live" and burn credits on an unconfirmed integrations retry).
   */
  isStreaming?: boolean;
  /**
   * Sajtagentens rader i samma tidslinje (plan 2026-10-22 «En chatt»).
   * Förankras vid builderns meddelanden via `anchorBuilderMessageId`.
   */
  agentMessages?: AgentMessage[];
  /** True while the agent's latest assistant row is still streaming. */
  agentStreaming?: boolean;
  onOpenBuildLog?: (messageId: string) => void;
}

const NO_AGENT_MESSAGES: AgentMessage[] = [];

function hasGenerationContent(text: string): boolean {
  if (!text) return false;
  return text.includes('file="') || text.includes("```");
}

/**
 * First assistant row that actually emitted code. A leading motfråga or plan
 * without file/fence blocks must not consume `initial`.
 */
function resolveGenerationTurnKind(
  messages: Array<Pick<ChatMessage, "role" | "content" | "uiParts">>,
  messageIndex: number,
): GenerationTurnKind {
  const previous = messageIndex > 0 ? messages[messageIndex - 1] : undefined;
  if (previous && isAutoRepairPromptMessage(previous)) return "repair";
  const current = messages[messageIndex];
  if (!current || current.role !== "assistant") return "followup";
  if (!hasGenerationContent(current.content)) return "followup";
  for (let index = 0; index < messageIndex; index += 1) {
    const candidate = messages[index];
    if (candidate.role === "assistant" && hasGenerationContent(candidate.content)) {
      return "followup";
    }
  }
  return "initial";
}

const MessageListComponent = ({
  chatId,
  versionId = null,
  versionFilesRevision = null,
  canonicalVersionStatus = null,
  previewVisible = false,
  activeVersionIsLatest = false,
  messages: externalMessages = [],
  showStructuredParts = false,
  onQuickReply,
  onApproveBuildPlan,
  quickReplyDisabled = false,
  lifecycleStage = null,
  isStreaming = false,
  agentMessages: agentMessagesProp,
  agentStreaming: agentStreamingProp,
  onOpenBuildLog,
}: MessageListProps) => {
  // Utan props läses Sajtagenten från providern (buildern); utan provider
  // (tester, andra ytor) finns inga agentrader alls.
  const sajtagent = useSajtagent();
  // Model reasoning, the internal work log and the builder's own run orders
  // need the full log: an admin who switched it on with the hidden gesture
  // (H29). Everyone else gets a short Swedish summary in "Visa detaljer".
  const showInternalDetails = useFullBuildLog();
  const fullLogGesture = useFullBuildLogGesture();
  // «Hur blev resultatet?» väntar på att förhandsvisningen visar just den här
  // versionen (riggen 2026-11-11: frågan kom 85 s innan sajten syntes), men
  // uteblir aldrig: utan förhandsvisning (stängd, ingen post för chatten)
  // frågar vi direkt, och efter VERSION_FEEDBACK_PREVIEW_WAIT_MS ändå
  // (startar för länge, fel eller annan version).
  const previewEntry = usePreviewVisibleVersion();
  const previewForThisChat = Boolean(chatId && previewEntry?.chatId === chatId);
  const previewShowsVersion = Boolean(
    previewForThisChat && previewEntry?.state === "showing" && previewEntry.versionId === versionId,
  );
  const feedbackWaitKey = chatId && versionId ? `${chatId}:${versionId}` : null;
  const waitingForPreview = Boolean(feedbackWaitKey && previewForThisChat && !previewShowsVersion);
  const [feedbackWaitExpiredFor, setFeedbackWaitExpiredFor] = useState<string | null>(null);
  useEffect(() => {
    if (!waitingForPreview || !feedbackWaitKey) return;
    const timer = setTimeout(
      () => setFeedbackWaitExpiredFor(feedbackWaitKey),
      VERSION_FEEDBACK_PREVIEW_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [waitingForPreview, feedbackWaitKey]);
  // När frågan väl har visats för en version försvinner den aldrig igen för
  // samma version (granskningen av #1747): en omstart av förhandsvisningen
  // får inte ta bort en kommentar under skrivning eller nollställa ett svar.
  const [feedbackLatchedFor, setFeedbackLatchedFor] = useState<string | null>(null);
  if (previewShowsVersion && feedbackWaitKey && feedbackLatchedFor !== feedbackWaitKey) {
    setFeedbackLatchedFor(feedbackWaitKey);
  }
  // Frånvaro låses först när den har varat en stund, så att ögonblicket
  // innan förhandsvisningen hinner skriva «startar» inte låser frågan.
  useEffect(() => {
    if (previewForThisChat || !feedbackWaitKey) return;
    const timer = setTimeout(
      () => setFeedbackLatchedFor(feedbackWaitKey),
      VERSION_FEEDBACK_ABSENT_LATCH_MS,
    );
    return () => clearTimeout(timer);
  }, [previewForThisChat, feedbackWaitKey]);
  const feedbackLatched =
    feedbackWaitKey !== null &&
    (feedbackLatchedFor === feedbackWaitKey || feedbackWaitExpiredFor === feedbackWaitKey);
  const feedbackReady = previewShowsVersion || !previewForThisChat || feedbackLatched;
  const agentMessages = agentMessagesProp ?? sajtagent?.messages ?? NO_AGENT_MESSAGES;
  const agentStreaming = agentStreamingProp ?? sajtagent?.isStreaming ?? false;
  // Hälsningen väntar på att sparad historik lästs in: annars blinkar den till
  // i en chatt där agenten redan har pratat, och byts sedan mot samtalet.
  const showAgentIntro = Boolean(
    chatId && sajtagent?.available && sajtagent.historyReady !== false && agentMessages.length === 0,
  );
  const isIntegrations = lifecycleStage === "integrations";
  const messages = useMemo(() => externalMessages.map(toAIElementsFormat), [externalMessages]);
  const timeline = useMemo(
    () => buildUnifiedTimeline(externalMessages, agentMessages),
    [externalMessages, agentMessages],
  );
  const streamingAgentMessageId = useMemo(() => {
    if (!agentStreaming) return null;
    for (let index = agentMessages.length - 1; index >= 0; index -= 1) {
      if (agentMessages[index].role === "assistant") return agentMessages[index].id;
    }
    return null;
  }, [agentMessages, agentStreaming]);
  const [pendingQuickReplyKey, setPendingQuickReplyKey] = useState<string | null>(null);
  // Owner beslut 2026-07-09: "Svar krävs för att fortsätta" ska ALDRIG vara
  // en blockerande dialog-overlay. Frågan renderas i stället inline i chatten
  // (samma mönster som F3-continuation nedan) och `pendingReplyBlockRef`
  // låter den flytande ankarknappen scrolla dit i stället för att öppna en
  // overlay. `firstPendingOptionRef` flyttar tangentbordsfokus till första
  // svarsalternativet när en NY fråga landar — tillgänglighetsersättning för
  // dialogens borttagna fokus-fälla.
  const pendingReplyBlockRef = useRef<HTMLDivElement | null>(null);
  const firstPendingOptionRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedPendingKeyRef = useRef<string | null>(null);
  const lastAutoOpenedEnvRequirementRef = useRef<string | null>(null);
  // Auto-continue plumbing for the F3-continuation marker (owner never wants
  // the "Svar krävs"-popup): any marker present in the FIRST non-empty
  // messages load is treated as reloaded history (never auto-fired); markers
  // that arrive LIVE after that auto-approve exactly once. The snapshot is
  // taken on the first non-empty load — not on mount — because the builder
  // fetches chat history asynchronously, so at mount `messages` is usually
  // still empty and a mount-time snapshot would misread reloaded history as
  // live. `undefined` = history snapshot not yet taken.
  const f3MountKeyRef = useRef<string | null | undefined>(undefined);
  const autoFiredF3KeyRef = useRef<string | null>(null);
  const [f3AutoContinueKey, setF3AutoContinueKey] = useState<string | null>(null);
  // Strong "live" signal (bugbot high på #460): staged hydration (cached
  // messages first, canonical server history — incl. an old marker — a beat
  // later) is indistinguishable from a live append by list shape alone. A
  // marker may therefore only auto-approve after a generation stream has
  // actually RUN in this session for this chat; reloads never stream before
  // the history lands, so late-hydrated old markers fall back to the inline
  // quick-replies instead of silently burning credits.
  const hasStreamedThisSessionRef = useRef(false);
  // Set when a generation stream ends on this chat (non-foreign). Consumed when
  // a NEW F3 marker arms the live gate — covers hydration lag where the marker
  // lands one tick after `isStreaming` clears (bugbot on A#2).
  const lastGenerationStreamEndRef = useRef(false);

  // Chat switch without remount: reset the auto-continue bookkeeping so a
  // marker in the NEXT chat's freshly loaded history is re-snapshotted as
  // history (and never mistaken for a live marker from the previous chat).
  //
  // Message restore is gated on `isAnyStreaming` (see usePersistedChatMessages),
  // so switching chats MID-STREAM keeps the PREVIOUS chat's streaming messages
  // mounted until that stream ends — meaning `isStreaming` here can still
  // describe the OLD chat for several renders after `chatId` flips. The old
  // `hasStreamedThisSessionRef.current = isStreaming` seeded the new chat's
  // "live" signal with that leftover `true`, letting a reloaded marker in the
  // new chat auto-fire and burn credits in the wrong chat. Fix: reset the
  // signal to `false` on switch, and — when a stream is still running at switch
  // time (it belongs to the previous chat) — defer crediting ANY stream to the
  // new chat until that foreign stream clears. `hasStreamedThisSessionRef` is
  // then armed below only once we are settled on this chat, so the per-render
  // `if (isStreaming)` can no longer re-arm it off the leaking foreign stream.
  const f3ChatIdRef = useRef(chatId);
  const f3AwaitingStreamSettleRef = useRef(false);
  const prevIsStreamingRef = useRef(isStreaming);
  if (f3ChatIdRef.current !== chatId) {
    f3ChatIdRef.current = chatId;
    f3MountKeyRef.current = undefined;
    autoFiredF3KeyRef.current = null;
    hasStreamedThisSessionRef.current = false;
    lastGenerationStreamEndRef.current = false;
    f3AwaitingStreamSettleRef.current = isStreaming;
    prevIsStreamingRef.current = isStreaming;
  }

  const sendQuickReply = useCallback(
    async (
      messageId: string,
      optionIndex: number,
      text: string,
      options?: { planMode?: boolean },
    ) => {
      if (!onQuickReply) return false;
      const key = `${messageId}:${optionIndex}:${text}`;
      setPendingQuickReplyKey(key);
      try {
        await onQuickReply(text, options);
        return true;
      } catch (error) {
        console.error("Quick reply failed:", error);
        return false;
      } finally {
        setPendingQuickReplyKey((current) => (current === key ? null : current));
      }
    },
    [onQuickReply],
  );

  const pendingReply = useMemo(
    () => getLatestPendingReplyFromTooling(messages),
    [messages],
  );

  const tryArmF3LiveStreamGate = useCallback(
    (
      pending: ReturnType<typeof getLatestPendingReplyFromTooling> | null | undefined,
    ) => {
      const mountKey = f3MountKeyRef.current;
      if (!pending || pending.kind !== F3_CONTINUATION_KIND) return;
      if (mountKey === undefined || pending.key === mountKey) return;
      const parentVersionId = pending.parentVersionId?.trim() || null;
      const activeVersionId = versionId?.trim() || null;
      // Stale hydration after an unrelated follow-up: marker belongs to an older
      // design version than the one now active in the builder.
      if (parentVersionId && activeVersionId && parentVersionId !== activeVersionId) {
        return;
      }
      hasStreamedThisSessionRef.current = true;
      lastGenerationStreamEndRef.current = false;
    },
    [versionId],
  );

  // Arm the F3 "live stream" gate when a generation stream ENDS (with or without
  // the marker in the same render — hydration may lag). The live-vs-stale
  // discriminator is the MARKER itself (kind + key-not-at-mount +
  // parentVersionId === active version), NOT the prop `lifecycleStage`: a real
  // F3-continuation marker is only ever emitted by a tool-only/empty round that
  // creates NO new engine version, so `deployReadiness.lifecycleStage` stays
  // "design". Gating this on "integrations" therefore made live auto-continue
  // dead in prod (the gate could never be satisfied for an actual marker).
  useEffect(() => {
    if (f3AwaitingStreamSettleRef.current) {
      prevIsStreamingRef.current = isStreaming;
      // Foreign stream from the previous chat ended — never arm the new chat
      // off that transition (cross-chat credit-burn regression).
      if (!isStreaming) {
        f3AwaitingStreamSettleRef.current = false;
      }
      return;
    }
    const wasStreaming = prevIsStreamingRef.current;
    prevIsStreamingRef.current = isStreaming;
    if (!wasStreaming && isStreaming) {
      // A fresh stream started: close the previous stream-end window so a marker
      // can only ever be credited to THIS stream's end (avoids a sticky ref
      // arming an unrelated marker that hydrates much later).
      lastGenerationStreamEndRef.current = false;
    }
    if (wasStreaming && !isStreaming) {
      lastGenerationStreamEndRef.current = true;
      tryArmF3LiveStreamGate(getLatestPendingReplyFromTooling(messages));
    }
  }, [isStreaming, messages, tryArmF3LiveStreamGate]);

  // Marker arrived after stream-end (server restore / staged hydration beat).
  useEffect(() => {
    if (f3AwaitingStreamSettleRef.current) return;
    if (!lastGenerationStreamEndRef.current) return;
    tryArmF3LiveStreamGate(pendingReply);
  }, [pendingReply, tryArmF3LiveStreamGate]);

  const latestEnvRequirement = useMemo(
    () => getLatestEnvRequirementFromTooling(messages),
    [messages],
  );

  const lastGenMessageIndex = useMemo(() => {
    let last = -1;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== "assistant") continue;
      const text = m.parts
        .filter((p): p is Extract<MessagePart, { type: "text" }> => p.type === "text")
        .map((p) => p.text)
        .join("");
      if (hasGenerationContent(text)) last = i;
    }
    return last;
  }, [messages]);

  const isF3Continuation = pendingReply?.kind === F3_CONTINUATION_KIND;

  // A11y: when a NEW pending question arrives (key change), move keyboard
  // focus to its first option button — once per question, so focus is never
  // re-stolen mid-typing on later re-renders. F3-continuation is excluded
  // (it auto-continues or renders calm inline replies).
  useEffect(() => {
    const key = pendingReply?.key ?? null;
    if (!key || isF3Continuation) {
      if (!key) lastFocusedPendingKeyRef.current = null;
      return;
    }
    if (lastFocusedPendingKeyRef.current === key) return;
    lastFocusedPendingKeyRef.current = key;
    firstPendingOptionRef.current?.focus();
  }, [pendingReply?.key, isF3Continuation]);

  // F3-continuation auto-approve (owner never wants the popup). A marker that
  // arrives LIVE (its key was not present at mount) auto-sends the approve
  // quick-reply exactly once; a marker already present at mount is reloaded
  // history and is left to the inline quick-replies. The server loop-breaker
  // caps repeats: round-3 closes terminally without a new marker, so at most
  // one auto-retry + one auto-loop-retry can fire.
  // NOTE: auto-approve consumes credits for the retry round — that is the
  // owner's explicit choice (see .cursor/plans/env-mock-dossier-flow).
  useEffect(() => {
    if (f3MountKeyRef.current === undefined) {
      // Take the history snapshot on the FIRST NON-EMPTY messages load (the
      // builder streams history in async — at mount the list is usually
      // empty). Whatever F3 marker exists in that first load is reloaded
      // history and must never be auto-fired.
      if (messages.length === 0) return;
      f3MountKeyRef.current =
        pendingReply?.kind === F3_CONTINUATION_KIND ? pendingReply.key : null;
    }
    if (!pendingReply || pendingReply.kind !== F3_CONTINUATION_KIND) return;
    const key = pendingReply.key;
    if (key === f3MountKeyRef.current) return; // reloaded marker → inline quick-replies
    // No stream has run in this session → the marker came from (possibly
    // staged) history hydration, not a live F3 round. Never auto-fire
    // (bugbot high på #460); the inline quick-replies render instead.
    if (!hasStreamedThisSessionRef.current) return;
    if (autoFiredF3KeyRef.current === key) return; // already auto-approved this marker
    if (!onQuickReply || quickReplyDisabled) return;
    autoFiredF3KeyRef.current = key;
    setF3AutoContinueKey(key);
    const approveIndex = Math.max(
      0,
      pendingReply.options.indexOf(F3_CONTINUATION_APPROVE_OPTION),
    );
    void sendQuickReply(
      pendingReply.messageId,
      approveIndex,
      F3_CONTINUATION_APPROVE_OPTION,
      { planMode: false },
    ).then(() => {
      // The auto-send has settled (VADE på PR #460). On success the
      // continuation stream has closed or produced a NEW marker (different
      // key), so clearing this key is a visual no-op. On failure — rejected
      // send OR a send that resolved without new content — this SAME marker
      // is still the latest pending reply: clearing the optimistic key drops
      // the perpetual spinner and lets the inline quick-replies render so the
      // user can continue manually. `autoFiredF3KeyRef` stays set on purpose:
      // no automatic retry loop. The `current === key`-guard avoids clobbering
      // a newer marker's spinner if the next F3 round already started.
      setF3AutoContinueKey((current) => (current === key ? null : current));
    });
  }, [messages, pendingReply, onQuickReply, quickReplyDisabled, sendQuickReply]);

  useEffect(() => {
    const requirement = latestEnvRequirement;
    if (!requirement) {
      lastAutoOpenedEnvRequirementRef.current = null;
      return;
    }
    // Byggblock-popovern är enda env-ytan (2026-07-22). Auto-öppning hålls
    // kvar till F3 så F2-chatten förblir tyst om env (env-flow-f2-mute).
    if (!isIntegrations) return;
    if (lastAutoOpenedEnvRequirementRef.current === requirement.key) return;
    lastAutoOpenedEnvRequirementRef.current = requirement.key;
    openDossiersPanel(requirement.envKeys);
  }, [latestEnvRequirement, isIntegrations]);

  const handlePendingReplyClick = async (option: string, optionIndex: number) => {
    if (!pendingReply) return;
    await sendQuickReply(pendingReply.messageId, optionIndex, option, {
      planMode: pendingReply.planMode,
    });
  };

  if (!chatId && messages.length === 0 && agentMessages.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full flex-col items-center justify-center">
        <MessageSquare className="mb-3 h-10 w-10" />
        <p className="text-sm" suppressHydrationWarning>Ingen chatt vald ännu</p>
      </div>
    );
  }

  if (messages.length === 0 && agentMessages.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full flex-col items-center justify-center">
        <MessageSquare className="mb-3 h-10 w-10" />
        <p className="text-sm" suppressHydrationWarning>Inga meddelanden ännu</p>
      </div>
    );
  }

  return (
    <>
      {/* key={chatId}: remount the scroller per chat so anchor/scroll offset
          from the previous chat never leaks into the next one (messages can be
          swapped in place on chat switch without an empty intermediate state). */}
      <Conversation key={chatId ?? "no-chat"} className="h-full">
        {/* pb-16 = scrollknappens yta (36 px + bottom-4) plus luft: den sista
            raden (kvittot) hamnar ovanför knappen i stället för under den,
            även när scrollern står en hårsmån från slutet (rigg § 11, 390 px). */}
        <ConversationContent className="pb-16">
          {timeline.map((entry) => {
          if (entry.kind === "agent") {
            const agentMessage = entry.message;
            return (
              <ConversationItem
                key={`agent-${agentMessage.id}`}
                messageId={`agent-${agentMessage.id}`}
                scrollAnchor={agentMessage.role === "user"}
              >
                <SajtagentRow
                  msg={agentMessage}
                  streaming={agentMessage.id === streamingAgentMessageId}
                />
              </ConversationItem>
            );
          }
          const messageIndex = entry.index;
          const message = messages[messageIndex];
          const reasoningPart = message.parts.find(
            (p): p is Extract<MessagePart, { type: "reasoning" }> => p.type === "reasoning",
          );
          const textParts = message.parts.filter(
            (p): p is Extract<MessagePart, { type: "text" }> => p.type === "text",
          );
          const rawToolParts = message.parts.filter(
            (p): p is Extract<MessagePart, { type: "tool" }> => p.type === "tool",
          );
          const hasUserAfterCurrentMessage = hasUserMessageAfterFromTooling(messages, messageIndex);
          const toolParts = reconcileCanonicalPreviewParts(rawToolParts, {
            chatId,
            versionId,
            messageId: message.id,
            isStreaming: Boolean(message.isStreaming || isStreaming),
            isCurrentTurn: !hasUserAfterCurrentMessage && !messages.slice(messageIndex + 1).some((next) => next.role === "assistant"),
            canonical: canonicalVersionStatus,
            // «Visar version N» counts too: the session stays pending while the check runs (fynd 9).
            previewVisible: previewVisible || previewShowsVersion,
          });
          // Approval starts codegen, so it must fail closed on the same canonical
          // awaiting-input assessment as the inline reply UI. BuildPlanCard
          // normalizes raw blockers for display and must not be asked to infer
          // whether the server is still waiting. Historical plans also stay
          // visible, but never regain an approval callback after a later user turn.
          const approveBuildPlanForMessage =
            !pendingReply && !hasUserAfterCurrentMessage ? onApproveBuildPlan : undefined;
          const compactToolParts = showStructuredParts
            ? []
            : toolParts.filter((part) => isActionableToolPart(part.tool) || isGenerationReviewPart(part));
          const reviewToolParts = compactToolParts.filter(isGenerationReviewPart);
          const actionToolParts = compactToolParts.filter((part) => !isGenerationReviewPart(part));
          const renderCompactTools = (parts: typeof compactToolParts) => parts.length > 0 ? (
            <CompactToolParts
              messageId={message.id}
              toolParts={parts}
              pendingReply={pendingReply}
              hasUserAfterCurrentMessage={hasUserAfterCurrentMessage}
              pendingQuickReplyKey={pendingQuickReplyKey}
              onQuickReply={sendQuickReply}
              quickReplyDisabled={quickReplyDisabled}
              lifecycleStage={lifecycleStage}
            />
          ) : null;
          const agentLogItems = showStructuredParts ? [] : buildAgentLogItemsFromTooling(toolParts);
          const measuredActiveAgentLogLabel = showStructuredParts || hasUserAfterCurrentMessage
            ? null
            : getActiveAgentLogLabel(toolParts, {
                includePipelineProgress: Boolean(message.isStreaming),
              });
          const latestFailedAgentLogLabel = message.isStreaming
            ? [...agentLogItems].reverse().find((item) => item.failed)?.label ?? null
            : null;
          const activeAgentLogLabel =
            measuredActiveAgentLogLabel ?? latestFailedAgentLogLabel;
          const currentTurnIsActive =
            !hasUserAfterCurrentMessage &&
            Boolean(message.isStreaming || activeAgentLogLabel);
          const planParts = message.parts.filter(
            (p): p is Extract<MessagePart, { type: "plan" }> => p.type === "plan",
          );
          const sourcesParts = showStructuredParts
            ? message.parts.filter(
                (p): p is Extract<MessagePart, { type: "sources" }> => p.type === "sources",
              )
            : [];
          const sourceParts = showStructuredParts
            ? message.parts.filter(
                (p): p is Extract<MessagePart, { type: "source" }> => p.type === "source",
              )
            : [];

          const textContent = textParts.map((p) => p.text).join("");
          const sources = showStructuredParts
            ? dedupeSources([
                ...sourcesParts.flatMap((part) => part.sources),
                ...sourceParts.map((part) => part.source),
              ])
            : [];
          const hasStructuredParts =
            showStructuredParts &&
            (toolParts.length > 0 || planParts.length > 0 || sources.length > 0);
          const hasVisibleTooling = toolParts.length > 0;
          const rawMessage = externalMessages[messageIndex];
          // The assistant row has no repair flag of its own. The previous raw
          // user row already carries `prompt-source` / `AUTO-FIX REQUEST` via
          // isAutoRepairPromptMessage — reuse that instead of a second classifier.
          const turnKind = resolveGenerationTurnKind(externalMessages, messageIndex);
          // Auto-repair prompts are a real "user" turn in the DB (see
          // isAutoRepairPromptMessage) but must never look like something the
          // user typed (Spår 03 Steg 4) — render them as a collapsed system
          // row instead of a user bubble.
          const isAutoRepairPrompt = Boolean(rawMessage && isAutoRepairPromptMessage(rawMessage));
          const isF3KickPrompt = Boolean(rawMessage && isF3KickPromptMessage(rawMessage));
          const isAuditPrompt = Boolean(rawMessage && isAuditPromptMessage(rawMessage));
          const isKostnadsfriPrompt = Boolean(rawMessage && isKostnadsfriPromptMessage(rawMessage));
          // Prompten Sajtagenten skrev till byggmotorn: kunden skrev frågan
          // ovanför, inte den här texten, så den får ingen användarbubbla.
          const isAgentBuildOrder = Boolean(
            rawMessage && rawMessage.role === "user" && hasAgentBuildOrderPart(rawMessage.uiParts),
          );
          const isSyntheticSystemPrompt =
            isAutoRepairPrompt || isF3KickPrompt || isAuditPrompt || isKostnadsfriPrompt || isAgentBuildOrder;
          const isRepairInProgress = Boolean(messages[messageIndex + 1]?.isStreaming);
          // L4 PR G: only a version built from a confirmed sketch carries a receipt.
          const sketchReceipt = message.role === "assistant" && !message.isStreaming
            ? readSketchBuildReceipt(rawMessage?.uiParts)
            : null;
          // An automatic repair checks the same build again on its own message, before the customer's
          // next turn (its own prompt row is an auto-repair row): this one is then the older files'.
          // A new build after the customer's next turn is not a repair.
          // Searched only for a message with a receipt (N8 on #2263).
          let sketchReceiptSuperseded = false;
          if (sketchReceipt) {
            for (let laterIndex = messageIndex + 1; laterIndex < externalMessages.length; laterIndex++) {
              const later = externalMessages[laterIndex];
              if (later.role === "user" && !isAutoRepairPromptMessage(later)) break;
              if (later.role !== "assistant") continue;
              const next = readSketchBuildReceipt(later.uiParts);
              if (next?.preparation.id === sketchReceipt.preparation.id && next.preparation.revision === sketchReceipt.preparation.revision) {
                sketchReceiptSuperseded = true;
                break;
              }
            }
          }

          return (
            <ConversationItem
              key={message.id}
              messageId={message.id}
              scrollAnchor={message.role === "user"}
              liveScrollAnchor={
                message.role === "user" && isStreaming && !hasUserAfterCurrentMessage
              }
            >
              <Message from={isSyntheticSystemPrompt ? "system" : message.role}>
              <MessageContent className={message.role === "assistant" && !showStructuredParts ? "w-full max-w-full" : undefined}>
                {showStructuredParts && message.role === "assistant" && reasoningPart && (
                  <Reasoning isStreaming={Boolean(message.isStreaming && !textContent)}>
                    <ReasoningTrigger />
                    <ReasoningContent>
                      {/* OpenAI:s reasoning-summary kommer som markdown
                          (**rubriker**, stycken) och Anthropics thinking har
                          styckebrytningar — rå text kollapsade båda till en
                          klump med synliga asterisker. */}
                      <Streamdown
                        components={STREAMDOWN_PLAIN_COMPONENTS}
                        isAnimating={Boolean(message.isStreaming && !textContent)}
                      >
                        {reasoningPart.reasoning}
                      </Streamdown>
                    </ReasoningContent>
                  </Reasoning>
                )}

                {showStructuredParts &&
                  message.role === "assistant" && (
                    <StructuredToolParts
                      messageId={message.id}
                      toolParts={toolParts}
                      pendingReply={pendingReply}
                      hasUserAfterCurrentMessage={hasUserAfterCurrentMessage}
                      pendingQuickReplyKey={pendingQuickReplyKey}
                      onQuickReply={async (messageId, optionIndex, option, options) =>
                        sendQuickReply(messageId, optionIndex, option, options)
                      }
                      quickReplyDisabled={quickReplyDisabled}
                    />
                  )}

                {showStructuredParts &&
                  message.role === "assistant" &&
                  planParts.map((part, index) => (
                    <Plan
                      key={`${message.id}-plan-${index}`}
                      isStreaming={Boolean(part.isStreaming || message.isStreaming)}
                      defaultOpen
                    >
                      <PlanHeader>
                        <div className="space-y-1">
                          <PlanTitle>{part.plan.title}</PlanTitle>
                          {part.plan.description && (
                            <PlanDescription>{part.plan.description}</PlanDescription>
                          )}
                        </div>
                        <PlanAction>
                          <PlanTrigger />
                        </PlanAction>
                      </PlanHeader>
                      <PlanContent>
                        {part.plan.content && (
                          <p className="text-muted-foreground text-sm whitespace-pre-wrap">
                            {part.plan.content}
                          </p>
                        )}
                        <BuildPlanCard
                          rawPlan={part.plan.raw}
                          onApproveBuild={
                            planIsVerifiedReady(part.plan)
                              ? approveBuildPlanForMessage
                              : undefined
                          }
                          approveDisabled={quickReplyDisabled}
                          lifecycleStage={lifecycleStage}
                        />
                      </PlanContent>
                      {part.plan.actions && part.plan.actions.length > 0 && (
                        <PlanFooter>
                          <div className="text-muted-foreground mb-2 text-xs font-medium uppercase">
                            Planens steg
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {part.plan.actions.map((action) => (
                              <span
                                key={action}
                                className="border-border text-muted-foreground rounded-full border px-2 py-1 text-xs"
                              >
                                {action}
                              </span>
                            ))}
                          </div>
                        </PlanFooter>
                      )}
                    </Plan>
                  ))}

                {message.role === "assistant" ? (
                  !showStructuredParts ? (
                    <>
                    <GenerationSurface
                      content={textContent}
                      reasoning={reasoningPart?.reasoning}
                      isStreaming={Boolean(message.isStreaming)}
                      isActive={currentTurnIsActive}
                      activeLabel={activeAgentLogLabel}
                      awaitingReply={pendingReply?.messageId === message.id && f3AutoContinueKey !== pendingReply.key}
                      items={agentLogItems}
                      toolParts={toolParts}
                      reviews={renderCompactTools(reviewToolParts)}
                      actions={renderCompactTools(actionToolParts)}
                      turnKind={turnKind}
                      showInternalDetails={showInternalDetails}
                      onDetailsPress={fullLogGesture}
                      onOpenBuildLog={onOpenBuildLog ? () => onOpenBuildLog(message.id) : undefined}
                    />
                    {planParts.map((part, index) => (
                      <BuildPlanCard
                        key={`${message.id}-plan-card-${index}`}
                        rawPlan={part.plan.raw}
                        onApproveBuild={
                          planIsVerifiedReady(part.plan)
                            ? approveBuildPlanForMessage
                            : undefined
                        }
                        approveDisabled={quickReplyDisabled}
                        lifecycleStage={lifecycleStage}
                      />
                    ))}
                    </>
                  ) : textContent ? (
                    hasGenerationContent(textContent) ? (
                      <GenerationSummary content={textContent} isStreaming={Boolean(message.isStreaming)} />
                    ) : (
                      <MessageResponse>
                        <Streamdown
                          plugins={{ code: streamdownCode }}
                          components={STREAMDOWN_PLAIN_COMPONENTS}
                          isAnimating={Boolean(message.isStreaming)}
                          caret={message.isStreaming ? "block" : undefined}
                        >
                          {textContent}
                        </Streamdown>
                      </MessageResponse>
                    )
                  ) : message.isStreaming && !reasoningPart && !hasStructuredParts && !hasVisibleTooling ? (
                    <span className="text-muted-foreground text-sm">Startar bygget…</span>
                  ) : null
                ) : isAutoRepairPrompt ? (
                  <AutoRepairMessageRow
                    content={textContent}
                    isInProgress={isRepairInProgress}
                    showContent={showInternalDetails}
                  />
                ) : isF3KickPrompt ? (
                  <F3KickMessageRow content={textContent} showContent={showInternalDetails} />
                ) : isAuditPrompt ? (
                  <HandoffPromptMessageRow
                    content={textContent}
                    label={auditHandoffLabel(rawMessage ? getAuditPromptDomain(rawMessage) : null)}
                    icon={Globe}
                  />
                ) : isKostnadsfriPrompt ? (
                  <HandoffPromptMessageRow
                    content={textContent}
                    label="Byggunderlag från era svar"
                    icon={ClipboardList}
                  />
                ) : isAgentBuildOrder ? (
                  // En körorder: kunden ser att Alina beställde ett bygge,
                  // ordertexten finns i den fulla loggen.
                  <HandoffPromptMessageRow
                    content={textContent}
                    label="Alinas byggorder"
                    icon={Bot}
                    showContent={showInternalDetails}
                  />
                ) : (
                  <UserMessage content={textContent} showInternalDetails={showInternalDetails} />
                )}

                {sketchReceipt ? <ShownVersionSketchReceipt receipt={sketchReceipt} superseded={sketchReceiptSuperseded}
                  shown={{ chatId, versionId, filesRevision: versionFilesRevision }}
                  // Leverans 4 §5 B: what the browser saw on the built site, from the same message.
                  rendered={readSketchRenderReceipt(rawMessage?.uiParts)}
                  // PR H2: switches only on the newest build's receipt while the chat's newest version is shown.
                  renderEffectControl={chatId && versionId && activeVersionIsLatest && messageIndex === lastGenMessageIndex
                    ? sketchEffectControl({ chatId, versionId, receipt: sketchReceipt, disabled: isStreaming || quickReplyDisabled })
                    : undefined} /> : null}

                {showStructuredParts && message.role === "assistant" && sources.length > 0 && (
                  <Sources>
                    <SourcesTrigger count={sources.length} />
                    <SourcesContent>
                      {sources.map((source) => (
                        <Source
                          key={source.url}
                          href={source.url}
                          title={source.title ?? source.url}
                        />
                      ))}
                    </SourcesContent>
                  </Sources>
                )}

                {chatId &&
                  versionId &&
                  message.role === "assistant" &&
                  messageIndex === lastGenMessageIndex &&
                  !message.isStreaming &&
                  hasGenerationContent(textContent) &&
                  feedbackReady && (
                    <VersionFeedback
                      key={versionId}
                      chatId={chatId}
                      versionId={versionId}
                      className="mt-2 pt-2 border-t border-zinc-700/50"
                    />
                  )}
              </MessageContent>
              </Message>
            </ConversationItem>
          );
          })}

          {/* Sajtagentens hälsning: en mjuk ingång i den gemensamma chatten tills
              det första agentmeddelandet finns. Inte persisterad, inget anrop. */}
          {showAgentIntro ? (
            <ConversationItem messageId="sajtagent-intro">
              <div
                className="border-border bg-card/60 text-muted-foreground mt-2 flex items-start gap-2.5 rounded-lg border border-dashed px-3 py-2.5 text-xs leading-5"
                data-testid="sajtagent-intro"
              >
                <Bot className="text-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>
                  <span className="text-foreground font-medium">Hej, jag är Alina.</span>{" "}
                  Fråga om sajten, be mig granska den eller beskriv en ändring. Jag kan läsa
                  koden, förklara vad som hänt och starta byggen åt dig.
                </p>
              </div>
            </ConversationItem>
          ) : null}

          {/* Owner beslut 2026-07-09: "Svar krävs" ska ALDRIG blockera med en
              dialog-overlay. Frågan renderas som SISTA elementet i
              konversationsflödet (inuti Conversation-scrollen, så den aldrig
              klipps av wrapperns overflow) och en icke-blockerande, flytande
              ankarknapp scrollar hit i stället för att öppna en overlay. */}
          {pendingReply && !isF3Continuation && (
            <ConversationItem messageId={`pending-reply-${pendingReply.key}`}>
            <div
              ref={pendingReplyBlockRef}
              className="mt-2 rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-xs"
              aria-live="polite"
            >
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-200">
                Svar krävs
              </p>
              <p className="text-foreground text-sm font-semibold">{pendingReply.question}</p>
              {pendingReply.options.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {pendingReply.options.map((option, optionIndex) => {
                    const replyKey = `${pendingReply.messageId}:${optionIndex}:${option}`;
                    const isPending = pendingQuickReplyKey === replyKey;
                    const canReply = Boolean(onQuickReply) && !quickReplyDisabled;
                    return (
                      <Button
                        key={replyKey}
                        ref={optionIndex === 0 ? firstPendingOptionRef : undefined}
                        size="sm"
                        variant="secondary"
                        disabled={!canReply || pendingQuickReplyKey !== null}
                        onClick={() => void handlePendingReplyClick(option, optionIndex)}
                      >
                        {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {option}
                      </Button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-muted-foreground mt-2">
                  Svara i chatten för att fortsätta genereringen.
                </p>
              )}
            </div>
            </ConversationItem>
          )}

          {/* F3-continuation: never a dialog. A live marker auto-continues with a
              calm status row; a reloaded marker shows inline quick-replies so the
              user can still choose (no auto-fire on old history). */}
          {pendingReply && isF3Continuation && (
            <ConversationItem messageId={`f3-continuation-${pendingReply.key}`}>
              {f3AutoContinueKey === pendingReply.key ? (
              <div
                className="text-muted-foreground bg-muted/40 mt-2 inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs"
                aria-live="polite"
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Integrationsbygget fortsätter automatiskt…</span>
              </div>
            ) : (
              <div className="border-border bg-card mt-2 rounded-md border p-3 text-xs">
                <p className="text-foreground text-sm font-semibold">{pendingReply.question}</p>
                {pendingReply.options.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {pendingReply.options.map((option, optionIndex) => {
                      const replyKey = `${pendingReply.messageId}:${optionIndex}:${option}`;
                      const isPending = pendingQuickReplyKey === replyKey;
                      const canReply = Boolean(onQuickReply) && !quickReplyDisabled;
                      return (
                        <Button
                          key={replyKey}
                          size="sm"
                          variant="secondary"
                          disabled={!canReply || pendingQuickReplyKey !== null}
                          onClick={() => void handlePendingReplyClick(option, optionIndex)}
                        >
                          {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                          {option}
                        </Button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
              )}
            </ConversationItem>
          )}
        </ConversationContent>
        {/* Riggen 2026-11-11: det breda «Scrolla ned»-pillret mitt i chatten
            täckte kvittotexten. En rund knapp i hörnet täcker mindre. */}
        <ConversationScrollButton className="right-3 left-auto size-9 translate-x-0 px-0">
          <ArrowDown className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">Scrolla ned till senaste meddelande</span>
        </ConversationScrollButton>
      </Conversation>

      {/* Flytande, icke-blockerande ankare: scrollar konversationen till
          frågan (blocket ligger INUTI scroll-containern, så scrollIntoView
          rullar Conversation-viewporten). */}
      {pendingReply && !isF3Continuation && (
        <Button
          type="button"
          variant="outline"
          className="fixed bottom-6 right-6 z-40 border-amber-500/60 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
          onClick={() =>
            pendingReplyBlockRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
          }
        >
          Svar krävs
        </Button>
      )}
    </>
  );
};

export const MessageList = memo(MessageListComponent);

/** The assistant surface owns repair progress; this row only identifies the
 * synthetic instruction, without a second spinner or guessed phase timer. */
/**
 * The receipt card with its freshness against the shown version (N4 on #2263):
 * a hook per card, so it lives outside the message loop.
 */
function ShownVersionSketchReceipt({ receipt, shown, ...card }: Omit<ComponentProps<typeof SketchReceiptCard>, "freshness"> & {
  shown: { chatId: string | null; versionId: string | null; filesRevision: string | null };
}) {
  const freshness = useSketchReceiptFreshness(receipt, shown);
  return <SketchReceiptCard receipt={receipt} freshness={freshness} {...card} />;
}

function AutoRepairMessageRow({
  content,
  isInProgress,
  showContent,
}: {
  content: string;
  isInProgress: boolean;
  showContent: boolean;
}) {
  return (
    <SyntheticSystemPromptRow
      content={content}
      idleLabel={isInProgress ? "Automatisk reparation" : "Automatisk reparation kördes"}
      showContent={showContent}
    />
  );
}

/**
 * F3 auto-kick (M1): same collapsed system-row pattern as auto-repair.
 * The persisted content stays the synthetic prompt for F3-continuation
 * readers; only the visible copy is honest.
 */
function F3KickMessageRow({ content, showContent }: { content: string; showContent: boolean }) {
  return (
    <SyntheticSystemPromptRow
      content={content}
      idleLabel="Integrationsbygge startat utifrån den finaliserade designversionen."
      showContent={showContent}
    />
  );
}

function auditHandoffLabel(domain: string | null): string {
  return domain ? `Audit: ${domain}` : "Audit";
}

/**
 * A handoff row with its prompt one click away. `showContent=false` keeps only
 * the label: the builder's own run orders (H29) are in the full log, while the
 * customer's own material (audit, campaign answers) stays visible to everyone.
 */
function HandoffPromptMessageRow({
  content,
  label,
  icon: Icon,
  showContent = true,
}: {
  content: string;
  label: string;
  icon: LucideIcon;
  showContent?: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <div className="space-y-2">
      <div
        className="text-muted-foreground bg-muted/40 inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs"
        aria-live="polite"
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{label}</span>
      </div>
      {!showContent ? null : isExpanded ? (
        <div className="space-y-2">
          <MessageResponse>
            <Streamdown
              plugins={{ code: streamdownCode }}
              components={STREAMDOWN_PLAIN_COMPONENTS}
            >
              {content}
            </Streamdown>
          </MessageResponse>
          <button
            onClick={() => setIsExpanded(false)}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
          >
            <ChevronUp className="h-3 w-3" />
            Dölj underlaget
          </button>
        </div>
      ) : (
        <button
          onClick={() => setIsExpanded(true)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
        >
          <ChevronDown className="h-3 w-3" />
          Visa underlaget
        </button>
      )}
    </div>
  );
}

/** A machine-written run order: the label for everyone, the prompt in the full log. */
function SyntheticSystemPromptRow({
  content,
  idleLabel,
  showContent,
}: {
  content: string;
  idleLabel: string;
  showContent: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const lineCount = content.split("\n").length;

  return (
    <div className="space-y-2">
      <div
        className="text-muted-foreground bg-muted/40 inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs"
        aria-live="polite"
      >
        <span>{idleLabel}</span>
      </div>
      {!showContent ? null : isExpanded ? (
        <div className="space-y-2">
          <MessageResponse>
            <Streamdown
              plugins={{ code: streamdownCode }}
              components={STREAMDOWN_PLAIN_COMPONENTS}
            >
              {content}
            </Streamdown>
          </MessageResponse>
          <button
            onClick={() => setIsExpanded(false)}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
          >
            <ChevronUp className="h-3 w-3" />
            Dölj underlaget
          </button>
        </div>
      ) : (
        <button
          onClick={() => setIsExpanded(true)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
        >
          <ChevronDown className="h-3 w-3" />
          Visa underlaget ({lineCount} rader)
        </button>
      )}
    </div>
  );
}

/**
 * Kundens egen text. Byggmotorns tillägg om markerade punkter (adresser,
 * selektorer, instruktioner) blir en kort rad; den fulla loggen visar allt.
 */
function UserMessage({ content, showInternalDetails }: { content: string; showInternalDetails: boolean }) {
  const view = showInternalDetails ? { text: content, note: null } : customerViewOfFocusPointMessage(content);
  return (
    <>
      {view.text && <CollapsibleUserMessage content={view.text} />}
      {view.note && (
        <p className="text-muted-foreground mt-1 text-[11px]" data-testid="user-message-focus-note">{view.note}</p>
      )}
    </>
  );
}

/**
 * CollapsibleUserMessage - Truncates long user messages (especially shadcn/ui block prompts)
 * Shows first few lines with expand button for long technical messages.
 */
function CollapsibleUserMessage({ content }: { content: string }) {
  const [isExpanded, setIsExpanded] = useState(false);

  const lineCount = content.split("\n").length;
  const charCount = content.length;

  // Check if this is a long technical message (shadcn block prompt pattern)
  const isTechnicalPrompt = content.includes("---") && content.includes("Registry files");

  // Only collapse if message is long (>500 chars or >10 lines) and contains technical content
  const shouldCollapse = isTechnicalPrompt && (charCount > 500 || lineCount > 10);

  if (!shouldCollapse) {
    // Declutter: a normal user prompt is echoed back only as a compact,
    // lighter bubble (smaller padding + text) so the chat keeps the
    // conversational record without a bulky blue block dominating the panel.
    return (
      <MessageResponse className="px-3 py-1.5 text-xs group-data-[role=user]:bg-brand-blue/85">
        <Streamdown
          plugins={{ code: streamdownCode }}
          components={STREAMDOWN_PLAIN_COMPONENTS}
        >
          {content}
        </Streamdown>
      </MessageResponse>
    );
  }

  // Extract summary line (first line before ---)
  const lines = content.split("\n");
  const summaryEndIndex = lines.findIndex((line) => line.trim() === "---");
  const summaryLines = summaryEndIndex > 0 ? lines.slice(0, summaryEndIndex) : lines.slice(0, 3);
  const summary = summaryLines.join("\n").trim();

  if (isExpanded) {
    return (
      <div className="space-y-2">
        <MessageResponse>
          <Streamdown
            plugins={{ code: streamdownCode }}
            components={STREAMDOWN_PLAIN_COMPONENTS}
          >
            {content}
          </Streamdown>
        </MessageResponse>
        <button
          onClick={() => setIsExpanded(false)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
        >
          <ChevronUp className="h-3 w-3" />
          Dölj detaljer
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <MessageResponse>
        <Streamdown
          plugins={{ code: streamdownCode }}
          components={STREAMDOWN_PLAIN_COMPONENTS}
        >
          {summary}
        </Streamdown>
      </MessageResponse>
      <button
        onClick={() => setIsExpanded(true)}
        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
      >
        <ChevronDown className="h-3 w-3" />
        Visa tekniska instruktioner ({lineCount} rader)
      </button>
    </div>
  );
}

function dedupeSources(sources: Array<{ url: string; title?: string }>) {
  const seen = new Map<string, { url: string; title?: string }>();
  sources.forEach((source) => {
    if (!seen.has(source.url)) {
      seen.set(source.url, source);
    }
  });
  return Array.from(seen.values());
}

