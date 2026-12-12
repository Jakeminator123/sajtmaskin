"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { VideoGenerationPanel } from "@/components/media/video-generation-panel";
import { videoIntentFromProposal, type OpenClawVideoProposal } from "@/lib/openclaw/video-proposal";
import { imageIntentFromProposal, type OpenClawImageProposal } from "@/lib/openclaw/image-proposal";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronRight,
  FileSearch,
  Globe,
  Hammer,
  History,
  Loader2,
  PenLine,
  ShieldCheck,
  ShieldOff,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  applyOpenClawTextFieldAction,
  getOpenClawTextFieldContext,
  isOpenClawSendReady,
  parseOpenClawMessage,
  triggerOpenClawSend,
  type OpenClawAction,
  type OpenClawFillTextFieldAction,
  type OpenClawRequestRepairAction,
  type OpenClawReadFilesAction,
  type OpenClawSearchCodeAction,
  type OpenClawStartBugHuntAction,
  type OpenClawStartBuildAction,
} from "@/lib/openclaw/text-field-actions";
import type { OpenClawSearchComponentsAction } from "@/lib/openclaw/component-search";
import type { OpenClawSearchRegistriesAction } from "@/lib/openclaw/registry-directory-search";
import type { OpenClawWebLookupAction } from "@/lib/openclaw/web-lookup";
import { decideSourcePage, useSourcePageApprovalPending } from "@/components/openclaw/web-lookup-client";
import type { OpenClawViewComponentAction } from "@/lib/openclaw/component-source";
import { getBuilderBridge } from "@/lib/openclaw/builder-bridge";
import { classifyAgentMessage, isAgentLookupTurn, isAgentWebTextTurn } from "@/lib/openclaw/agent-message-kind";
import { resolveAgentBuildOrder, type AgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import {
  describeOpenClawQuickEditOp,
  type OpenClawApplyQuickEditAction,
} from "@/lib/openclaw/quick-edit-action";
import {
  describeQuickEditHardError,
  quickEditChatFiles,
  QUICK_EDIT_PREVIEW_WARNING,
  AGENT_QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE,
} from "@/lib/builder/engine-files-patch";
import { recordQuickEditReceipt } from "@/lib/openclaw/agent-history";
import { describeQuickEditReceipt, type QuickEditReceipt as BoundQuickEditReceipt } from "@/lib/openclaw/quick-edit-receipt";
import { dispatchQuickEditAppliedEvent } from "@/lib/builder/quick-edit-applied-event";
import {
  readActiveBuilderTarget,
  readBuilderTurnSnapshot,
  type OpenClawBuilderTarget,
} from "@/lib/openclaw/builder-target";
import { historicProposalState, type LiveBuilderView } from "@/lib/openclaw/historic-proposal";
import { useSajtagent } from "@/components/builder/chat/sajtagent/SajtagentProvider";
import { createArmedContinuationWatch } from "@/lib/openclaw/debug/armed-continuation";
import { dispatchAutoFixEvent } from "@/lib/hooks/chat/auto-fix-events";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { describeRejectedOutcome, sendViaBuilderBridge } from "./builder-send";
import { ComponentProposalCard, resetComponentProposalCardsForTests } from "./ComponentProposalCard";
import { sortEngineVersionsNewestFirst } from "@/lib/db/engine-version-lifecycle";
import { OPENCLAW_BUILDER_CHAT_TARGET } from "@/lib/openclaw/prepared-prompt";
import {
  readOpenClawPowers,
  useOpenClawStore,
  type OpenClawMessage as Msg,
} from "@/lib/openclaw/openclaw-store";
import { useOpenClawPowers } from "./useOpenClawPowers";
import {
  consumeMandateStep,
  describeMandate,
  isMandateActive,
} from "@/lib/openclaw/debug/armed-mandate";
import { OPENCLAW_EMPTY_REPLY_COPY } from "@/lib/openclaw/gateway-response";
import { composerAllowsAgentBuild } from "@/lib/builder/composer-route";
import {
  bindMissionResultVersion,
  claimMissionAction,
  clearMissionAwaitingResult,
  isAgentActionConsentLive,
  markMissionAwaitingResult,
  resetAgentMissionLedgerForTests,
  resolveAgentActionConsent,
} from "@/lib/openclaw/agent-action-consent";
import { isPostBuildDigestTurn } from "@/lib/openclaw/agent-message-kind";
import { describeRejectedPostBuildAction, rejectPostBuildAction } from "@/lib/openclaw/post-build-digest";
import type { PostBuildRepairGrant } from "@/lib/openclaw/post-build-repair";
import { useSmoothText } from "./useSmoothText";
import {
  OpenClawAppearanceProvider,
  useOpenClawAppearance,
  type OpenClawAppearance,
} from "./useOpenClawAppearance";

/**
 * Per-message dedup for armed auto-send (Bugbot). The armed card auto-submits on
 * mount, but the card can remount (editEnabled flips after the health check, a
 * parent re-render, or the manual→armed card swap). A mount-scoped ref alone
 * would let the SAME assistant `submit:true` action fire again and spend extra
 * mandate steps. This module-scoped set records message ids that have already
 * auto-sent in this session, so each action auto-sends at most once.
 */
const consumedArmedSends = new Set<string>();
type ArmedSendAttempt = {
  state: "sending" | "sent" | "failed";
  error: string | null;
  dispatched: boolean;
  finished: Promise<void>;
  finish: () => void;
};
// A dispatch receipt can outlive its card. Keep the reservation (and terminal
// failure, which requires explicit retry) across remounts of the same action.
const armedSendAttempts = new Map<string, ArmedSendAttempt>();

/** Same idempotency for direct builds (`start_build`). */
const consumedStartBuilds = new Set<string>();
/**
 * Senaste körningen per byggkort, automatisk eller manuell. Ett bygge tar
 * minuter och kortet kan monteras om under tiden; det omonterade kortet läser
 * sitt läge här och får veta hur körningen slutade. Uppdragets budget ägs
 * fortsatt av `missionAutoRuns`.
 */
type StartBuildRun = { state: "running" | "done" | "failed"; error: string | null; finished: Promise<void> };
const startBuildRuns = new Map<string, StartBuildRun>();

function trackStartBuildRun(messageId: string, result: Promise<AgentActionResult>): void {
  const run: StartBuildRun = { state: "running", error: null, finished: Promise.resolve() };
  run.finished = result.then(
    (outcome) => {
      run.state = outcome.ok ? "done" : "failed";
      run.error = outcome.ok ? null : outcome.error;
    },
    () => {
      run.state = "failed";
      run.error = "Åtgärden kunde inte köras.";
    },
  );
  startBuildRuns.set(messageId, run);
}

type AgentActionResult = { ok: true; versionId?: string } | { ok: false; error: string };

/** Shown on a proposal that would have run by itself with budget left. */
const MISSION_BUDGET_SPENT_COPY =
  "Jag har använt uppdragets automatiska steg. Starta det här steget själv om du vill att jag fortsätter.";

/**
 * Uppdraget ett svar hör till: ägarturen (budgetnyckeln) och turen som svaret
 * besvarar (högst en automatisk åtgärd per besvarad tur).
 */
type AgentMission = { turnId: string; answeredTurnId: string | null; repairOnly?: true };

/**
 * En åtgärd som Sajtagenten kör direkt under ett uppdrag
 * (`agent-action-consent.ts`). Körningen hör till MEDDELANDET, inte till
 * kortet: kortet kan monteras om (StrictMode, en omrendering högre upp, ett
 * hopfällt och utfällt chattflöde) utan att åtgärden avbryts, körs två gånger
 * eller drar två gånger ur uppdragets budget. Samma tanke som
 * `armedSendAttempts` ovan.
 */
type MissionAutoRun = {
  state: "running" | "done" | "failed";
  error: string | null;
  versionId?: string;
  finished: Promise<void>;
};
const missionAutoRuns = new Map<string, MissionAutoRun>();

/**
 * Starta (eller återfinn) den automatiska körningen för ett meddelandes
 * åtgärd. `null` betyder att uppdragets budget är slut: åtgärden ska då visas
 * som ett förslag. Budgeten reserveras här, innan något skickas, så två svar
 * som monteras i samma commit inte båda kan köra.
 */
function beginMissionAutoRun(
  key: string,
  mission: AgentMission | null,
  run: () => Promise<AgentActionResult>,
): MissionAutoRun | null {
  const existing = missionAutoRuns.get(key);
  if (existing) return existing;
  if (!mission || !claimMissionAction(mission.turnId, mission.answeredTurnId, mission.repairOnly)) return null;
  let finish = () => {};
  const attempt: MissionAutoRun = {
    state: "running",
    error: null,
    finished: new Promise<void>((resolve) => {
      finish = resolve;
    }),
  };
  missionAutoRuns.set(key, attempt);
  void run()
    .then(
      (result) => {
        attempt.state = result.ok ? "done" : "failed";
        attempt.error = result.ok ? null : result.error;
        if (result.ok) attempt.versionId = result.versionId;
      },
      () => {
        attempt.state = "failed";
        attempt.error = "Åtgärden kunde inte köras.";
      },
    )
    .finally(() => finish());
  return attempt;
}

/**
 * Beslutet om en åtgärd kör direkt fattas EN gång per meddelande — när kortet
 * först visas — och gäller sedan. Utan det kunde ett förslag som visades med
 * befogenheten av köra i efterhand när användaren slog på den igen, kanske
 * långt senare och för flera gamla förslag på en gång (oberoende granskning av
 * #1760). Beslutet bor här och inte i kortets state, så det överlever också
 * att kortet monteras om.
 */
const autoRunDecisions = new Map<string, boolean>();

function useLatchedAutoRun(key: string, autoRun: boolean): boolean {
  const decided = autoRunDecisions.get(key);
  useEffect(() => {
    if (!autoRunDecisions.has(key)) autoRunDecisions.set(key, autoRun);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- det första beslutet per meddelande gäller
  }, [key]);
  return decided ?? autoRun;
}

/** Module-scoped idempotency ledgers survive across tests — clear them per test. */
export function resetOpenClawActionLedgersForTests(): void {
  consumedArmedSends.clear();
  armedSendAttempts.clear();
  consumedStartBuilds.clear();
  startBuildRuns.clear();
  missionAutoRuns.clear();
  autoRunDecisions.clear();
  quickEditReceipts.clear();
  quickEditRetryableActions.clear();
  quickEditTargets.clear();
  resetComponentProposalCardsForTests();
  resetAgentMissionLedgerForTests();
}

/** Internal followups retain their explicit bounded mandate; new questions do not. */
function armedReplyAllowsBuild(messages: readonly Msg[], messageId: string): boolean {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return true; // A standalone card still requires its independent mandate.
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = messages[cursor];
    if (candidate.role !== "user") continue;
    if (classifyAgentMessage(candidate) === "internal") {
      // Främmande webbtext får inte skicka builderprompten av sig själv (#2025 F2).
      if (isAgentWebTextTurn(candidate.content)) return false;
      if (isAgentLookupTurn(candidate.content)) continue;
      return true;
    }
    return candidate.allowBuild === true && !candidate.hydrated &&
      composerAllowsAgentBuild({ mode: "auto", text: candidate.content, proposalInstruction: candidate.proposalInstruction });
  }
  return true;
}

/**
 * Only a message created in THIS session may act on its own. Persisted
 * history (`agent-history.ts`) carries the server timestamp and the
 * `hydrated` flag; an older row re-rendered after a reload must never start
 * another build.
 */
const SESSION_STARTED_AT = Date.now();

function isLiveMessage(msg: Pick<Msg, "timestamp" | "hydrated">): boolean {
  return !msg.hydrated && msg.timestamp >= SESSION_STARTED_AT;
}

/** Alias för befintliga importer; själva typen ägs av `useOpenClawAppearance.ts`. */
export type OpenClawMessageAppearance = OpenClawAppearance;

/**
 * Record a successful builder-composer fill so the composer can tag an
 * UNEDITED send of exactly this content as `promptSource: "openclaw-prepared"`
 * (see `prepared-prompt.ts`). Only when the user has actually granted a power —
 * with the button off the send must take the same path it takes today.
 */
function recordOpenClawPreparedFill(action: OpenClawFillTextFieldAction, buildOrder?: AgentBuildOrder | null) {
  const { setPreparedFill } = useOpenClawStore.getState();
  if (!readOpenClawPowers().any) return;
  if (action.target !== OPENCLAW_BUILDER_CHAT_TARGET) return;
  setPreparedFill({
    target: OPENCLAW_BUILDER_CHAT_TARGET,
    value: action.value,
    sourceImageUrls: action.sourceImageUrls ?? [],
    ...(buildOrder && { buildOrder }),
  });
}

function VideoProposalCard({ action, chatId }: { action: OpenClawVideoProposal; chatId: string }) {
  const [requestId, setRequestId] = useState<string>();
  if (requestId) {
    return <VideoGenerationPanel chatId={chatId} requestId={requestId}
      intent={videoIntentFromProposal(action)} onClose={() => setRequestId(undefined)} />;
  }
  return (
    <button type="button" className="rounded-md border px-3 py-2 text-sm underline"
      onClick={() => setRequestId(crypto.randomUUID())}>Visa pris och välj startbild</button>
  );
}

/** Öppnar fliken Bild ifylld. Kunden ser priset och beställer själv i formuläret. */
function ImageProposalCard({ action, chatId }: { action: OpenClawImageProposal; chatId: string }) {
  const [open, setOpen] = useState(false);
  if (open) {
    return <VideoGenerationPanel chatId={chatId} imageIntent={imageIntentFromProposal(action)}
      onClose={() => setOpen(false)} />;
  }
  return (
    <button type="button" className="rounded-md border px-3 py-2 text-sm underline"
      onClick={() => setOpen(true)}>Visa pris och skapa bilden</button>
  );
}

