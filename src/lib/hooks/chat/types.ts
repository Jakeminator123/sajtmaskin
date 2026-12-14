/**
 * Chat hook types — shared by both the own engine and v0 fallback.
 */
import type { ChatMessage } from "@/lib/builder/types";
import type { UserVersionSelection } from "./build-request";
import type { BuildIntent, BuildMethod } from "@/lib/builder/build-intent";
import type { PromptSourceMeta } from "@/lib/builder/prompt-builder";
import type { ScaffoldMode } from "@/lib/gen/scaffolds";
import type { OpenClawPreparedPromptSource } from "@/lib/openclaw/prepared-prompt";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import type { ChatGenerationSettings } from "@/lib/builder/chat-generation-settings";
import type { DesignTheme, ThemeColors } from "@/lib/builder/theme-presets";
import type { MutableRefObject } from "react";

export type RouterLike = { replace: (href: string) => void };

export type ChatAttachment = {
  type: "user_file";
  url: string;
  filename: string;
  mimeType?: string;
  size?: number;
  purpose?: string;
};

export type MessageOptions = {
  buildOrder?: import("@/lib/openclaw/agent-build-order").AgentBuildOrder;
  agentActionId?: string;
  agentCustomerTurnId?: string;
  attachments?: ChatAttachment[];
  attachmentPrompt?: string;
  planMode?: boolean;
  /**
   * Prompt-builder envelope (`PromptSourceKind`) **or** a UI-only marker.
   * `"f3-kick"` is not a `PromptSourceKind` — it must not be forwarded as
   * `meta.promptSourceKind`. useSendMessage attaches the `prompt-source`
   * uiPart so the row renders as a system event, then skips promptMeta.
   */
  promptSourceMeta?: PromptSourceMeta | { sourceKind: "f3-kick" };
  /**
   * OpenClaw prepared-prompt fast lane: set by the builder composer when the
   * outgoing message is EXACTLY an OpenClaw `fill_text_field` payload and the
   * user has granted an extra power (OC_EDIT + the chat's button and menu, see
   * `powers.ts`). Forwarded as a top-level
   * `promptSource` field on the follow-up stream request body so the server
   * may skip the redundant delta-brief LLM pass (see `prepared-prompt.ts`).
   * Distinct from `promptSourceMeta.sourceKind` (prompt-builder envelopes).
   */
  promptSource?: OpenClawPreparedPromptSource;
  /**
   * B9: the text is Alina's, unedited by the customer, whatever rides along.
   * Sent as `meta.agentAuthored` so the server's register-address guard sees
   * the turn as hers even when `promptSource` and `buildOrder` are absent.
   */
  agentAuthored?: boolean;
  scaffoldModeOverride?: ScaffoldMode;
  scaffoldIdOverride?: string | null;
  /** Override the follow-up base version instead of using current builder selection. */
  engineBaseVersionIdOverride?: string | null;
  /** Explicit request to reapply the hero order stored for this exact base. */
  heroCorrectionFilesRevision?: string;
  /**
   * The customer clicked to pay for a repair past the two free ones on a
   * version waived after our fault (ägarbeslut 2026-12-12). Set only by the
   * offer `useSendMessage` shows after the server's `repair_cap_reached`.
   */
  acceptPaidRepair?: boolean;
  /**
   * The builder's own automatic autofix, never a click (`useAutoFix`). Sent as
   * `meta.systemAutofix`; the server verifies it before it treats the turn as
   * system-started (`system-autofix.ts`, `SM-201`, `SM-215`).
   */
  systemAutofix?: boolean;
  /** Exact failed revision for an agent repair of its last result. */
  postBuildRepairFilesRevision?: string;
  postBuildRepairExecution?: import("@/lib/openclaw/post-build-repair").PostBuildRepairExecution;
  heroCorrectionSource?: import("@/lib/builder/init-build-choices").HeroVersionRef;
  /**
   * F3 wiring: set on the auto-start that follows a successful
   * `/finalize-design` call. Forwarded as `meta.lifecycleStage` so the
   * server can derive the F3 BuildSpec.
   */
  lifecycleStageOverride?: "design" | "integrations";
  /**
   * F3 wiring: id of the F2 version this build is forked from. Forwarded
   * as `meta.parentVersionId` and persisted on the new engine version.
   */
  parentVersionIdOverride?: string | null;
  /**
   * Called once when the server has accepted this turn and the build stream is
   * about to be read: from here the prompt lives in the thread. The send's
   * promise resolves only when the whole build has finished, so a caller that
   * holds a draft (the composer) uses this to release it right away. Never
   * called for a refusal the server did not write down (`turnRecorded: false`).
   */
  onTurnAccepted?: () => void;
  /**
   * Alina's one-time start (`useQuickStartFollowup`), forwarded as
   * `meta.quickStartId`. The build route admits one turn per start and answers
   * any other with 409 `quick_start_taken`. Such a send is never rebuilt on a
   * newer base and offers no «Försök igen» of its own: on a 409
   * `generation_in_progress` the start's hook asks the server again.
   */
  quickStartId?: string;
  /**
   * L5b PR M: a first build from the project's confirmed build basis. Sent as
   * `meta.preparation`; the server builds from the frozen revision, so the
   * client runs no brief of its own for it.
   */
  preparation?: { revision: number };
};