export function OpenClawMessage({
  msg,
  streaming = false,
  appearance = "panel",
  renderText,
}: {
  msg: Msg;
  /** True only for the assistant message currently receiving SSE chunks. */
  streaming?: boolean;
  /**
   * `panel` = the floating dark bubble; `builder` = a row inside the builder's
   * own chat column (the row wrapper owns alignment and the agent label).
   */
  appearance?: OpenClawMessageAppearance;
  /** Builder rows render markdown; the panel keeps plain text. */
  renderText?: (text: string, isAnimating: boolean) => ReactNode;
}) {
  const isUser = msg.role === "user";
  const isBuilderAppearance = appearance === "builder";
  const powers = useOpenClawPowers();
  const armedMandate = useOpenClawStore((s) => s.armedMandate);
  // SM-026: parse:n måste vara stabil för samma content. Utan memo föds ett
  // nytt `action`-objekt varje render, och typewriter-effekten nedan
  // garanterar omrenderingar — vilket dödade auto-send-kortets retry-kedja
  // via dess dependency-lista.
  const parsed = useMemo(() => parseOpenClawMessage(msg.content), [msg.content]);
  const answeredTurn = !isUser && msg.turnId
    ? useOpenClawStore.getState().messages.find((message) => message.id === msg.turnId)
    : undefined;
  const isDigestReply = Boolean(answeredTurn && isPostBuildDigestTurn(answeredTurn));
  const postBuildRepair = isDigestReply ? answeredTurn?.postBuildRepair : undefined;
  // A verified repair can retain its read-only chip after hydration. Rejected
  // live output is saved as plain text, and old non-repair actions are masked.
  const rejectedDigestAction = isDigestReply && rejectPostBuildAction(parsed, Boolean(postBuildRepair || msg.hydrated));
  const action = !isUser && !rejectedDigestAction ? parsed.action : null;
  const rejectedActionReason = !isUser && !rejectedDigestAction ? parsed.actionError : null;
  const visibleContent = isDigestReply && (streaming || msg.delivery === "streaming")
    ? ""
    : rejectedDigestAction
      ? describeRejectedPostBuildAction(msg.builderTarget?.versionId)
      : parsed.visibleContent;
  // Smooth typewriter reveal: gateway chunks arrive in bursts, so ease the
  // visible text toward the full content instead of jumping per chunk.
  const displayedContent = useSmoothText(visibleContent, streaming && !isUser);
  const isTyping = !isUser && (streaming || displayedContent.length < visibleContent.length);
  // Terminal empty: finished stream, nothing visible, and no complete action.
  // A complete first block plus a truncated second must not show empty-state
  // next to the action card. Rejected blocks keep their error card.
  const isTerminalEmpty =
    !isUser && !streaming && !visibleContent && !action && !rejectedActionReason;
  // Utan `!rejectedActionReason` skulle ett action-block som avvisats och som
  // saknar synlig text rendera väntprickarna för alltid bredvid felkortet.
  const shouldRenderBubble = isUser
    ? Boolean(visibleContent)
    : Boolean(visibleContent) || isTerminalEmpty || (!action && !rejectedActionReason);

  // Armed-autonomy gate (Mode A): only auto-send when the power is actually
  // granted (OC_EDIT on + button pressed + armed autonomy ticked) AND the user
  // has armed a still-active mandate AND the action explicitly asked to submit.
  // Otherwise a `submit:true` action degrades to the normal manual fill
  // suggestion (fill but never send) — defense in depth.
  //
  // Bind to the CURRENT mandate (Codex P2): an older assistant action authored
  // BEFORE the active mandate was armed must never auto-send when the user later
  // arms a new mandate. Without this, re-arming remounts the armed card for every
  // prior `submit:true` message and replays stale follow-ups, consuming the new
  // mandate. Gate on the message being newer than the mandate's arming time.
  const canArmedSend =
    !isUser &&
    action?.type === "fill_text_field" &&
    action.submit === true &&
    armedReplyAllowsBuild(useOpenClawStore.getState().messages, msg.id) &&
    powers.armedAutonomy &&
    isMandateActive(armedMandate) &&
    !!armedMandate &&
    // Only a `followups` mandate authorizes auto-send (Bugbot). A `review_next`
    // mandate means "review my next MANUAL message" — it must never drive
    // builder generations via submit:true.
    armedMandate.mode === "followups" &&
    msg.timestamp >= armedMandate.createdAt &&
    !msg.hydrated;

  // Direct action (`start_build`, `request_repair`, `apply_quick_edit`):
  // the consent is read once per message, and each card latches the combined
  // decision (consent AND power) the first time it is shown
  // (`useLatchedAutoRun`), so neither a later store change nor a power that
  // is switched back on can make an old proposal run. The run itself
  // re-checks that the consent is still live right before it dispatches.
  const actsDirectly =
    !isUser &&
    (action?.type === "start_build" ||
      action?.type === "request_repair" ||
      action?.type === "apply_quick_edit");
  const actionConsent = useMemo(
    () =>
      actsDirectly
        ? resolveAgentActionConsent(useOpenClawStore.getState().messages, msg.id)
        : null,
    [actsDirectly, msg.id],
  );
  // `consentAtSend === false`: the model was told this turn's actions only
  // become proposals, so the card keeps that promise even if a power was
  // switched on while the reply streamed.
  const consentAllowsAutoRun =
    Boolean(actionConsent?.allowed) && isLiveMessage(msg) && msg.consentAtSend !== false;
  const missionTurnId = actionConsent?.missionTurnId ?? null;
  const repairOnly = actionConsent?.repairOnly;
  const answeredTurnId = actionConsent?.userTurnId ?? null;
  const mission = useMemo<AgentMission | null>(
    () => (missionTurnId ? { turnId: missionTurnId, answeredTurnId, repairOnly } : null),
    [missionTurnId, answeredTurnId, repairOnly],
  );
  // The mission's automatic steps are used up: the action is a proposal, and
  // the card says why (one click continues).
  const missionBudgetSpent = actionConsent?.denial === "budget-spent" && isLiveMessage(msg);

  // A row hydrated from history must never act again: its cards become a
  // read-only receipt. Powers are default-on, so a clickable «Starta bygget»
  // from last week would otherwise re-run a build on reload.
  const interactive =
    !isUser &&
    !msg.hydrated &&
    !streaming &&
    msg.delivery !== "streaming" &&
    msg.delivery !== "interrupted";
  const historicAction =
    !isUser &&
    msg.hydrated &&
    action &&
    (action.type === "fill_text_field" || action.type === "request_repair")
      ? action
      : null;
  // A proposal from an earlier session can still be approved when its version
  // is the latest one (`historic-proposal.ts`); otherwise the card says why not.
  const historicProposal =
    !isUser && msg.hydrated && (action?.type === "start_build" || action?.type === "apply_quick_edit")
      ? action
      : null;

  // Väntprickarna: panelens ljusa ton, builderns dämpade förgrund.
  const waitingDotTone = isBuilderAppearance ? "bg-muted-foreground/70" : "bg-slate-200/70";

  const row = (
    <div
      className={cn(
        "animate-fadeIn flex w-full min-w-0",
        isBuilderAppearance ? "flex-col" : isUser ? "justify-end" : "justify-start",
      )}
    >
      <div className={cn("min-w-0 space-y-2", isBuilderAppearance ? "w-full" : "max-w-[85%]")}>
        {shouldRenderBubble ? (
          <div
            className={cn(
              "min-w-0 overflow-hidden rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed wrap-break-word",
              renderText ? null : "whitespace-pre-wrap",
              // Buildern: användarens rad är samma kompakta bubbla som builderns
              // egna användarrader och agentens svar ett lugnt kort utan
              // pratbubbelspets; avatar och namn i `SajtagentRow` visar vem som talar.
              isBuilderAppearance
                ? isUser
                  ? "bg-brand-blue/85 self-end px-3 py-1.5 text-xs text-white"
                  : "border-border bg-card text-card-foreground border"
                : isUser
                  ? "rounded-br-md bg-cyan-400 text-slate-950"
                  : "rounded-bl-md border border-white/10 bg-white/5 text-slate-100",
            )}
          >
            {parsed.visibleContent ? (
              // Gate on the FULL content (not the eased slice) so the waiting
              // dots never reappear after real text has already arrived.
              <>
                {renderText ? renderText(displayedContent, isTyping) : displayedContent}
                {!isUser && !isTyping && /sök eller koppla domän/i.test(parsed.visibleContent) && msg.builderTarget?.chatId && (
                  <a className="mt-2 block font-medium underline" href={`/builder?chatId=${encodeURIComponent(msg.builderTarget.chatId)}&panel=domains`}>
                    Sök eller koppla domän
                  </a>
                )}
                {isTyping && !renderText ? (
                  <span
                    aria-hidden
                    className={
                      isBuilderAppearance
                        ? "bg-muted-foreground ml-0.5 inline-block h-3.5 w-0.5 animate-pulse rounded-full align-text-bottom"
                        : "ml-0.5 inline-block h-3.5 w-0.5 animate-pulse rounded-full bg-cyan-300/80 align-text-bottom"
                    }
                  />
                ) : null}
              </>
            ) : streaming ? (
              <span className="inline-flex items-center gap-1 opacity-60">
                <span className={cn("h-1.5 w-1.5 animate-pulse rounded-full", waitingDotTone)} />
                <span
                  className={cn(
                    "h-1.5 w-1.5 animate-pulse rounded-full",
                    waitingDotTone,
                    "[animation-delay:150ms]",
                  )}
                />
                <span
                  className={cn(
                    "h-1.5 w-1.5 animate-pulse rounded-full",
                    waitingDotTone,
                    "[animation-delay:300ms]",
                  )}
                />
              </span>
            ) : (
              OPENCLAW_EMPTY_REPLY_COPY
            )}
          </div>
        ) : null}

        {historicAction ? (
          <OpenClawHistoricActionChip key="historic_action" action={historicAction} />
        ) : null}

        {historicProposal ? (
          <OpenClawHistoricProposal
            key={`historic_proposal:${msg.id}`}
            action={historicProposal}
            msg={msg}
            quickEditGranted={powers.quickEdit}
          />
        ) : null}

        {!isUser && !msg.hydrated && msg.delivery === "interrupted" && action ? (
          <p className="text-muted-foreground text-xs" role="status">
            Svaret avbröts. Förslaget har inte körts.
          </p>
        ) : null}

        {interactive && action?.type === "fill_text_field" ? (
          canArmedSend ? (
            <OpenClawArmedSendCard
              key={`armed:${msg.id}`}
              action={action}
              messageId={msg.id}
              builderTarget={msg.builderTarget ?? null}
            />
          ) : (
            <OpenClawFillTextFieldCard
              key={`${action.target}:${action.value}`}
              messageId={msg.id}
              action={action}
              builderTarget={msg.builderTarget ?? null}
            />
          )
        ) : null}

        {interactive && action?.type === "request_repair" ? (
          <OpenClawRepairRequestCard
            key={`request_repair:${msg.id}`}
            action={action}
            messageId={msg.id}
            autoRun={powers.armedAutonomy && consentAllowsAutoRun}
            mission={mission}
            budgetSpent={powers.armedAutonomy && missionBudgetSpent}
            originatingTurnId={msg.originatingTurnId}
            postBuildRepair={postBuildRepair}
          />
        ) : null}

        {!isUser && action?.type === "start_bug_hunt" ? (
          <OpenClawStartBugHuntCard
            key="start_bug_hunt"
            action={action}
            armedAutonomyGranted={powers.armedAutonomy}
          />
        ) : null}

        {interactive && action?.type === "propose_components" && msg.builderTarget && isBuilderAppearance ? (
          <ComponentProposalCard
            key={`propose_components:${msg.id}`}
            action={action}
            messageId={msg.id}
            target={msg.builderTarget}
          />
        ) : null}

        {!isUser && msg.hydrated && action?.type === "propose_components" ? (
          <p className="text-muted-foreground text-xs" role="status">
            Blockförslag visades här. Be om ett nytt förslag om du vill välja.
          </p>
        ) : null}

        {interactive && action?.type === "start_build" ? (
          <OpenClawStartBuildCard
            key={`start_build:${msg.id}`}
            action={action}
            messageId={msg.id}
            autoRun={powers.armedAutonomy && consentAllowsAutoRun}
            mission={mission}
            budgetSpent={powers.armedAutonomy && missionBudgetSpent}
            builderTarget={msg.builderTarget ?? null}
          />
        ) : null}

        {interactive && action?.type === "propose_video_generation" && msg.builderTarget?.chatId ? (
          <VideoProposalCard key={`video:${msg.id}:${msg.builderTarget.chatId}`}
            action={action} chatId={msg.builderTarget.chatId} />
        ) : null}

        {interactive && action?.type === "propose_image_generation" && msg.builderTarget?.chatId ? (
          <ImageProposalCard key={`image:${msg.id}:${msg.builderTarget.chatId}`}
            action={action} chatId={msg.builderTarget.chatId} />
        ) : null}

        {!isUser && action?.type === "read_files" ? (
          <OpenClawReadFilesChip key="read_files" action={action} />
        ) : null}

        {!isUser && action?.type === "search_code" ? (
          <OpenClawSearchCodeChip key="search_code" action={action} />
        ) : null}

        {!isUser && (action?.type === "search_components" || action?.type === "search_registries") ? (
          <OpenClawSearchComponentsChip key={action.type} action={action} />
        ) : null}

        {!isUser && action?.type === "view_component" ? (
          <OpenClawViewComponentChip key="view_component" action={action} />
        ) : null}

        {!isUser && (action?.type === "search_web" || action?.type === "read_source_page" ||
          action?.type === "check_domain") ? (
          <OpenClawWebLookupChip key={action.type} action={action} messageId={msg.id} />
        ) : null}

        {interactive && action?.type === "apply_quick_edit" ? (
          <OpenClawQuickEditCard
            key={`apply_quick_edit:${msg.id}`}
            action={action}
            messageId={msg.id}
            quickEditGranted={powers.quickEdit}
            autoRun={powers.quickEdit && consentAllowsAutoRun}
            mission={mission}
            budgetSpent={powers.quickEdit && missionBudgetSpent}
            builderTarget={msg.builderTarget ?? null}
            turnId={msg.turnId ?? answeredTurnId ?? undefined}
          />
        ) : null}

        {msg.hydrated && !historicProposal && msg.quickEditReceipt?.actionId === msg.id ? (
          <ActionCardStatus tone={msg.quickEditReceipt.outcome.status === "saved" ? "neutral" : "error"}>
            {describeQuickEditReceipt(msg.quickEditReceipt)}
          </ActionCardStatus>
        ) : null}

        {!isUser && !action && rejectedActionReason ? (
          <OpenClawRejectedActionCard key="rejected_action" reason={rejectedActionReason} />
        ) : null}
      </div>
    </div>
  );

  // Korten under raden läser ytan härifrån (`useOpenClawAppearance`): panelen
  // behåller sina klasser och buildern får sina tematokens.
  return <OpenClawAppearanceProvider value={appearance}>{row}</OpenClawAppearanceProvider>;
}

/*
 * Kortens byggstenar. Panelen renderar samma element och klasser som tidigare:
 * `panelClassName` och PANEL_*-konstanterna är dagens strängar, oförändrade.
 * I buildern delar alla kort samma rytm med tematokens och shadcn-komponenter:
 * liten etikett, rubrik, kort motivering, innehåll och sist knapparna.
 * Ren presentation: inga handlers, effekter eller villkor bor här.
 */

type ActionCardTone = "default" | "destructive";
type ActionCardStatusTone = "pending" | "neutral" | "success" | "warning" | "error";
type ActionCardButtonKind = "primary" | "secondary" | "quiet";

const PANEL_TITLE_CLASS = "mt-1 text-sm font-semibold text-white";
const PANEL_TEXT_CLASS = "mt-1 text-xs leading-5 text-slate-300";
const PANEL_INSET_CLASS =
  "mt-2 max-h-32 overflow-x-hidden overflow-y-auto rounded-xl border border-white/10 bg-black/20 p-2 text-xs leading-5 wrap-break-word whitespace-pre-wrap text-slate-200";
const PANEL_SECONDARY_BUTTON_CLASS =
  "rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5";
const PANEL_STATUS_CLASS: Record<ActionCardStatusTone, string> = {
  pending: "text-xs text-slate-300",
  neutral: "text-xs text-slate-300",
  success: "text-xs text-emerald-300",
  warning: "text-xs text-amber-200",
  error: "text-xs text-rose-300",
};

const BUILDER_CARD_CLASS = "border-border bg-card text-card-foreground min-w-0 rounded-xl border p-3";
const BUILDER_CHIP_CLASS = "border-border bg-muted/30 min-w-0 rounded-xl border px-3 py-2";
const BUILDER_CHIP_LABEL_CLASS =
  "text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium";
const BUILDER_TITLE_CLASS = "text-foreground mt-2 text-sm leading-5 font-semibold wrap-break-word";
const BUILDER_TEXT_CLASS = "text-muted-foreground mt-1 text-xs leading-5 wrap-break-word";
const BUILDER_INSET_CLASS =
  "border-border/60 bg-muted/40 text-foreground mt-2 max-h-32 overflow-x-hidden overflow-y-auto rounded-lg border p-2 text-xs leading-5 wrap-break-word whitespace-pre-wrap";
const BUILDER_STATUS: Record<
  ActionCardStatusTone,
  { className: string; icon: LucideIcon | null; iconClassName?: string }
> = {
  pending: {
    className: "text-muted-foreground",
    icon: Loader2,
    iconClassName: "animate-spin motion-reduce:animate-none",
  },
  neutral: { className: "text-muted-foreground", icon: null },
  success: { className: "text-foreground", icon: Check, iconClassName: "text-brand-teal" },
  warning: { className: "text-brand-amber", icon: AlertTriangle },
  error: { className: "text-destructive", icon: AlertCircle },
};

function useIsBuilderAppearance(): boolean {
  return useOpenClawAppearance() === "builder";
}

/** Kortets yta. */
function ActionCard({
  panelClassName,
  tone = "default",
  ...props
}: Omit<ComponentProps<"div">, "className"> & { panelClassName: string; tone?: ActionCardTone }) {
  const isBuilder = useIsBuilderAppearance();
  return (
    <div
      className={
        isBuilder
          ? cn(BUILDER_CARD_CLASS, tone === "destructive" && "border-destructive/40 bg-destructive/5")
          : panelClassName
      }
      {...props}
    />
  );
}

/** Liten etikett överst («Direktbygg», «Byggförslag» …); en Badge i buildern. */
function ActionCardLabel({
  icon: Icon,
  panelClassName,
  tone = "default",
  children,
}: {
  icon: LucideIcon;
  panelClassName: string;
  tone?: ActionCardTone;
  children: ReactNode;
}) {
  const isBuilder = useIsBuilderAppearance();
  if (!isBuilder) return <p className={panelClassName}>{children}</p>;
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 text-[11px]",
        tone === "destructive" ? "border-destructive/40 text-destructive" : "text-muted-foreground",
      )}
    >
      <Icon aria-hidden="true" />
      {children}
    </Badge>
  );
}

function ActionCardTitle({ children }: { children: ReactNode }) {
  const isBuilder = useIsBuilderAppearance();
  return <p className={isBuilder ? BUILDER_TITLE_CLASS : PANEL_TITLE_CLASS}>{children}</p>;
}

/** Kort motivering eller förklaring under rubriken. */
function ActionCardText({
  panelClassName = PANEL_TEXT_CLASS,
  children,
}: {
  panelClassName?: string;
  children: ReactNode;
}) {
  const isBuilder = useIsBuilderAppearance();
  return <p className={isBuilder ? BUILDER_TEXT_CLASS : panelClassName}>{children}</p>;
}

/** Avgränsad, scrollbar ruta för texten som föreslås eller motiveras. */
function ActionCardInset({ children }: { children: ReactNode }) {
  const isBuilder = useIsBuilderAppearance();
  return <div className={isBuilder ? BUILDER_INSET_CLASS : PANEL_INSET_CLASS}>{children}</div>;
}

/**
 * Diskret utfällbar sektion («Visa byggprompten»). Buildern byter
 * webbläsarens markör mot en chevron som vrids när sektionen är öppen.
 */
function ActionCardDisclosure({
  summary,
  mono = false,
  panelClassName,
  panelBodyClassName,
  children,
}: {
  summary: ReactNode;
  mono?: boolean;
  panelClassName: string;
  panelBodyClassName: string;
  children: ReactNode;
}) {
  const isBuilder = useIsBuilderAppearance();
  if (!isBuilder) {
    return (
      <details className={panelClassName}>
        <summary className="cursor-pointer text-[11px] text-slate-300 select-none">
          {summary}
        </summary>
        <pre className={panelBodyClassName}>{children}</pre>
      </details>
    );
  }
  return (
    <details className="group/disclosure mt-2">
      <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs transition-colors select-none focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 transition-transform group-open/disclosure:rotate-90 motion-reduce:transition-none"
        />
        {summary}
      </summary>
      <pre
        className={cn(
          "border-border/60 bg-muted/40 text-foreground mt-2 max-h-40 overflow-x-hidden overflow-y-auto rounded-lg border p-2 leading-5 wrap-break-word whitespace-pre-wrap",
          mono ? "font-mono text-[11px]" : "font-sans text-xs",
        )}
      >
        {children}
      </pre>
    </details>
  );
}

/**
 * Kortets knappar: shadcn `Button` i buildern. Sekundära knappar behåller ljus
 * text vid hover; outline/ghost byter annars till accentens mörka förgrund,
 * som försvinner mot kortets mörka yta.
 */
function ActionCardButton({
  kind,
  panelClassName = PANEL_SECONDARY_BUTTON_CLASS,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type"> & {
  kind: ActionCardButtonKind;
  panelClassName?: string;
}) {
  const isBuilder = useIsBuilderAppearance();
  if (!isBuilder) return <button type="button" {...props} className={panelClassName} />;
  return (
    <Button
      type="button"
      size="sm"
      variant={kind === "primary" ? "default" : kind === "secondary" ? "outline" : "ghost"}
      className={cn(
        "text-xs",
        kind !== "primary" && "hover:text-foreground",
        kind === "quiet" && "text-muted-foreground",
      )}
      {...props}
    />
  );
}

/** Statusrad efter ett klick: väntar, klart, varning eller fel. */
function ActionCardStatus({ tone, children }: { tone: ActionCardStatusTone; children: ReactNode }) {
  const isBuilder = useIsBuilderAppearance();
  if (!isBuilder) return <p className={PANEL_STATUS_CLASS[tone]}>{children}</p>;
  const { className, icon: Icon, iconClassName } = BUILDER_STATUS[tone];
  return (
    <p className={cn("text-xs leading-5 wrap-break-word", className)}>
      {Icon ? (
        <Icon
          aria-hidden="true"
          className={cn("mr-1.5 inline-block size-3.5 align-middle", iconClassName)}
        />
      ) : null}
      {children}
    </p>
  );
}