export type CreateChatLock = {
  key: string;
  createdAt: number;
  chatId?: string | null;
};

export type QualityGateFailure = {
  check: string;
  exitCode: number;
  /** Truncated check output (max ~4000 chars). */
  output: string;
  errorCount?: number;
  durationMs?: number | null;
};

export type RepairQualityGateMeta = {
  verifyLaneDurationMs?: number | null;
  firstFailureCheck?: string | null;
  jobStartedAt?: string | null;
  jobFinishedAt?: string | null;
};

export type RepairScaffoldRetry = {
  /** New compact form for prompts. */
  labels?: string[];
  /** Legacy / preview-preflight shape still used in runtime metadata. */
  currentScaffoldId?: string;
  currentScaffoldLabel?: string;
  suggestedScaffoldId?: string;
  suggestedScaffoldLabel?: string;
  reason: string;
};

export type RepairContext = {
  qualityGate?: QualityGateFailure[];
  qualityGateMeta?: RepairQualityGateMeta;
  visualQA?: { check: string; score: number; detail: string }[];
  /**
   * Product Postcheckens blockerande DOM-fynd från den körande sajten
   * (t.ex. `cta_no_handler` med selector + knapptext, `mobile_menu_failed`
   * med orsak). Renderas som eget promptblock i `buildAutoFixPrompt`.
   */
  productFindings?: {
    code: string;
    message: string;
    selector?: string;
    text?: string;
    href?: string;
    src?: string;
    route?: string;
  }[];
  previousVersionErrors?: string[];
  currentVersionErrors?: string[];
  scaffoldRetry?: RepairScaffoldRetry | null;
};

export type AutoFixPayload = {
  chatId: string;
  versionId: string;
  reasons: string[];
  /** A customer's original order when the agent's first action is a repair. */
  buildOrder?: import("@/lib/openclaw/agent-build-order").AgentBuildOrder;
  postBuildRepair?: import("@/lib/openclaw/post-build-repair").PostBuildRepairEvidence & {
    execution: import("@/lib/openclaw/post-build-repair").PostBuildRepairExecution;
  };
  /** Recheck a repair grant after async diagnostics and just before send. */
  canDispatch?: () => boolean;
  onComplete?: (outcome: SendMessageOutcome | null) => void;
  /** Structured repair context from quality gate / post-checks. */
  repair?: RepairContext;
  /**
   * User-initiated autofix (e.g. the "Kör autofix" button in Version
   * Diagnostics) rather than an automatic post-check dispatch. Manual triggers
   * bypass the per-chat and per-reason throttles (those exist to stop runaway
   * *automatic* loops, not explicit user clicks) but still respect the
   * in-flight gate and the stale-version / under-repair guards.
   */
  manual?: boolean;
  /** General metadata — kept for backward compat with preview/diagnostics callers. */
  meta?: Record<string, unknown>;
};

export type StreamDebugStats = {
  streamType: "create" | "send";
  assistantMessageId: string;
  startedAt: number;
  contentEvents: number;
  thinkingEvents: number;
  partsEvents: number;
  errorEvents: number;
  contentChars: number;
  thinkingChars: number;
  contentNoopEvents: number;
  thinkingNoopEvents: number;
  maxContentChunk: number;
  maxThinkingChunk: number;
  finalContentLength: number;
  finalThinkingLength: number;
  didReceiveDone: boolean;
  chatId?: string | null;
  versionId?: string | null;
  /** True when the fetch/stream was aborted (user cancel or navigation). */
  abortedByClient?: boolean;
};