/** Befogenheten är avslagen: ett lugnt besked utan knappar i stället för kortet. */
function OpenClawPowerOffNotice({ children }: { children: ReactNode }) {
  const isBuilder = useIsBuilderAppearance();
  if (!isBuilder) {
    return (
      <div className="min-w-0 rounded-2xl border border-white/10 bg-slate-900/70 p-3 text-slate-100">
        <p className="text-xs leading-5 text-slate-300">{children}</p>
      </div>
    );
  }
  return (
    <div className="border-border bg-muted/30 text-muted-foreground flex min-w-0 items-start gap-2 rounded-xl border border-dashed p-3 text-xs leading-5">
      <ShieldOff aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

/**
 * Read-only receipt for an action card that came from persisted history.
 * Says what the agent proposed back then; offers no buttons.
 */
function OpenClawHistoricActionChip({ action }: { action: OpenClawAction }) {
  const isBuilder = useIsBuilderAppearance();
  const label =
    action.type === "start_build"
      ? action.label || "Startade ett bygge"
      : action.type === "fill_text_field"
        ? action.label || "Föreslog en byggprompt"
        : action.type === "request_repair"
          ? action.label || "Föreslog en reparation"
          : action.type === "apply_quick_edit"
            ? action.label || "Föreslog en snabbändring"
            : "Åtgärd";
  return (
    <div
      className={
        isBuilder
          ? BUILDER_CHIP_CLASS
          : "min-w-0 rounded-xl border border-white/10 bg-slate-900/50 px-3 py-2 text-slate-300"
      }
      data-testid="openclaw-historic-action"
    >
      <p
        className={
          isBuilder
            ? BUILDER_CHIP_LABEL_CLASS
            : "text-[11px] font-medium tracking-[0.16em] text-slate-400 uppercase"
        }
      >
        {isBuilder ? <History aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        Från tidigare session
      </p>
      <p className={isBuilder ? "text-foreground mt-0.5 text-xs leading-5" : "mt-0.5 text-xs leading-5"}>
        {label}
      </p>
    </div>
  );
}

const BUILDER_CONTEXT_EVENT = "sajtmaskin:context-updated";

function subscribeBuilderView(onChange: () => void) {
  window.addEventListener(BUILDER_CONTEXT_EVENT, onChange);
  return () => window.removeEventListener(BUILDER_CONTEXT_EVENT, onChange);
}

/** Primitiv ögonblicksbild så `useSyncExternalStore` inte renderar i onödan. */
function builderViewSnapshot(): string {
  const turn = readBuilderTurnSnapshot();
  return turn
    ? JSON.stringify([turn.chatId, turn.activeVersionId, turn.versionIsLatest, turn.isStreaming])
    : "";
}

function parseBuilderView(snapshot: string): LiveBuilderView | null {
  if (!snapshot) return null;
  const [chatId, activeVersionId, versionIsLatest, isStreaming] = JSON.parse(snapshot) as [
    string | null,
    string | null,
    boolean,
    boolean,
  ];
  return { chatId, activeVersionId, versionIsLatest, isStreaming };
}

export const HISTORIC_PROPOSAL_STALE_COPY =
  "Förslaget gällde en äldre version av sajten och kan inte godkännas längre.";
export const HISTORIC_PROPOSAL_BUSY_COPY =
  "Byggaren arbetar just nu. Förslaget går att pröva igen när bygget är klart.";

export function historicProposalRedoMessage(label: string): string {
  return `Gör om förslaget «${label}» mot sajtens nuvarande version.`;
}

/**
 * The redo turn only asks for a new proposal. The label is the model's own
 * text, so it must never arm a follow-up mandate or carry build consent
 * (`useOpenClawChat`: no arming ⇒ no `allowBuild`).
 */
export const HISTORIC_PROPOSAL_REDO_OPTIONS = { allowArming: false } as const;

/**
 * Förslag (`start_build`, `apply_quick_edit`) från en tidigare session. Kör
 * aldrig av sig självt. Gäller det fortfarande (`historicProposalState`) blir
 * det samma kort som i sessionen, med knapp; servern prövar basen igen. Annars
 * säger kortet varför det inte går och erbjuder att be Alina göra om det.
 */
function OpenClawHistoricProposal({
  action,
  msg,
  quickEditGranted,
}: {
  action: OpenClawStartBuildAction | OpenClawApplyQuickEditAction;
  msg: Msg;
  quickEditGranted: boolean;
}) {
  const view = parseBuilderView(useSyncExternalStore(subscribeBuilderView, builderViewSnapshot, () => ""));
  const target = msg.builderTarget ?? null;
  const state = historicProposalState(target, view);
  const receipt =
    action.type === "apply_quick_edit" && msg.quickEditReceipt?.actionId === msg.id ? msg.quickEditReceipt : null;
  // A card the customer already used stays a card until its receipt arrives:
  // its own approval moves the version, and it must keep showing that run. An
  // untouched card follows the live state, so a newer version or a running
  // build takes its button. A receipt always wins (below).
  const engaged =
    action.type === "apply_quick_edit"
      ? quickEditTargets.has(`apply_quick_edit:${msg.id}`) || quickEditReceipts.has(`apply_quick_edit:${msg.id}`)
      : startBuildRuns.has(msg.id) || consumedStartBuilds.has(msg.id);

  if (!receipt && (engaged || state === "valid") && target) {
    return action.type === "apply_quick_edit" ? (
      <OpenClawQuickEditCard
        action={action}
        messageId={msg.id}
        quickEditGranted={quickEditGranted}
        autoRun={false}
        mission={null}
        budgetSpent={false}
        builderTarget={target}
        turnId={msg.turnId}
      />
    ) : (
      <OpenClawStartBuildCard
        action={action}
        messageId={msg.id}
        autoRun={false}
        mission={null}
        budgetSpent={false}
        builderTarget={target}
      />
    );
  }

  if (receipt) {
    return (
      <>
        <OpenClawHistoricActionChip action={action} />
        <ActionCardStatus tone={receipt.outcome.status === "saved" ? "neutral" : "error"}>
          {describeQuickEditReceipt(receipt)}
        </ActionCardStatus>
      </>
    );
  }
  // A past build that is no longer the latest version may well have run: the
  // history keeps no receipt for it, so the chip stays neutral.
  if (action.type === "start_build" || state === "unknown") {
    return <OpenClawHistoricActionChip action={action} />;
  }
  return <OpenClawStaleProposalCard label={action.label || "Liten kodändring på sajten"} busy={state === "busy"} />;
}

function OpenClawStaleProposalCard({ label, busy }: { label: string; busy: boolean }) {
  const agent = useSajtagent();
  const [sendState, setSendState] = useState<"idle" | "sent" | "busy">("idle");
  const canAsk = Boolean(agent?.available) && !busy;
  const askAgain = () => {
    if (!agent || useOpenClawStore.getState().isStreaming) {
      setSendState("busy");
      return;
    }
    setSendState("sent");
    void agent.send(historicProposalRedoMessage(label), {
      ...HISTORIC_PROPOSAL_REDO_OPTIONS,
      onDispatchOutcome: (outcome) => {
        if (outcome === "not-started") setSendState("busy");
      },
    });
  };
  return (
    <ActionCard
      panelClassName="min-w-0 rounded-2xl border border-white/10 bg-slate-900/50 p-3 text-slate-300"
      data-testid="openclaw-stale-proposal"
    >
      <ActionCardLabel
        icon={History}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-slate-400 uppercase"
      >
        Från tidigare session
      </ActionCardLabel>
      <ActionCardTitle>{label}</ActionCardTitle>
      <ActionCardText>{busy ? HISTORIC_PROPOSAL_BUSY_COPY : HISTORIC_PROPOSAL_STALE_COPY}</ActionCardText>
      {busy ? null : canAsk ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {sendState === "sent" ? (
            <ActionCardStatus tone="neutral">Alina gör om förslaget.</ActionCardStatus>
          ) : (
            <ActionCardButton kind="secondary" onClick={askAgain}>
              Be Alina göra om det
            </ActionCardButton>
          )}
          {sendState === "busy" ? (
            <ActionCardStatus tone="warning">Alina svarar på något annat just nu. Försök igen om en stund.</ActionCardStatus>
          ) : null}
        </div>
      ) : (
        <ActionCardText>Be Alina om ändringen igen, så lägger hon ett nytt förslag mot dagens version.</ActionCardText>
      )}
    </ActionCard>
  );
}

/**
 * Registersökning: agenten bad om träffar ur förslagskatalogen, eller om
 * shadcn-katalogens register (`search_registries`). Sökningen utförs av
 * `SajtagentProvider`; det här är kvittensen på vad som söktes.
 */
function OpenClawSearchComponentsChip({
  action,
}: { action: OpenClawSearchComponentsAction | OpenClawSearchRegistriesAction }) {
  const isBuilder = useIsBuilderAppearance();
  const directory = action.type === "search_registries";
  const scope = !directory && action.registries?.length ? ` (${action.registries.join(", ")})` : "";
  return (
    <div
      className={
        isBuilder
          ? BUILDER_CHIP_CLASS
          : "min-w-0 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2 text-slate-200"
      }
      data-testid={directory ? "openclaw-search-registries" : "openclaw-search-components"}
    >
      <p
        className={
          isBuilder
            ? BUILDER_CHIP_LABEL_CLASS
            : "text-[11px] font-medium tracking-[0.16em] text-slate-300/80 uppercase"
        }
      >
        {isBuilder ? <FileSearch aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {directory ? "Söker i registerkatalogen" : "Söker i registren"}
      </p>
      <p
        className={
          isBuilder
            ? "text-foreground mt-0.5 truncate text-[11px] leading-5"
            : "mt-0.5 truncate text-[11px] leading-5 text-slate-200"
        }
      >
        {action.queries.join(", ")}{scope}
      </p>
    </div>
  );
}

/**
 * Kodnavigering: agenten bad om filer. Själva läsningen utförs av
 * `SajtagentProvider` (hämtar innehållet och skickar en intern tur); det här
 * är bara en synlig kvittens så användaren ser vad som lästes.
 */
function OpenClawReadFilesChip({ action }: { action: OpenClawReadFilesAction }) {
  const isBuilder = useIsBuilderAppearance();
  return (
    <div
      className={
        isBuilder
          ? BUILDER_CHIP_CLASS
          : "min-w-0 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2 text-slate-200"
      }
      data-testid="openclaw-read-files"
    >
      <p
        className={
          isBuilder
            ? BUILDER_CHIP_LABEL_CLASS
            : "text-[11px] font-medium tracking-[0.16em] text-slate-300/80 uppercase"
        }
      >
        {isBuilder ? <FileSearch aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        Läser {action.paths.length === 1 ? "fil" : `${action.paths.length} filer`}
      </p>
      <p
        className={
          isBuilder
            ? "text-foreground mt-0.5 truncate font-mono text-[11px] leading-5"
            : "mt-0.5 truncate font-mono text-[11px] leading-5 text-slate-200"
        }
      >
        {action.paths.map((path) => describeReadFileRange(path, action.ranges?.[path])).join(", ")}
      </p>
      {action.reason ? (
        <p
          className={
            isBuilder
              ? "text-muted-foreground mt-0.5 text-xs leading-5"
              : "mt-0.5 text-xs leading-5 text-slate-300"
          }
        >
          {action.reason}
        </p>
      ) : null}
    </div>
  );
}

/** B4: kvittensen på att Alina läser ett blocks källa. Källan själv visas aldrig här. */
function OpenClawViewComponentChip({ action }: { action: OpenClawViewComponentAction }) {
  const isBuilder = useIsBuilderAppearance();
  return (
    <div
      className={isBuilder ? BUILDER_CHIP_CLASS : "min-w-0 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2 text-slate-200"}
      data-testid="openclaw-view-component"
    >
      <p className={isBuilder ? BUILDER_CHIP_LABEL_CLASS : "text-[11px] font-medium tracking-[0.16em] text-slate-300/80 uppercase"}>
        {isBuilder ? <FileSearch aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        Läser blockets källa
      </p>
      <p className={isBuilder ? "text-foreground mt-0.5 truncate font-mono text-[11px] leading-5" : "mt-0.5 truncate font-mono text-[11px] leading-5 text-slate-200"}>
        {action.id}
      </p>
    </div>
  );
}

const WEB_LOOKUP_LABEL: Record<OpenClawWebLookupAction["type"], string> = {
  search_web: "Söker på webben",
  read_source_page: "Läser en webbsida",
  check_domain: "Kollar domännamn",
};

/**
 * B1/B5: Alinas webb- och domänuppslag. `SajtagentProvider` gör uppslaget;
 * en sidläsning som kunden inte själv pekat ut väntar här på kundens val.
 */
function OpenClawWebLookupChip({ action, messageId }: { action: OpenClawWebLookupAction; messageId: string }) {
  const isBuilder = useIsBuilderAppearance();
  const awaitsApproval = useSourcePageApprovalPending(messageId);
  const detail = action.type === "search_web" ? action.query
    : action.type === "read_source_page" ? action.url : action.domains.join(", ");
  return (
    <div
      className={isBuilder ? BUILDER_CHIP_CLASS : "min-w-0 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2 text-slate-200"}
      data-testid="openclaw-web-lookup"
    >
      <p className={isBuilder ? BUILDER_CHIP_LABEL_CLASS : "text-[11px] font-medium tracking-[0.16em] text-slate-300/80 uppercase"}>
        {isBuilder ? <Globe aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {awaitsApproval ? "Alina vill läsa en webbsida" : WEB_LOOKUP_LABEL[action.type]}
      </p>
      <p className={isBuilder ? "text-foreground mt-0.5 truncate font-mono text-[11px] leading-5" : "mt-0.5 truncate font-mono text-[11px] leading-5 text-slate-200"}>
        {detail}
      </p>
      {action.reason ? (
        <p className={isBuilder ? "text-muted-foreground mt-0.5 text-xs leading-5" : "mt-0.5 text-xs leading-5 text-slate-300"}>
          {action.reason}
        </p>
      ) : null}
      {awaitsApproval ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => decideSourcePage(messageId, true)}>
            Läs sidan
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => decideSourcePage(messageId, false)}>
            Hoppa över
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** H11: «app/page.tsx (rad 141–)» när agenten läser ett utsnitt. */
function describeReadFileRange(path: string, range?: { startLine?: number; endLine?: number }): string {
  if (!range) return path;
  return `${path} (rad ${range.startLine ?? 1}–${range.endLine ?? ""})`;
}

/**
 * H11: kodsökning. Sökningen utförs av `SajtagentProvider` i versionens
 * ägarverifierade filer; det här är kvittensen på vad som söktes.
 */
function OpenClawSearchCodeChip({ action }: { action: OpenClawSearchCodeAction }) {
  const isBuilder = useIsBuilderAppearance();
  return (
    <div
      className={
        isBuilder
          ? BUILDER_CHIP_CLASS
          : "min-w-0 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2 text-slate-200"
      }
      data-testid="openclaw-search-code"
    >
      <p
        className={
          isBuilder
            ? BUILDER_CHIP_LABEL_CLASS
            : "text-[11px] font-medium tracking-[0.16em] text-slate-300/80 uppercase"
        }
      >
        {isBuilder ? <FileSearch aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        Söker i koden
      </p>
      <p
        className={
          isBuilder
            ? "text-foreground mt-0.5 truncate font-mono text-[11px] leading-5"
            : "mt-0.5 truncate font-mono text-[11px] leading-5 text-slate-200"
        }
      >
        {action.query}
        {action.paths?.length ? ` i ${action.paths.join(", ")}` : ""}
      </p>
    </div>
  );
}

/**
 * Kort för ett action-block som avvisades redan i parsningen. Det bär ingen
 * action och har inga knappar — rent informativt, så inget kan köras den här
 * vägen. Alternativet vore att blocket försvinner spårlöst ur texten.
 */
function OpenClawRejectedActionCard({ reason }: { reason: string }) {
  const isBuilder = useIsBuilderAppearance();
  return (
    <ActionCard
      tone="destructive"
      panelClassName="min-w-0 rounded-2xl border border-rose-400/20 bg-slate-900/70 p-3 text-slate-100"
    >
      <ActionCardLabel
        icon={AlertTriangle}
        tone="destructive"
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-rose-200/80 uppercase"
      >
        Förslaget kunde inte tolkas
      </ActionCardLabel>
      <p
        className={
          isBuilder
            ? "text-foreground mt-2 text-xs leading-5 wrap-break-word"
            : "mt-1 text-xs leading-5 wrap-break-word text-rose-300"
        }
      >
        {reason}
      </p>
    </ActionCard>
  );
}


function OpenClawFillTextFieldCard({
  action,
  messageId,
  builderTarget,
}: {
  action: OpenClawFillTextFieldAction;
  messageId: string;
  builderTarget: OpenClawBuilderTarget | null;
}) {
  const [actionState, setActionState] = useState<
    "pending" | "sending" | "approved" | "sent" | "declined" | "failed"
  >("pending");
  const [actionError, setActionError] = useState<string | null>(null);
  const sendInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const scopeKeyRef = useRef(useOpenClawStore.getState().scopeKey);
  const targetRef = useRef(builderTarget);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const targetContext = getOpenClawTextFieldContext(action.target);
  const actionLabel = action.label || targetContext?.label || action.target;
  const canSendDirect =
    action.target === OPENCLAW_BUILDER_CHAT_TARGET && getBuilderBridge() !== null;

  const handleApprove = () => {
    const result = applyOpenClawTextFieldAction(action);
    if (!result.ok) {
      setActionState("failed");
      setActionError(result.error ?? "Kunde inte fylla fältet.");
      return;
    }
    recordOpenClawPreparedFill(action, resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId));
    setActionState("approved");
    setActionError(null);
  };

  const handleSendDirect = async () => {
    if (sendInFlightRef.current) return;
    sendInFlightRef.current = true;
    setActionState("sending");
    setActionError(null);
    try {
      const buildOrder = resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId);
      recordOpenClawPreparedFill(action, buildOrder);
      let accepted = false;
      const result = await sendViaBuilderBridge(action.value, {
        sourceImageUrls: action.sourceImageUrls,
        buildOrder,
        expectedTarget: targetRef.current,
        isCancelled: () =>
          !mountedRef.current || useOpenClawStore.getState().scopeKey !== scopeKeyRef.current,
        // Kvittot visas när buildern tagit emot turen, inte när bygget är klart.
        onAccepted: () => {
          accepted = true;
          if (mountedRef.current) setActionState("sent");
        },
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setActionState("failed");
        setActionError(result.error);
        return;
      }
      const rejection = describeRejectedOutcome(result.outcome, accepted);
      if (rejection) {
        setActionState("failed");
        setActionError(rejection);
        return;
      }
      setActionState("sent");
    } finally {
      sendInFlightRef.current = false;
    }
  };

  const handleDecline = () => {
    setActionState("declined");
    setActionError(null);
  };

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-cyan-400/20 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={PenLine}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-cyan-200/80 uppercase"
      >
        Fältförslag
      </ActionCardLabel>
      <ActionCardTitle>{actionLabel}</ActionCardTitle>
      <ActionCardText>
        {targetContext?.canWrite === false
          ? "Fältet är låst just nu. Om det blir skrivbart kan du prova igen."
          : "Jag kan lägga in den här texten i fältet när du godkänner."}
      </ActionCardText>
      <ActionCardInset>{action.value}</ActionCardInset>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {actionState === "pending" ? (
          <>
            {canSendDirect ? (
              <ActionCardButton
                kind="primary"
                onClick={() => void handleSendDirect()}
                panelClassName="rounded-full bg-cyan-300 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-200"
              >
                Skicka till buildern
              </ActionCardButton>
            ) : null}
            <ActionCardButton
              kind={canSendDirect ? "secondary" : "primary"}
              onClick={handleApprove}
              disabled={targetContext?.canWrite === false}
              panelClassName={cn(
                "rounded-full px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                canSendDirect
                  ? "border border-white/10 text-slate-200 hover:bg-white/5"
                  : "bg-cyan-300 text-slate-950 hover:bg-cyan-200",
              )}
            >
              {canSendDirect ? "Lägg i fältet" : "Godkänn och fyll"}
            </ActionCardButton>
            <ActionCardButton kind="quiet" onClick={handleDecline}>
              Avvisa
            </ActionCardButton>
          </>
        ) : null}

        {actionState === "approved" ? (
          <ActionCardStatus tone="success">
            Texten lades in i {actionLabel.toLowerCase()}.
          </ActionCardStatus>
        ) : null}

        {actionState === "sending" ? (
          <ActionCardStatus tone="pending">Skickar till buildern…</ActionCardStatus>
        ) : null}

        {actionState === "sent" ? (
          <ActionCardStatus tone="success">Skickad till buildern — bygget startar.</ActionCardStatus>
        ) : null}

        {actionState === "declined" ? (
          <ActionCardStatus tone="neutral">Förslaget avvisades.</ActionCardStatus>
        ) : null}

        {actionState === "failed" ? (
          <>
            <ActionCardStatus tone="error">
              {actionError ?? "Kunde inte fylla fältet."}
            </ActionCardStatus>
            {canSendDirect ? (
              <ActionCardButton kind="secondary" onClick={() => void handleSendDirect()}>
                Försök igen
              </ActionCardButton>
            ) : null}
          </>
        ) : null}
      </div>
    </ActionCard>
  );
}

/**
 * Arming-handshake card (Mode A). This card NEVER arms autonomy by itself — a
 * mandate is created only from the USER's explicit directive (handled in
 * useOpenClawChat). The assistant's `start_bug_hunt` action is treated purely as
 * a visible confirmation of an already-active, user-created mandate. This blocks
 * a hallucinated / prompt-injected assistant action from authorizing auto-sends
 * when the user never armed the run.
 */
function OpenClawStartBugHuntCard({
  action,
  armedAutonomyGranted,
}: {
  action: OpenClawStartBugHuntAction;
  armedAutonomyGranted: boolean;
}) {
  const armedMandate = useOpenClawStore((s) => s.armedMandate);

  if (!armedAutonomyGranted) {
    return (
      <OpenClawPowerOffNotice>
        Alina får inte agera direkt just nu. Tryck in sköldknappen i chattens topprad och
        kryssa i &quot;Agerar direkt&quot; om du vill tillåta det.
      </OpenClawPowerOffNotice>
    );
  }

  const active = isMandateActive(armedMandate);

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-fuchsia-400/25 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={ShieldCheck}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-fuchsia-200/80 uppercase"
      >
        {armedMandate?.mode === "review_next" ? "Armerad granskning" : "Armerad bug-hunt"}
      </ActionCardLabel>
      <ActionCardTitle>
        {active
          ? describeMandate(armedMandate)
          : "Inget aktivt mandat — armera genom att uttryckligen be om det (t.ex. \u201dgör 5 follow-ups och buggranska\u201d)."}
      </ActionCardTitle>
      {action.reason ? <ActionCardText>{action.reason}</ActionCardText> : null}
      {active ? (
        <ActionCardText panelClassName="mt-1 text-[11px] text-slate-400">
          Skriv &quot;stopp&quot; när som helst för att avbryta.
        </ActionCardText>
      ) : null}
    </ActionCard>
  );
}

/**
 * Armed-autonomy auto-send card (Mode A). Rendered only when the armed-autonomy
 * power is granted and a user-armed mandate is active. On mount it fills the builder prompt, waits
 * for the real send button to become enabled, clicks it, and consumes one step
 * of the mandate. OpenClaw never writes files — it drives the same visible send
 * the user would click. Bounded by the mandate counter; no manual approval in
 * armed mode (the user already armed it), but it still respects a disabled/busy
 * composer and gives up after a short window.
 */
function OpenClawArmedSendCard({
  action,
  messageId,
  builderTarget,
}: {
  action: OpenClawFillTextFieldAction;
  messageId: string;
  builderTarget: OpenClawBuilderTarget | null;
}) {
  const setArmedMandate = useOpenClawStore((s) => s.setArmedMandate);
  const setArmedContinuation = useOpenClawStore((s) => s.setArmedContinuation);
  const armedMandate = useOpenClawStore((s) => s.armedMandate);
  const scopeKey = useRef(useOpenClawStore.getState().scopeKey).current;
  const attemptKey = useRef(JSON.stringify([
    scopeKey,
    builderTarget?.chatId ?? null,
    builderTarget?.versionId ?? null,
    messageId,
  ])).current;
  const [state, setState] = useState<"sending" | "sent" | "failed">(
    consumedArmedSends.has(messageId)
      ? "sent"
      : (armedSendAttempts.get(attemptKey)?.state ?? "sending"),
  );
  const [error, setError] = useState<string | null>(
    armedSendAttempts.get(attemptKey)?.error ?? null,
  );
  const [retryNonce, setRetryNonce] = useState(0);
  const sendInFlightRef = useRef(false);

  // SM-026: `action` kommer från förälderns parse och kan byta objektidentitet
  // vid omrendering (t.ex. medan streamen fortfarande fyller på content). Låg
  // den i dependency-listan körde varje identitetsbyte cleanup och dödade
  // retryloopen före MAX_ATTEMPTS. Effekten nycklas därför på messageId/retry
  // och läser senaste action via ref: en ren omrendering får aldrig avbryta en
  // pågående auto-send.
  const actionRef = useRef(action);
  useEffect(() => {
    actionRef.current = action;
  }, [action]);
  const targetRef = useRef(builderTarget);
  useEffect(() => {
    targetRef.current = builderTarget;
  }, [builderTarget]);

  useEffect(() => {
    // Idempotency across remounts (Bugbot): if this message's action already
    // auto-sent in this session, never fire (or consume a mandate step) again.
    // Initial state is already "sent" in that case, so just bail without firing.
    if (consumedArmedSends.has(messageId)) return;
    const existingAttempt = armedSendAttempts.get(attemptKey);
    if (existingAttempt && (existingAttempt.state !== "failed" || retryNonce === 0)) {
      let mounted = true;
      sendInFlightRef.current = existingAttempt.state === "sending";
      void existingAttempt.finished.then(() => {
        if (!mounted) return;
        sendInFlightRef.current = false;
        setState(existingAttempt.state);
        setError(existingAttempt.error);
      });
      return () => {
        mounted = false;
        sendInFlightRef.current = false;
      };
    }
    let finish = () => {};
    const attempt: ArmedSendAttempt = {
      state: "sending",
      error: null,
      dispatched: false,
      finished: new Promise<void>((resolve) => { finish = resolve; }),
      finish: () => finish(),
    };
    armedSendAttempts.set(attemptKey, attempt);
    sendInFlightRef.current = true;

    let cancelled = false;
    let authorityCancelled = false;
    let attempts = 0;
    const MAX_ATTEMPTS = 25; // ~2.5s waiting for React to enable the send button
    let timer: ReturnType<typeof setTimeout> | null = null;
    const mandateCreatedAt = useOpenClawStore.getState().armedMandate?.createdAt ?? null;
    const expectedTarget = targetRef.current;
    const isAuthorityCancelled = () => {
      const live = useOpenClawStore.getState();
      return (
        authorityCancelled ||
        live.scopeKey !== scopeKey ||
        !readOpenClawPowers().armedAutonomy ||
        !isMandateActive(live.armedMandate) ||
        live.armedMandate?.mode !== "followups" ||
        live.armedMandate.createdAt !== mandateCreatedAt
      );
    };
    const isCancelled = () => cancelled || isAuthorityCancelled();
    // Revoking and restoring a grant while the card is absent must not revive
    // authority for a dispatch whose receipt is still pending.
    const unsubscribeAuthority = useOpenClawStore.subscribe(() => {
      if (isAuthorityCancelled()) authorityCancelled = true;
    });
    const finishAttempt = (nextState: "sent" | "failed", message: string | null = null) => {
      unsubscribeAuthority();
      attempt.state = nextState;
      attempt.error = message;
      attempt.finish();
      if (cancelled) return;
      sendInFlightRef.current = false;
      setState(nextState);
      setError(message);
    };

    // Consume authority only after dispatch has a positive receipt. Bridge
    // sends carry their exact outcome; the legacy DOM path has only the
    // synchronous click receipt and lets the wrapped composer bind the watch.
    const markSent = (continuation: ReturnType<typeof createArmedContinuationWatch>) => {
      // Accepted sends remain consumed even if their card unmounted, or the
      // authority was revoked while the receipt was pending. Only a still-live
      // mandate may spend a step or register a continuation.
      consumedArmedSends.add(messageId);
      finishAttempt("sent");
      if (isAuthorityCancelled()) return;
      const nextMandate = consumeMandateStep(useOpenClawStore.getState().armedMandate);
      setArmedMandate(nextMandate);
      // Only while the mandate still authorizes another step — an exhausted
      // mandate must end here, not wake OpenClaw one more time.
      if (nextMandate) {
        setArmedContinuation(continuation);
      }
    };

    const markFailed = (message: string) => {
      finishAttempt("failed", message);
    };

    // Builder bridge (the unified chat): no DOM fill, no overwritten draft —
    // the same wrapped `sendMessage` the composer uses, straight from here.
    const sendThroughBridge = async () => {
      try {
        const currentAction = actionRef.current;
        const snapshotAtSend = readBuilderTurnSnapshot();
        const buildOrder = resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId);
        recordOpenClawPreparedFill(currentAction, buildOrder);
        const result = await sendViaBuilderBridge(currentAction.value, {
          sourceImageUrls: currentAction.sourceImageUrls,
          buildOrder,
          expectedTarget,
          isCancelled,
          onDispatch: () => { attempt.dispatched = true; },
        });
        if (!result.ok) {
          markFailed(result.error);
          return;
        }
        const rejection = describeRejectedOutcome(result.outcome);
        if (rejection) {
          markFailed(rejection);
          return;
        }
        // This caller awaited its own exact bridge send, so it can confirm the
        // continuation directly after `started`/`settled`. Sequence 0 is the
        // reserved marker for this direct, already-settled bridge receipt.
        markSent({
          ...createArmedContinuationWatch(snapshotAtSend),
          sendSeq: 0,
          sendOutcome: result.outcome.status,
        });
      } finally {
        sendInFlightRef.current = false;
      }
    };

    // All state updates run inside async callbacks (never synchronously in the
    // effect body) so we don't trigger cascading renders.
    const begin = () => {
      if (isCancelled()) {
        sendInFlightRef.current = false;
        markFailed("Sändningen avbröts.");
        return;
      }
      if (getBuilderBridge()) {
        void sendThroughBridge();
        return;
      }
      const fill = applyOpenClawTextFieldAction(actionRef.current);
      if (!fill.ok) {
        sendInFlightRef.current = false;
        markFailed(fill.error ?? "Kunde inte fylla fältet.");
        return;
      }
      recordOpenClawPreparedFill(actionRef.current, resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId));
      timer = setTimeout(trySend, 100);
    };

    const trySend = () => {
      if (isCancelled()) {
        sendInFlightRef.current = false;
        markFailed("Sändningen avbröts.");
        return;
      }
      attempts += 1;
      if (isOpenClawSendReady(actionRef.current.target)) {
        const result = triggerOpenClawSend(actionRef.current.target);
        if (result.ok) {
          attempt.dispatched = true;
          // Mark consumed BEFORE state/mandate updates so a remount triggered by
          // the resulting re-render can't replay this same auto-send. The watch
          // registers without a send id; the send this click just started binds
          // its own once it reaches the builder.
          sendInFlightRef.current = false;
          markSent(createArmedContinuationWatch(readBuilderTurnSnapshot()));
          return;
        }
      }
      if (attempts >= MAX_ATTEMPTS) {
        sendInFlightRef.current = false;
        markFailed("Send-knappen blev aldrig klar (composern kan vara upptagen).");
        return;
      }
      timer = setTimeout(trySend, 100);
    };

    timer = setTimeout(begin, 0);
    return () => {
      authorityCancelled = isAuthorityCancelled();
      cancelled = true;
      sendInFlightRef.current = false;
      if (timer) clearTimeout(timer);
      // Before dispatch there is no external work to protect. Release now so
      // StrictMode/remount and a cancelled busy wait cannot strand the claim.
      if (!attempt.dispatched && attempt.state === "sending") {
        if (armedSendAttempts.get(attemptKey) === attempt) armedSendAttempts.delete(attemptKey);
        finishAttempt("failed", "Sändningen avbröts.");
      }
    };
  }, [setArmedMandate, setArmedContinuation, messageId, retryNonce, attemptKey, scopeKey]);

  const handleRetry = () => {
    if (sendInFlightRef.current || consumedArmedSends.has(messageId)) return;
    setError(null);
    setState("sending");
    setRetryNonce((value) => value + 1);
  };

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-fuchsia-400/25 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={ShieldCheck}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-fuchsia-200/80 uppercase"
      >
        Armerad autonomi · auto-send
      </ActionCardLabel>
      <ActionCardTitle>{action.label || "Skickar follow-up i buildern"}</ActionCardTitle>
      <ActionCardInset>{action.value}</ActionCardInset>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state === "sending" ? (
          <ActionCardStatus tone="pending">Fyller fältet och skickar…</ActionCardStatus>
        ) : null}
        {state === "sent" ? (
          <ActionCardStatus tone="success">
            {armedMandate && armedMandate.remaining > 0
              ? `Skickad till buildern. Mandatet har ${armedMandate.remaining} steg kvar — jag fortsätter automatiskt när bygget är klart.`
              : "Skickad till buildern. Mandatet är slut, så jag stannar här."}
          </ActionCardStatus>
        ) : null}
        {state === "failed" ? (
          <>
            <ActionCardStatus tone="error">
              {error ?? "Kunde inte skicka automatiskt."}
            </ActionCardStatus>
            <ActionCardButton kind="secondary" onClick={handleRetry}>
              Försök igen
            </ActionCardButton>
          </>
        ) : null}
      </div>
    </ActionCard>
  );
}

/**
 * Direct build (`start_build`). When the turn carries the agent's action
 * consent (`agent-action-consent.ts`) and the mission has budget left, it
 * runs on mount through the builder bridge; otherwise it is a card the user
 * approves. Never spends a mandate step and never registers a continuation
 * watch — the post-build digest (SajtagentProvider) wakes the agent when the
 * turn is done, and carries the mission on when this card started the build.
 */
function OpenClawStartBuildCard({
  action,
  messageId,
  autoRun: autoRunNow,
  mission,
  budgetSpent,
  builderTarget,
}: {
  action: OpenClawStartBuildAction;
  messageId: string;
  autoRun: boolean;
  /** The mission this reply belongs to — its budget pays for this build. */
  mission: AgentMission | null;
  /** The mission's automatic steps are used up, so this is a proposal. */
  budgetSpent: boolean;
  builderTarget: OpenClawBuilderTarget | null;
}) {
  const autoRunKey = `start_build:${messageId}`;
  const autoRun = useLatchedAutoRun(autoRunKey, autoRunNow);
  const [state, setState] = useState<"pending" | "sending" | "sent" | "failed">(() => {
    // Senaste körningen vinner: ett lyckat nytt försök efter ett misslyckat
    // automatiskt bygge ska inte visa det gamla felet efter en ommontering.
    const run = startBuildRuns.get(messageId);
    if (run?.state === "failed") return "failed";
    if (run?.state === "done" || consumedStartBuilds.has(messageId)) return "sent";
    if (run) return "sending";
    const attempt = missionAutoRuns.get(autoRunKey);
    if (attempt) {
      return attempt.state === "done" ? "sent" : attempt.state === "failed" ? "failed" : "sending";
    }
    return autoRun ? "sending" : "pending";
  });
  const [error, setError] = useState<string | null>(() => {
    const run = startBuildRuns.get(messageId);
    return run ? run.error : missionAutoRuns.get(autoRunKey)?.error ?? null;
  });
  const approveInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const scopeKeyRef = useRef(useOpenClawStore.getState().scopeKey);
  const targetRef = useRef(builderTarget);
  const actionRef = useRef(action);
  useEffect(() => {
    actionRef.current = action;
  }, [action]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runStartBuild = async (automatic: boolean): Promise<AgentActionResult> => {
    const prompt = actionRef.current.prompt;
    const scopeKey = scopeKeyRef.current;
    // An automatic build belongs to the message and survives a remount; what
    // stops it is lost authority (chat switched, power withdrawn, consent
    // revoked by «stopp» or Fråga). A manual one belongs to the click.
    const cancelled = () =>
      useOpenClawStore.getState().scopeKey !== scopeKey ||
      (automatic
        ? !readOpenClawPowers().armedAutonomy ||
          !isAgentActionConsentLive(useOpenClawStore.getState().messages, messageId, "start_build")
        : !mountedRef.current);
    if (cancelled()) {
      return {
        ok: false,
        error: automatic
          ? "Det automatiska byggmedgivandet gäller inte längre."
          : "Sändningen avbröts.",
      };
    }
    const trackedMissionTurnId = automatic ? (mission?.turnId ?? null) : null;
    const buildOrder = resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId, actionRef.current.references);
    if (getBuilderBridge()) {
      let accepted = false;
      const result = await sendViaBuilderBridge(prompt, {
        sourceImageUrls: actionRef.current.sourceImageUrls,
        buildOrder,
        expectedTarget: targetRef.current,
        isCancelled: cancelled,
        // Marked at dispatch, so the stream this send starts always begins
        // after the mark (`takeMissionContinuation`).
        onDispatch: () => {
          if (trackedMissionTurnId) markMissionAwaitingResult(trackedMissionTurnId, scopeKey, undefined, messageId);
        },
        // Bryggans löfte löser först när hela bygget är klart. Kortet stod
        // därför på «Skickar till buildern…» under bygget och sa «startat»
        // först när det var över. Builderns mottagande är startkvittot.
        onAccepted: () => {
          accepted = true;
          consumedStartBuilds.add(messageId);
          if (mountedRef.current) setState("sent");
        },
      });
      // The bridge resolves with the builder's own verdict (`SendMessageOutcome`):
      // a refusal (credits, stale base, F3 gate) must not read as «started».
      const rejection = result.ok ? describeRejectedOutcome(result.outcome, accepted) : result.error;
      if (rejection) {
        // Avbrutet eller misslyckat efter start: kortet går att försöka om.
        if (accepted) consumedStartBuilds.delete(messageId);
        if (trackedMissionTurnId) clearMissionAwaitingResult(trackedMissionTurnId);
        return { ok: false, error: rejection };
      }
      // Först builderns accepterade kvitto får göra actionen förbrukad. Ett
      // throw/avslag lämnar kortet återförsökbart utan falskt startkvitto.
      if (trackedMissionTurnId && result.ok && result.outcome.status === "started" && result.outcome.versionId) {
        bindMissionResultVersion(trackedMissionTurnId, scopeKey, messageId, result.outcome.versionId);
      }
      consumedStartBuilds.add(messageId);
      return { ok: true };
    }
    // Outside the builder bridge: fall back to the composer DOM path.
    const fill = applyOpenClawTextFieldAction({
      type: "fill_text_field",
      target: OPENCLAW_BUILDER_CHAT_TARGET,
      value: prompt,
      focus: false,
    });
    if (!fill.ok)
      return { ok: false, error: fill.error ?? "Hittar ingen builder att skicka till." };
    recordOpenClawPreparedFill({
      type: "fill_text_field",
      target: OPENCLAW_BUILDER_CHAT_TARGET,
      value: prompt,
      sourceImageUrls: actionRef.current.sourceImageUrls,
    }, buildOrder);
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (cancelled()) return { ok: false, error: "Sändningen avbröts." };
      if (isOpenClawSendReady(OPENCLAW_BUILDER_CHAT_TARGET)) {
        const sent = triggerOpenClawSend(OPENCLAW_BUILDER_CHAT_TARGET);
        if (sent.ok) {
          consumedStartBuilds.add(messageId);
          return { ok: true };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { ok: false, error: "Send-knappen blev aldrig klar (composern kan vara upptagen)." };
  };
  // Varje körning, automatisk eller manuell, bokförs så att ett omonterat
  // kort kan läsa läget och få veta hur den slutade.
  const startBuild = (automatic: boolean): Promise<AgentActionResult> => {
    const result = runStartBuild(automatic);
    trackStartBuildRun(messageId, result);
    return result;
  };

  // The run is keyed on the message (`beginMissionAutoRun`): a remount finds
  // the same attempt instead of starting a second build or drawing twice from
  // the mission's budget.
  // Monterat om under ett pågående bygge (automatiskt eller manuellt): lyssna
  // på just den körningen, så ett avbrott eller fel efter starten når kortet
  // i stället för att det står kvar på «startat» utan «Försök igen».
  useEffect(() => {
    const run = startBuildRuns.get(messageId);
    if (!run || run.state !== "running") return;
    let mounted = true;
    void run.finished.then(() => {
      if (!mounted || startBuildRuns.get(messageId) !== run) return;
      setState(run.state === "done" ? "sent" : "failed");
      setError(run.error);
    });
    return () => {
      mounted = false;
    };
  }, [messageId]);

  useEffect(() => {
    if (!autoRun) return;
    if (consumedStartBuilds.has(messageId)) return;
    let mounted = true;
    const attempt = beginMissionAutoRun(autoRunKey, mission, () => startBuild(true));
    if (!attempt) {
      // Another reply used the mission's last step first — this one is a proposal.
      const timer = setTimeout(() => {
        if (mounted) setState("pending");
      }, 0);
      return () => {
        mounted = false;
        clearTimeout(timer);
      };
    }
    void attempt.finished.then(() => {
      if (!mounted) return;
      setState(attempt.state === "done" ? "sent" : "failed");
      setError(attempt.error);
    });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the message, not the parsed action object
  }, [messageId, autoRun]);

  const handleApprove = async () => {
    if (approveInFlightRef.current || (state !== "pending" && state !== "failed")) return;
    approveInFlightRef.current = true;
    setState("sending");
    setError(null);
    try {
      const result = await startBuild(false);
      if (!mountedRef.current) return;
      if (result.ok) {
        setState("sent");
      } else {
        setState("failed");
        setError(result.error);
      }
    } finally {
      approveInFlightRef.current = false;
    }
  };

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-fuchsia-400/25 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={Hammer}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-fuchsia-200/80 uppercase"
      >
        {autoRun ? "Direktbygg" : "Byggförslag"}
      </ActionCardLabel>
      <ActionCardTitle>{action.label || "Starta ett bygge i buildern"}</ActionCardTitle>
      {action.reason ? <ActionCardText>{action.reason}</ActionCardText> : null}
      {budgetSpent && state === "pending" ? (
        <ActionCardText>{MISSION_BUDGET_SPENT_COPY}</ActionCardText>
      ) : null}
      <ActionCardDisclosure
        summary="Visa byggprompten"
        panelClassName="mt-2 rounded-xl border border-white/10 bg-black/20 p-2"
        panelBodyClassName="mt-1 max-h-40 overflow-x-hidden overflow-y-auto font-sans text-xs leading-5 wrap-break-word whitespace-pre-wrap text-slate-200"
      >
        {action.prompt}
      </ActionCardDisclosure>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state === "pending" ? (
          <>
            <ActionCardButton
              kind="primary"
              onClick={() => void handleApprove()}
              panelClassName="rounded-full bg-fuchsia-300 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-fuchsia-200"
            >
              Starta bygget
            </ActionCardButton>
            <ActionCardButton
              kind="quiet"
              onClick={() => {
                setState("failed");
                setError("Förslaget avböjdes.");
              }}
            >
              Avböj
            </ActionCardButton>
          </>
        ) : null}
        {state === "sending" ? (
          <ActionCardStatus tone="pending">Skickar till buildern…</ActionCardStatus>
        ) : null}
        {state === "sent" ? (
          <ActionCardStatus tone="success">Bygget är startat — följ det i byggkortet.</ActionCardStatus>
        ) : null}
        {state === "failed" ? (
          <>
            <ActionCardStatus tone="error">{error ?? "Kunde inte starta bygget."}</ActionCardStatus>
            <ActionCardButton kind="secondary" onClick={() => void handleApprove()}>
              Försök igen
            </ActionCardButton>
          </>
        ) : null}
      </div>
    </ActionCard>
  );
}

/**
 * The client autofix flow only repairs the LATEST version (useAutoFix silently
 * no-ops on an older selected version). Check before dispatch so the card never
 * reports a false success when the user is viewing version history (Codex P2).
 * Fail-open on network/unknown: useAutoFix re-checks latest itself, so we only
 * hard-block the clear "not latest" case.
 */
async function isLatestChatVersion(chatId: string, versionId: string): Promise<boolean> {
  try {
    const res = await fetch(`${engineChatBaseUrl(chatId)}/versions`);
    if (!res.ok) return true;
    const data = (await res.json().catch(() => null)) as {
      versions?: Array<{
        versionId?: string | null;
        id?: string | null;
        versionNumber?: number | null;
        createdAt?: string | null;
      }>;
    } | null;
    const versions = Array.isArray(data?.versions) ? data.versions : [];
    if (versions.length === 0) return true;
    const newest = sortEngineVersionsNewestFirst(versions)[0];
    const newestId = newest?.versionId || newest?.id || null;
    return !newestId || newestId === versionId;
  } catch {
    return true;
  }
}

function OpenClawRepairRequestCard({
  action,
  messageId,
  autoRun: autoRunNow,
  mission,
  budgetSpent,
  originatingTurnId,
  postBuildRepair,
}: {
  action: OpenClawRequestRepairAction;
  messageId: string;
  /** The turn carries the agent's action consent: the repair starts by itself. */
  autoRun: boolean;
  mission: AgentMission | null;
  budgetSpent: boolean;
  originatingTurnId?: string;
  postBuildRepair?: PostBuildRepairGrant;
}) {
  const autoRunKey = `request_repair:${messageId}`;
  const autoRun = useLatchedAutoRun(autoRunKey, autoRunNow);
  const [actionState, setActionState] = useState<
    "pending" | "working" | "approved" | "declined" | "failed"
  >(() => {
    const attempt = missionAutoRuns.get(autoRunKey);
    if (attempt) {
      return attempt.state === "done" ? "approved" : attempt.state === "failed" ? "failed" : "working";
    }
    return autoRun ? "working" : "pending";
  });
  const [actionError, setActionError] = useState<string | null>(
    () => missionAutoRuns.get(autoRunKey)?.error ?? null,
  );
  const scopeKeyRef = useRef(useOpenClawStore.getState().scopeKey);
  const approveInFlightRef = useRef(false);
  const target = readActiveBuilderTarget();
  const [savedVersionId, setSavedVersionId] = useState(() => missionAutoRuns.get(autoRunKey)?.versionId);
  const actionLabel = action.label || "Starta reparation av den här versionen";

  const startRepair = async (automatic: boolean): Promise<AgentActionResult> => {
    const scopeKey = scopeKeyRef.current;
    const current = readActiveBuilderTarget();
    if (!current) {
      return {
        ok: false,
        error: "Ingen aktiv version hittades. Öppna versionen i buildern och försök igen.",
      };
    }

    const matchesActiveTarget = () => {
      const active = readActiveBuilderTarget();
      return active?.chatId === current.chatId && active.versionId === current.versionId;
    };
    if (postBuildRepair && (current.chatId !== postBuildRepair.chatId ||
        current.versionId !== postBuildRepair.versionId)) {
      return { ok: false, error: "Byggresultatet hör till en annan version." };
    }

    // Codex P2: only the latest version can be repaired — block (don't fake
    // success) when an older version is selected.
    if (!(await isLatestChatVersion(current.chatId, current.versionId))) {
      return {
        ok: false,
        error:
          "Reparation kan bara startas på den senaste versionen. Välj den senaste versionen i historiken och försök igen.",
      };
    }

    // The version check awaited the network: a «stopp», a switch to Fråga or a
    // changed chat in the meantime must stop an automatic repair here.
    const canDispatchRepair = () => {
      const live = useOpenClawStore.getState();
      return live.scopeKey === scopeKey && matchesActiveTarget() &&
        (!automatic || (readOpenClawPowers().armedAutonomy &&
          isAgentActionConsentLive(live.messages, messageId, "request_repair")));
    };
    if (!canDispatchRepair()) {
      return { ok: false, error: "Det automatiska medgivandet gäller inte längre." };
    }

    // Reuse the vetted client repair flow: the builder's useAutoFix listener
    // picks this up (manual trigger), enriches context, runs the lease-/base-
    // bound repair, and produces a new version awaiting acceptance. OC never
    // writes files itself.
    const agentCustomerTurnId = originatingTurnId ?? mission?.turnId;
    if (postBuildRepair && !agentCustomerTurnId) {
      return { ok: false, error: "Reparationens ursprungliga kundtur saknas." };
    }
    if (automatic && mission) markMissionAwaitingResult(mission.turnId, scopeKey, undefined, messageId);
    const buildOrder = !postBuildRepair
      ? resolveAgentBuildOrder(useOpenClawStore.getState().messages, messageId)
      : null;
    const payload = {
      chatId: current.chatId,
      versionId: current.versionId,
      manual: true,
      reasons: ["openclaw_requested_repair"],
      ...(buildOrder && { buildOrder }),
      meta: { agentActionId: messageId, agentCustomerTurnId },
    };
    if (!postBuildRepair || !agentCustomerTurnId) {
      dispatchAutoFixEvent(payload);
      return { ok: true };
    }

    return new Promise<AgentActionResult>((resolve) => dispatchAutoFixEvent({
      ...payload,
      postBuildRepair: {
        filesRevision: postBuildRepair.filesRevision,
        diagnosis: postBuildRepair.diagnosis,
        execution: {
          agentCustomerTurnId, agentActionId: messageId, baseActionId: postBuildRepair.baseActionId,
          attemptId: automatic ? messageId : crypto.randomUUID(),
          trigger: automatic ? "automatic" : "explicit",
        },
      },
      canDispatch: canDispatchRepair,
      onComplete: (outcome) => {
        if (outcome?.status === "started" && outcome.versionId) {
          resolve({ ok: true, versionId: outcome.versionId });
        } else {
          if (automatic && mission) clearMissionAwaitingResult(mission.turnId, messageId);
          resolve({ ok: false, error: "Ingen sparad reparationsversion kunde bekräftas." });
        }
      },
    }));
  };

  // Keyed on the message (`beginMissionAutoRun`): a remount finds the same
  // attempt instead of dispatching a second repair.
  useEffect(() => {
    if (!autoRun) return;
    let mounted = true;
    const attempt = beginMissionAutoRun(autoRunKey, mission, () => startRepair(true));
    if (!attempt) {
      const timer = setTimeout(() => {
        if (mounted) setActionState("pending");
      }, 0);
      return () => {
        mounted = false;
        clearTimeout(timer);
      };
    }
    void attempt.finished.then(() => {
      if (!mounted) return;
      setActionState(attempt.state === "done" ? "approved" : "failed");
      setActionError(attempt.error);
      setSavedVersionId(attempt.versionId);
    });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the message, not the parsed action object
  }, [messageId, autoRun]);

  const handleApprove = async () => {
    if (approveInFlightRef.current) return;
    approveInFlightRef.current = true;
    setActionState("working");
    setActionError(null);
    try {
      const result = await startRepair(false);
      const attempt = missionAutoRuns.get(autoRunKey);
      if (result.ok) {
        if (attempt) {
          attempt.state = "done";
          attempt.error = null;
          attempt.versionId = result.versionId;
        }
        setSavedVersionId(result.versionId);
        setActionState("approved");
      } else {
        setActionState("failed");
        setActionError(result.error);
      }
    } finally {
      approveInFlightRef.current = false;
    }
  };

  const handleDecline = () => {
    setActionState("declined");
    setActionError(null);
  };

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-amber-400/20 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={Wrench}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-amber-200/80 uppercase"
      >
        {autoRun ? "Reparation" : "Reparationsförslag"}
      </ActionCardLabel>
      <ActionCardTitle>{actionLabel}</ActionCardTitle>
      <ActionCardText>
        {!target
          ? "Öppna en version i buildern först — reparation kan bara startas där."
          : autoRun
            ? "Jag startar en reparation av den aktiva versionen. Den körs som ett vanligt fix-pass och skapar en ny version — jag ändrar aldrig filer direkt."
            : "Jag kan starta en reparation av den aktiva versionen när du godkänner. Den körs som ett vanligt fix-pass och skapar en ny version som du sedan godkänner — jag ändrar aldrig filer direkt."}
      </ActionCardText>
      {action.reason ? <ActionCardInset>{action.reason}</ActionCardInset> : null}
      {budgetSpent && actionState === "pending" ? (
        <ActionCardText>{MISSION_BUDGET_SPENT_COPY}</ActionCardText>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {actionState === "pending" ? (
          <>
            <ActionCardButton
              kind="primary"
              onClick={() => void handleApprove()}
              disabled={!target}
              panelClassName="rounded-full bg-amber-300 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Godkänn och starta reparation
            </ActionCardButton>
            <ActionCardButton kind="quiet" onClick={handleDecline}>
              Avvisa
            </ActionCardButton>
          </>
        ) : null}

        {actionState === "working" ? (
          <ActionCardStatus tone="pending">Startar reparation…</ActionCardStatus>
        ) : null}

        {actionState === "approved" ? (
          <ActionCardStatus tone="success">
            {savedVersionId ? `Reparationen sparades som version ${savedVersionId}.` : "Reparation begärd för den senaste versionen."}
          </ActionCardStatus>
        ) : null}

        {actionState === "declined" ? (
          <ActionCardStatus tone="neutral">Förslaget avvisades.</ActionCardStatus>
        ) : null}

        {actionState === "failed" ? (
          <>
            <ActionCardStatus tone="error">
              {actionError ?? "Kunde inte starta reparationen."}
            </ActionCardStatus>
            {postBuildRepair && target?.chatId === postBuildRepair.chatId &&
                target.versionId === postBuildRepair.versionId ? (
              <ActionCardButton kind="secondary" onClick={() => void handleApprove()}>Försök igen</ActionCardButton>
            ) : null}
          </>
        ) : null}
      </div>
    </ActionCard>
  );
}

type QuickEditReceipt = { versionId: string; changedFiles: string[]; previewError?: string };
type QuickEditResult = { ok: true; applied: QuickEditReceipt } | { ok: false; error: string; retryable?: boolean };
const QUICK_EDIT_MAX_RETRIES = 4;
const QUICK_EDIT_RETRY_INTERVAL_MS = 3_000;

/** Kvitton för snabbändringar som körts direkt — ett ommonterat kort visar samma resultat. */
const quickEditReceipts = new Map<string, QuickEditReceipt>();
const quickEditRetryableActions = new Set<string>();
const quickEditTargets = new Map<string, NonNullable<Msg["builderTarget"]>>();

/**
 * Kort för `apply_quick_edit`: små exakta filändringar genom den befintliga
 * Fast Edit Lane-klienten (`quickEditChatFiles`).
 *
 * Bär turen Sajtagentens handlingsmedgivande (`agent-action-consent.ts`) körs
 * ändringen direkt och kortet blir ett kvitto (ägarbeslut 2026-11-20; tidigare
 * krävdes alltid ett klick). Annars — läget Fråga, en fråga, slut på uppdragets
 * steg, en rad från historiken — är det ett förslag att godkänna. Vakterna är
 * desamma på båda vägarna: versionen modellen såg är bas, filen måste finnas,
 * och en flyttad bas ger 409 i stället för en tyst skrivning.
 */
function OpenClawQuickEditCard({
  action,
  messageId,
  quickEditGranted,
  autoRun: autoRunNow,
  mission,
  budgetSpent,
  builderTarget,
  turnId,
}: {
  action: OpenClawApplyQuickEditAction;
  messageId: string;
  quickEditGranted: boolean;
  /** The turn carries the agent's action consent: the edit is applied directly. */
  autoRun: boolean;
  mission: AgentMission | null;
  budgetSpent: boolean;
  /** Builder-mål bundet när turen SKICKADES (versionen modellen såg), eller null. */
  builderTarget: Msg["builderTarget"];
  turnId?: string;
}) {
  const autoRunKey = `apply_quick_edit:${messageId}`;
  const autoRun = useLatchedAutoRun(autoRunKey, autoRunNow);
  const [actionState, setActionState] = useState<
    "pending" | "working" | "applied" | "declined" | "failed"
  >(() => {
    if (quickEditReceipts.has(autoRunKey)) return "applied";
    const attempt = missionAutoRuns.get(autoRunKey);
    if (attempt) {
      return attempt.state === "done" ? "applied" : attempt.state === "failed" ? "failed" : "working";
    }
    return autoRun ? "working" : "pending";
  });
  const [actionError, setActionError] = useState<string | null>(
    () => missionAutoRuns.get(autoRunKey)?.error ?? null,
  );
  const [retryable, setRetryable] = useState(() => quickEditRetryableActions.has(autoRunKey));
  const [applied, setApplied] = useState<QuickEditReceipt | null>(
    () => quickEditReceipts.get(autoRunKey) ?? null,
  );
  // Bind förslaget till versionen som var aktiv när TUREN SKICKADES — det är
  // den kod modellen faktiskt såg (Bugbot rond 7+8). En ändring senare får
  // inte tyst appliceras mot en annan bas: ops:en skickas med förslagets
  // version som bas + engineLatestKnownVersionId, så serverns stale-base-guard
  // svarar 409 om huvudet hunnit flytta (samma svenska copy som kodvyn).
  //
  // Fallback utan send-tidens mål (Bugbot rond 9): builder-kontexten muterar
  // window utan att OpenClaw-panelen re-renderar, så en render-ögonblicksbild
  // vore både för pessimistisk (knappen fastnar avstängd) och för optimistisk
  // (stale bas vid klick). Därför: hint-texten använder render-läsningen, men
  // knappen är alltid klickbar och SJÄLVA målet löses om när ändringen körs —
  // samma mönster som reparationskortet. Saknas mål då: tydligt fel, inget körs.
  const renderTarget = builderTarget ?? readActiveBuilderTarget();
  const actionLabel = action.label || "Liten kodändring på sajten";
  // Synkron dubbelklicksvakt (Bugbot): setActionState döljer knapparna först
  // efter re-render, så två snabba klick kan annars starta överlappande
  // POST:ar mot samma bas (forkad historik / förvirrande stale_base_version).
  const approveInFlightRef = useRef(false);
  const scopeKeyRef = useRef(useOpenClawStore.getState().scopeKey);
  const isBuilder = useIsBuilderAppearance();

  const runOps = async (automatic: boolean): Promise<QuickEditResult> => {
    const scopeKey = scopeKeyRef.current;
    // Send-tidens mål vinner; annars körtidens live-läsning (rond 9).
    const current = quickEditTargets.get(autoRunKey) ?? builderTarget ?? readActiveBuilderTarget();
    if (!current) {
      return {
        ok: false,
        error: "Ingen aktiv version hittades. Öppna versionen i buildern och försök igen.",
      };
    }
    quickEditTargets.set(autoRunKey, current);
    let baseFilesRevision = current.filesRevision;
    const lostAuthority = () => {
      const live = useOpenClawStore.getState();
      const index = live.messages.findIndex((message) => message.id === messageId);
      return live.scopeKey !== scopeKey || (automatic &&
        (!readOpenClawPowers().quickEdit || !isAgentActionConsentLive(live.messages, messageId, "apply_quick_edit") ||
          (index >= 0 && live.messages.slice(index + 1).some((message) => message.role === "user" && message.kind !== "internal"))));
    };
    const report = (outcome: BoundQuickEditReceipt["outcome"]) => recordQuickEditReceipt(current.chatId, scopeKey, {
      turnId, actionId: messageId, baseVersionId: current.versionId, baseFilesRevision, outcome,
    });
    const reject = (error: string, retryable = false, uncertain = false): QuickEditResult => {
      if (retryable) quickEditRetryableActions.add(autoRunKey);
      else quickEditRetryableActions.delete(autoRunKey);
      report({ status: uncertain ? "unknown" : "rejected", error });
      return { ok: false, error, retryable };
    };
    const cancelledMessage = "Det automatiska medgivandet gäller inte längre.";
    if (lostAuthority()) {
      return reject(cancelledMessage);
    }

    // Skicka aldrig medan byggaren arbetar i samma chatt: bygget sparar sin
    // version från sin gamla bas och skulle tappa ändringen (servern svarar
    // ändå 409 generation_in_progress). En automatisk körning väntar lika
    // länge som base_busy-försöken nedan. Därefter ingen «Försök igen»: ops:en
    // är bundna till den gamla versionen, så efter bygget måste Alina se den
    // nya versionen och föreslå ändringen igen.
    const builderBusy = () => {
      const bridge = getBuilderBridge();
      return bridge !== null && bridge.getChatId() === current.chatId && !bridge.canSend();
    };
    for (let wait = 0; automatic && builderBusy() && wait < QUICK_EDIT_MAX_RETRIES; wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, QUICK_EDIT_RETRY_INTERVAL_MS));
      if (lostAuthority()) return reject(cancelledMessage);
    }
    if (builderBusy()) return reject(AGENT_QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE);

    // Kontraktsvakt (Bugbot): replace_content på en okänd path skulle SKAPA en
    // ny fil server-side, men OC-kontraktet lovar "endast befintliga filer".
    // Verifiera därför mot versionens fillista innan något skrivs. Fail-closed:
    // kan listan inte hämtas genomförs ingen ändring.
    const replaceContentPaths = action.ops
      .filter((op) => op.kind === "replace_content")
      .map((op) => op.path);
    if (replaceContentPaths.length > 0) {
      let existingPaths: Set<string> | null = null;
      try {
        const res = await fetch(
          `${engineChatBaseUrl(current.chatId)}/files?versionId=${encodeURIComponent(current.versionId)}`,
        );
        const data = (await res.json().catch(() => null)) as {
          files?: Array<{ name?: unknown }>;
          filesRevision?: string | null;
        } | null;
        if (res.ok && Array.isArray(data?.files)) {
          if (data.filesRevision !== undefined) {
            if (baseFilesRevision !== undefined && data.filesRevision !== baseFilesRevision) {
              return reject(describeQuickEditHardError({ error: "stale_base_revision" }));
            }
            baseFilesRevision = data.filesRevision;
            quickEditTargets.set(autoRunKey, { ...current, filesRevision: baseFilesRevision });
          }
          existingPaths = new Set(
            data.files.map((f) => (typeof f.name === "string" ? f.name : "")).filter(Boolean),
          );
        }
      } catch {
        // fail-closed nedan
      }
      if (!existingPaths) {
        return reject("Kunde inte verifiera versionens filer. Försök igen om en stund.", true);
      }
      const missing = replaceContentPaths.filter((path) => !existingPaths.has(path));
      if (missing.length > 0) {
        return reject(`Filen finns inte i versionen: ${missing.join(", ")}. Be om nya filer i byggchatten.`);
      }
      // Fillistan hämtades över nätet: kontrollera medgivandet igen före skrivningen.
      if (lostAuthority()) {
        return reject(cancelledMessage);
      }
    }

    // Kör ops:en genom Fast Edit Lane med FÖRSLAGETS version som bas.
    // `engineLatestKnownVersionId` = samma version så serverns stale-base-
    // guard avvisar med 409 när chatten hunnit få en nyare version sedan
    // förslaget skrevs (samma trade-off som patchEngineChatFile dokumenterar).
    const sendEdit = () => quickEditChatFiles({
      chatId: current.chatId,
      baseVersionId: current.versionId,
      ...(baseFilesRevision !== undefined ? { baseFilesRevision } : {}),
      engineLatestKnownVersionId: current.versionId,
      ops: action.ops,
      summary: action.label,
      origin: "agent",
    });
    let result = await sendEdit();
    const retryDeadline = Date.now() + QUICK_EDIT_MAX_RETRIES * QUICK_EDIT_RETRY_INTERVAL_MS;
    for (let retry = 0; !result.ok && result.reason === "base_busy" && automatic && retry < QUICK_EDIT_MAX_RETRIES; retry += 1) {
      if (baseFilesRevision === undefined) baseFilesRevision = result.baseFilesRevision;
      if (baseFilesRevision === undefined || Date.now() + QUICK_EDIT_RETRY_INTERVAL_MS > retryDeadline) break;
      quickEditTargets.set(autoRunKey, { ...current, filesRevision: baseFilesRevision });
      await new Promise((resolve) => setTimeout(resolve, QUICK_EDIT_RETRY_INTERVAL_MS));
      if (lostAuthority()) return reject(cancelledMessage);
      const active = readActiveBuilderTarget();
      if (active && (active.chatId !== current.chatId || active.versionId !== current.versionId)) {
        return reject(describeQuickEditHardError({ error: "stale_base_version" }));
      }
      result = await sendEdit();
    }
    if (!result.ok) {
      if (baseFilesRevision === undefined && result.baseFilesRevision !== undefined) {
        baseFilesRevision = result.baseFilesRevision;
        quickEditTargets.set(autoRunKey, { ...current, filesRevision: baseFilesRevision });
      }
      if (result.uncertain) return reject("Kunde inte bekräfta om ändringen sparades. Kontrollera versionshistoriken.", false, true);
      if (result.reason === "generation_in_progress") return reject(AGENT_QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE);
      const busy = result.reason === "base_busy";
      return reject(busy ? "Versionen verifieras just nu. Försök igen när kontrollen är klar." : describeQuickEditHardError(result),
        (busy && baseFilesRevision !== undefined) || result.retryable === true && !busy);
    }
    if (result.baseFilesRevision !== undefined) baseFilesRevision = result.baseFilesRevision;
    quickEditRetryableActions.delete(autoRunKey);
    report({
      status: "saved",
      versionId: result.versionId,
      filesRevision: result.filesRevision,
      changedFiles: result.changedFiles,
      previewError: result.previewError?.slice(0, 2_000),
    });
    // Sync the builder (Bugbot P1): without this the builder keeps the
    // superseded base selected — the version list misses the new v.x row and
    // the NEXT quick edit gets a stale_base_version 409. The controller's
    // handleFilesSaved listener selects the new version and threads the
    // preview-session meta (no-restart fast path).
    dispatchQuickEditAppliedEvent({
      chatId: current.chatId,
      versionId: result.versionId,
      previewUrl: result.previewUrl,
      previewSessionId: result.previewSessionId,
      lifecycleToken: result.lifecycleToken,
      previewMode: result.previewMode,
      ...(result.previewError ? { previewError: result.previewError } : {}),
    });
    return {
      ok: true,
      applied: {
        versionId: result.versionId,
        changedFiles: result.changedFiles,
        previewError: result.previewError,
      },
    };
  };

  // Keyed on the message (`beginMissionAutoRun`): a remount finds the same
  // attempt instead of writing the same edit twice.
  useEffect(() => {
    if (!autoRun || quickEditReceipts.has(autoRunKey)) return;
    let mounted = true;
    const attempt = beginMissionAutoRun(autoRunKey, mission, async () => {
      const result = await runOps(true);
      if (result.ok) quickEditReceipts.set(autoRunKey, result.applied);
      return result.ok ? { ok: true } : result;
    });
    if (!attempt) {
      const timer = setTimeout(() => {
        if (mounted) setActionState("pending");
      }, 0);
      return () => {
        mounted = false;
        clearTimeout(timer);
      };
    }
    void attempt.finished.then(() => {
      if (!mounted) return;
      setRetryable(quickEditRetryableActions.has(autoRunKey));
      setApplied(quickEditReceipts.get(autoRunKey) ?? null);
      setActionState(attempt.state === "done" ? "applied" : "failed");
      setActionError(attempt.error);
    });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the message, not the parsed action object
  }, [messageId, autoRun]);

  if (!quickEditGranted && actionState === "pending") {
    return (
      <OpenClawPowerOffNotice>
        Snabbändringar är inaktiverade. Tryck in sköldknappen i chattens topprad och kryssa i
        &quot;Snabbändringar&quot; om du vill kunna använda dem.
      </OpenClawPowerOffNotice>
    );
  }

  const handleApprove = async () => {
    if (approveInFlightRef.current) return;
    approveInFlightRef.current = true;
    setActionState("working");
    setActionError(null);
    try {
      const result = await runOps(false);
      if (result.ok) {
        quickEditReceipts.set(autoRunKey, result.applied);
        setApplied(result.applied);
        setActionState("applied");
      } else {
        setActionState("failed");
        setActionError(result.error);
      }
      setRetryable(quickEditRetryableActions.has(autoRunKey));
    } finally {
      approveInFlightRef.current = false;
    }
  };

  const handleDecline = () => {
    setActionState("declined");
    setActionError(null);
  };

  return (
    <ActionCard panelClassName="min-w-0 rounded-2xl border border-emerald-400/20 bg-slate-900/70 p-3 text-slate-100">
      <ActionCardLabel
        icon={Zap}
        panelClassName="text-[11px] font-medium tracking-[0.16em] text-emerald-200/80 uppercase"
      >
        {autoRun ? "Snabbändring" : "Snabbändringsförslag"}
      </ActionCardLabel>
      <ActionCardTitle>{actionLabel}</ActionCardTitle>
      <ActionCardText>
        {!renderTarget
          ? "Kräver en öppen version i buildern — det kontrolleras när ändringen körs."
          : autoRun
            ? "Jag genomför ändringen direkt. Den skapar en ny version och uppdaterar förhandsvisningen — du kan gå tillbaka i versionshistoriken."
            : "Jag genomför ändringen först när du godkänner. Den skapar en ny version och uppdaterar förhandsvisningen."}
      </ActionCardText>
      {action.reason ? <ActionCardInset>{action.reason}</ActionCardInset> : null}
      {budgetSpent && actionState === "pending" ? (
        <ActionCardText>{MISSION_BUDGET_SPENT_COPY}</ActionCardText>
      ) : null}
      {/* Full payload-transparens (Bugbot): användaren ska se exakt VAD som
          skrivs — före ett godkännande, och som kvitto när ändringen körts
          direkt — inte bara op-typ + fil. Fill-kortet visar hela texten; samma
          princip här, avgränsat och scrollbart. */}
      <ul
        className={
          isBuilder
            ? "border-border/60 divide-border/60 mt-2 divide-y rounded-lg border text-xs leading-5"
            : "mt-2 space-y-2 rounded-xl border border-white/10 bg-black/20 p-2 text-xs leading-5 text-slate-200"
        }
      >
        {action.ops.map((op, index) => (
          <li key={`${op.kind}:${op.path}:${index}`} className={isBuilder ? "min-w-0 p-2" : "min-w-0"}>
            <div className="flex min-w-0 items-baseline gap-2">
              {isBuilder ? (
                <Badge variant="outline" className="text-muted-foreground text-[10px]">
                  {describeOpenClawQuickEditOp(op)}
                </Badge>
              ) : (
                <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                  {describeOpenClawQuickEditOp(op)}
                </span>
              )}
              <span
                className={
                  isBuilder
                    ? "text-foreground min-w-0 truncate font-mono text-[11px]"
                    : "min-w-0 truncate font-mono text-[11px] text-slate-100"
                }
              >
                {op.path}
              </span>
            </div>
            {op.kind === "replace_text" ? (
              <div
                className={
                  isBuilder
                    ? "border-border/60 bg-muted/40 mt-1.5 max-h-32 overflow-x-hidden overflow-y-auto rounded-md border p-2 font-mono text-[11px] leading-5 wrap-break-word whitespace-pre-wrap"
                    : "mt-1 max-h-32 overflow-x-hidden overflow-y-auto rounded-lg border border-white/10 bg-black/30 p-2 font-mono text-[11px] leading-5 wrap-break-word whitespace-pre-wrap"
                }
              >
                <span
                  className={
                    isBuilder
                      ? "text-muted-foreground decoration-destructive/70 line-through"
                      : "text-rose-300/90 line-through"
                  }
                >
                  {op.find}
                </span>
                <span className={isBuilder ? "text-muted-foreground" : "text-slate-400"}> → </span>
                <span className={isBuilder ? "text-brand-teal" : "text-emerald-300/90"}>
                  {op.replace}
                </span>
              </div>
            ) : null}
            {op.kind === "replace_content" ? (
              <ActionCardDisclosure
                mono
                summary={<>Visa nytt filinnehåll ({op.content.length} tecken)</>}
                panelClassName="mt-1 rounded-lg border border-white/10 bg-black/30 p-2"
                panelBodyClassName="mt-1 max-h-40 overflow-x-hidden overflow-y-auto font-mono text-[11px] leading-5 wrap-break-word whitespace-pre-wrap text-slate-200"
              >
                {op.content}
              </ActionCardDisclosure>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {actionState === "pending" ? (
          <>
            <ActionCardButton
              kind="primary"
              onClick={() => void handleApprove()}
              panelClassName="rounded-full bg-emerald-300 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Godkänn och genomför
            </ActionCardButton>
            <ActionCardButton kind="quiet" onClick={handleDecline}>
              Avböj
            </ActionCardButton>
          </>
        ) : null}

        {actionState === "working" ? (
          <ActionCardStatus tone="pending">Genomför ändringen…</ActionCardStatus>
        ) : null}

        {actionState === "applied" ? (
          <ActionCardStatus tone={applied?.previewError ? "warning" : "success"}>
            {applied?.previewError
              ? `${QUICK_EDIT_PREVIEW_WARNING} Sparad version: ${applied.versionId}. `
              : `Klart — ny version skapad (${applied?.versionId}). `}
            {applied && applied.changedFiles.length > 0
              ? `Ändrade filer: ${applied.changedFiles.join(", ")}`
              : "Inga filer rapporterades ändrade."}
          </ActionCardStatus>
        ) : null}

        {actionState === "declined" ? (
          <ActionCardStatus tone="neutral">Förslaget avböjdes.</ActionCardStatus>
        ) : null}

        {actionState === "failed" ? (
          <>
            <ActionCardStatus tone="error">
              {actionError ?? "Kunde inte genomföra ändringen."}
            </ActionCardStatus>
            {retryable && quickEditGranted ? <ActionCardButton kind="primary" onClick={handleApprove}>Försök igen</ActionCardButton> : null}
          </>
        ) : null}
      </div>
    </ActionCard>
  );
}