export type StreamQualitySignal = {
  hasCriticalAnomaly: boolean;
  reasons: string[];
};

export type VersionEntry = {
  versionId?: string | null;
  id?: string | null;
  previewUrl?: string | null;
  /** @deprecated Prefer `previewUrl` from API responses. */
  // TODO(after-wave-5): drop after deadline 2026-Q3 if no inbound payloads.
  demoUrl?: string | null;
  createdAt?: string | null;
  versionNumber?: number | null;
  previewPending?: boolean;
  releaseState?: string | null;
  verificationState?: string | null;
  verificationSummary?: string | null;
  /** `"design"` (F2) or `"integrations"` (F3) — from `engine_versions.lifecycle_stage`. */
  lifecycleStage?: string | null;
  /**
   * Provenance from `engine_versions.edit_kind` (`quick_edit`, `imported_repo`,
   * `restore`, or null for normal generated rows). Post-checks read it to
   * mirror the server's imported-repo sanity policy.
   */
  editKind?: string | null;
  hasPendingRepair?: boolean;
  repairAvailableAt?: string | null;
  promotedAt?: string | null;
};

export type FileEntry = { name: string; content: string };

export type ModelInfoData = {
  modelId?: string | null;
  modelTier?: string | null;
  buildProfileId?: string | null;
  buildProfileLabel?: string | null;
  enginePath?: string | null;
  thinking?: boolean | null;
  imageGenerations?: boolean | null;
  chatPrivacy?: string | null;
  promptAssistProvider?: string | null;
  promptAssistModel?: string | null;
  promptAssistDeep?: boolean | null;
  scaffoldId?: string | null;
  scaffoldLabel?: string | null;
  capabilities?: Record<string, boolean> | null;
  /**
   * Swedish labels for integrations the design round deferred, shown with
   * the same `planned` wording as the Byggblock badge (`describeDossierStatus`)
   * so a named service the round did not wire in is visible instead of
   * silently dropped.
   */
  mutedCapabilityLabels?: string[] | null;
  /**
   * Dossier capabilities with real file evidence in the version. Contract rows
   * below are a PROPOSAL; without evidence they render as planned.
   */
  fileEvidenceCapabilities?: string[] | null;
  contractDataMode?: string | null;
  contractDatabaseProvider?: string | null;
  contractAuthProvider?: string | null;
  contractPaymentProvider?: string | null;
  contractIntegrations?: Array<{ provider?: string; name?: string; status?: string; envVars?: string[] }> | null;
  contractEnvVars?: Array<{ key?: string; reason?: string; required?: boolean }> | null;
  unresolvedContractDecisions?: Array<{ kind?: string; reason?: string } | string> | null;
  systemPromptLength?: number | null;
  briefApplied?: boolean | null;
  customInstructionsLength?: number | null;
  /** generateObject reasoning for the init Deep Brief; omitted on cache/absence. */
  deepBriefReasoning?: string | null;
  /** Fallback ritning when reasoning is missing. */
  deepBriefBlueprint?: string | null;
  /**
   * What the init brief assumed for a short order, in the customer's language.
   * Rendered for every customer on the generation card (H09), not only in the
   * admin log.
   */
  deepBriefAssumptions?: string[] | null;
};

export type IntegrationSseSignal = {
  key?: string;
  name?: string;
  provider?: string;
  status?: string;
  intent?: "install" | "connect" | "configure" | "env_vars";
  envVars?: string[];
  marketplaceUrl?: string | null;
  sourceEvent?: string | null;
};

export type PreviewBuildErrorPayload = {
  stage: string;
  message: string;
};

/** `npm run build` in the tier-2 preview runtime after dev. */
export type PreviewProdBuildPayload = {
  verified: boolean;
  logSnippet?: string;
};

export type VersionErrorLogPayload = {
  level: "info" | "warning" | "error";
  category?: string | null;
  message: string;
  meta?: Record<string, unknown> | null;
};

export type SetMessages = (next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;

export type ChatMessagingParams = {
  chatId: string | null;
  builderUi?: import("@/lib/builder/studio-ui").BuilderUi;
  /** When set, follow-up stream sends `meta.engineBaseVersionId` so the server merges from that version. */
  activeVersionId?: string | null;
  /** Only the UI's explicit version picker writes this; automatic sync does not. */
  userVersionSelection?: UserVersionSelection;
  /**
   * 5-2 stale-base gate: the version the client currently believes is newest
   * for this chat (`derived.latestVersionId`). useSendMessage forwards it as
   * `meta.engineLatestKnownVersionId` on regular follow-ups so the server can
   * 409 when a newer version exists. Distinct from `activeVersionId`, which may
   * point at a deliberately-selected older version.
   */
  latestKnownVersionId?: string | null;
  setChatId: (id: string | null) => void;
  onChatCreated?: (chatId: string, settings: ChatGenerationSettings) => void;
  chatIdParam: string | null;
  router: RouterLike;
  appProjectId?: string | null;
  /** Maps to API `projectId` / legacy `v0ProjectId` in responses. */
  linkedProjectId?: string | null;
  selectedModelTier: ModelTier;
  /** SM-144: the new build's level when the customer chose it; `null` for the default. */
  customerModelTier?: ModelTier | null;
  isModelTierReady?: () => boolean;
  enableImageGenerations: boolean;
  enableImageMaterialization?: boolean;
  /** Raw customer preference, before asynchronous server feature flags. */
  blobMediaPreference?: boolean;
  imageGenerationPreference?: boolean;
  scaffoldSelectionChangedRef?: MutableRefObject<boolean>;
  enableThinking: boolean;
  chatPrivacy?: "private" | "unlisted";
  /** Internal Sajtmaskin theme preset used to derive theme colors. */
  designThemePreset?: DesignTheme;
  systemPrompt?: string;
  promptAssistModel?: string | null;
  promptAssistDeep?: boolean;
  buildIntent?: BuildIntent;
  /**
   * Persist Byggval's Hemsida/App into builder state so follow-ups keep the
   * same intent (URL/default alone would flip e.g. auth-pages back to website).
   */
  setBuildIntent?: (intent: BuildIntent) => void;
  buildMethod?: BuildMethod | null;
  scaffoldMode?: ScaffoldMode;
  scaffoldId?: string | null;
  themeColors?: ThemeColors | null;
  pendingBriefRef?: MutableRefObject<Record<string, unknown> | null>;
  /** Server-owned handoff; forwarded as `meta.promptHandoffId` for audit, kostnadsfri and guided orders. */
  promptHandoffId?: string | null;
  /** True only when GET /api/prompts returned payloadKind=audit. */
  isAuditHandoff?: boolean;
  /** Composer/chat chip label for an audit entry. */
  auditHandoffDomain?: string | null;
  mutateVersions: () => void;
  setCurrentPreviewUrl: (url: string | null) => void;
  /** Cleared on `preview-ready`; set on SSE build-error for inline preview UI. */
  setPreviewBuildError?: (payload: PreviewBuildErrorPayload | null) => void;
  setPreviewProdBuild?: (payload: PreviewProdBuildPayload | null) => void;
  setPreviewPending?: (pending: boolean) => void;
  /**
   * Preferred preview handoff: applies `decidePreviewHandoff` (set URL OR
   * bump refresh token, never both) with a shared per-`versionId:url` dedup
   * latch owned by the builder controller, so preview-ready → done →
   * bootstrap chains reload the iframe at most once. Falls back to
   * `setCurrentPreviewUrl` alone when absent (tests).
   */
  applyPreviewHandoff?: (params: {
    url: string | null | undefined;
    versionId?: string | null;
    force?: boolean;
  }) => void;
  /**
   * Refresh the read-only version projection after generation or explicit
   * user actions. Server postchecks are not started by this callback.
   */
  onVersionStatusRefresh?: () => void;
  /** Select and refresh a deterministic exact-file F3 fork after ReleaseGate settles. */
  onDeterministicF3Settled?: (payload: {
    versionId: string;
    selectVersion: boolean;
  }) => void;
  onGenerationComplete?: (data: {
    chatId: string;
    versionId?: string;
    previewUrl?: string;
    onlySelectVersionIfWasLatest?: boolean;
  }) => void;
  /** SSE `preview-ready`: bind session id to the current stream version for heartbeat/status. */
  onPreviewSessionMeta?: (meta: {
    previewSessionId: string;
    versionId: string | null;
    lifecycleToken?: string | null;
  } | null) => void;
  onLinkedProjectId?: (projectId: string) => void;
  setMessages: SetMessages;
  resetBeforeCreateChat: () => void;
  /**
   * Auth store has finished its first resolution. When false/omitted the
   * network gate still runs — a session may exist even if React state is stale.
   */
  isAuthReady?: boolean;
  isAuthenticated?: boolean;
  /**
   * Open Builder's existing login modal. `generation` for a new chat,
   * `refine` for a follow-up. Those reasons do not navigate away on dismiss.
   */
  onAuthRequired?: (reason: "generation" | "refine") => void;
  /**
   * The credit gate refused a build or change (402 `insufficientCredits`).
   * Builder opens its existing modal with «Köp credits» (H25 D3); the
   * composer keeps the draft.
   */
  onCreditsRequired?: () => void;
  /**
   * H24: opening a chat follows a build that still runs on the server (the
   * customer closed the tab or left the chat), shows its version when it is
   * done, or offers «Försök igen» when it failed. Only the builder sets it.
   */
  resumeBuildOnOpen?: boolean;
};

/**
 * Why the server refused the turn WITHOUT consuming the prompt. Every one of
 * these is already surfaced to the user by `useSendMessage` itself (toast +
 * assistant message); the reason exists so a PROGRAMMATIC sender can be precise
 * about its own surface too (a card that says "Skickat" for a rejected send is a
 * lie), and so the composer knows the draft is still worth keeping.
 *
 * - `empty_message` — nothing to send.
 * - `auth_required` — Sajtmaskin login is missing or the session expired.
 *   The composer keeps the draft; Builder's login modal should already be open.
 * - `insufficient_credits` — the credit gate refused the turn (402) before the
 *   user row. The composer keeps the draft; Builder's credits modal with
 *   «Köp credits» should already be open.
 * - `create_chat_failed` — no chat existed and creating one failed.
 * - `stale_base_version` — server head moved past the base this request was
 *   built on, and the single auto-rebase retry did not resolve it (409).
 * - `generation_in_progress` — another codegen stream already holds the
 *   chat-level lock (409). Distinct from stale-base: do not auto-rebase.
 * - `generation_lock_unavailable` — Redis lock could not be taken (503).
 *   Distinct from in-progress: retry, do not wait on a phantom generation.
 * - `tier3_env_not_ready` — F3 needs real build keys first. Reported both by a
 *   direct 412 and by the nested finalize round's `missing_env` verdict.
 * - `f3_build_required` — the nested finalize round found that the F3 spec needs
 *   a normal integration build, which the user starts from the preview panel.
 * - `repair_cap_reached` — the repair targets a version waived after our fault
 *   whose two free repairs are used (409, ägarbeslut 2026-12-12). Nothing ran;
 *   the toast offers the paid repair, which only the customer's click starts.
 * - `quick_start_taken` — a turn of Alina's start already reached the build
 *   route, or the chat moved on (409, `options.quickStartId` only). Told once;
 *   nothing to retry.
 * - `system_autofix_unverified` — the server could not verify the builder's
 *   automatic fix (a newer version, a second attempt; 409, SM-201). Nothing
 *   ran or was charged; settled quietly.
 * - `quality_gate_version_repair_cap` — the version's repair cap holds (403,
 *   SM-200). Nothing ran or was charged; the server's text is shown once and
 *   `reopensAt` says when the cap lifts, so the automatic fix leaves the
 *   version alone until then (SM-204).
 */
export type SendMessageRejectionReason =
  | "empty_message"
  | "auth_required"
  | "insufficient_credits"
  | "create_chat_failed"
  | "stale_base_version"
  | "hero_correction_unavailable"
  | "generation_in_progress"
  | "generation_lock_unavailable"
  | "tier3_env_not_ready"
  | "f3_build_required"
  | "repair_cap_reached"
  | "quick_start_taken"
  | "unconfirmed_register_address"
  | "system_autofix_unverified"
  | "quality_gate_version_repair_cap";

/**
 * Outcome contract for `sendMessage` (BB#shadcn-lane1). The hook handles every
 * failure path itself and resolves rather than rejecting, so before this
 * contract a caller could not tell "generation started" from "rejected but
 * handled" — programmatic senders (insert cards, dossier catalog, composer
 * fallback) were forced into neutral copy.
 *
 * Two axes matter to callers and they do not coincide:
 *  - did a GENERATION run (`started`)? An insert card may only say "Skickat"
 *    for that.
 *  - was the PROMPT consumed? Only `rejected` means no — and `turnRecorded`
 *    then says whether the server nevertheless wrote the turn down, which is
 *    what decides where the prompt lives.
 *
 * `settled` is the case where those differ: the server turned the turn into a
 * deterministic F3 ReleaseGate round on the parent version, so the prompt was
 * consumed (and may well have succeeded — `useSendMessage` reports the verdict)
 * but no new generation ran. Only that verdict is `settled`; the same nested
 * round can also come back needing build keys or a normal integration build,
 * and those are rejections because nothing was built.
 *
 * `started` means the request was accepted and the turn ran; per-turn success is
 * reported by the chat/version status UI, not here.
 */
export type SendMessageOutcome =
  | { status: "started"; via: "stream" | "new_chat"; versionId?: string }
  | { status: "settled"; as: "f3_deterministic_release" }
  | {
      status: "rejected";
      reason: SendMessageRejectionReason;
      /**
       * Whether the server wrote this turn down before refusing it. It decides
       * where the prompt lives, so that it lives in exactly ONE place:
       *
       * - `false` — nothing was persisted (the stale-base and tier-3 gates both
       *   return ahead of `addMessage`), so `useSendMessage` removes the
       *   optimistic user row and the caller KEEPS its draft. The user retries
       *   from the composer with attachments intact.
       * - `true` — the turn is in the thread (the F3 approve-continuation
       *   backstop persists the user row before returning its 409), so the
       *   bubble stays and the caller CLEARS its draft. Hiding a persisted row
       *   would reappear on reload; keeping both copies invites a duplicate
       *   turn. Both failure modes were reported on #610.
       */
      turnRecorded: boolean;
      /**
       * SM-204: when a cap that refused this turn lifts (ISO time from the
       * server), set on `quality_gate_version_repair_cap` when the server sent one.
       */
      reopensAt?: string;
    }
  | {
      status: "aborted";
      by: "client" | "server";
      /**
       * Set when the customer pressed Avbryt (`cancelActiveGeneration({
       * stoppedByCustomer: true })`), which stops the build on the server too.
       * A client abort without it (leaving the chat or the builder, a template
       * switch, Hem) can leave the build running on the server.
       */
      stoppedByCustomer?: true;
    }
  | {
      status: "failed";
      message: string;
      /**
       * Set when the stream was lost and the build's state was read afterwards:
       * the customer has already been told (`STALLED_BUILD_MESSAGES`), with a
       * «Försök igen» where one helps. `failed`: the server knows nothing was
       * saved. `unresolved`/`unknown`: the build may still run on the server.
       */
      stalledBuild?: "failed" | "unresolved" | "unknown";
    };

/**
 * A toast's «Försök igen». `chatId` is the chat the failure happened in
 * (`null`: a new site before its chat existed); a click in any other chat does
 * nothing. `newSite` retries a new site as a new site, never as a follow-up in
 * the versionless chat its failed build left behind.
 */
export type BuildRetryRequest = {
  chatId: string | null;
  message: string;
  options?: MessageOptions;
  newSite?: boolean;
};
export type RetryBuildRef = MutableRefObject<((request: BuildRetryRequest) => void) | null>;

export type ChatMessagingReturn = {
  isCreatingChat: boolean;
  createNewChat: (
    initialMessage: string,
    options?: MessageOptions,
    systemPromptOverride?: string,
  ) => Promise<boolean>;
  sendMessage: (
    messageText: string,
    options?: MessageOptions,
  ) => Promise<SendMessageOutcome>;
  /**
   * `stoppedByCustomer` (Avbryt): the server is told to stop the build, so its
   * order is finished and the same text sent again orders anew. Without it
   * (leaving the chat, a reset) the build runs on on the server and the order
   * is kept, so coming back follows it.
   */
  cancelActiveGeneration: (options?: { stoppedByCustomer?: boolean }) => void;
};
