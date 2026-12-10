/**
 * Builder Stream Contract
 *
 * This module defines the typed SSE event contract consumed by the builder UI.
 * Both own-engine and v0-fallback providers must translate their output into
 * these event shapes before the response reaches the client.
 *
 * Lifecycle of a normal generation stream:
 *   chatId -> meta -> (thinking | content | tool-call | progress | ping)* -> done
 *
 * Error path:
 *   chatId? -> meta? -> error
 *
 * Awaiting-input path (clarification / plan blockers):
 *   chatId -> meta? -> tool-call(askClarifyingQuestion) -> content -> done(awaitingInput: true, awaitingInputPrompt?: string)
 *
 * Provider adapters live under `src/lib/providers/` and are responsible for
 * mapping provider-specific output into `BuilderStreamEvent` before the route
 * handler enqueues it. Route handlers should ideally be thin dispatchers that
 * select a provider and pipe its output through this contract.
 */

/**
 * A long-running builder stream pings at this interval while it is otherwise
 * silent. The client's silence window (`routeTimeouts.streamSafetyTimeoutMs`)
 * is a few missed pings, so a stream that stops pinging is given up quickly.
 */
export const BUILDER_STREAM_PING_INTERVAL_MS = 15_000;

/**
 * `done.reason` when the guards reverted the whole follow-up (ägarbeslut
 * 2026-12-10): no version was created, the base stays current, nothing was
 * charged, and `done.changeNotApplied.reason` says why in the owner's words.
 */
export const CHANGE_NOT_APPLIED_REASON = "change_not_applied";

export type BuilderMetaPayload = Record<string, unknown>;
export type BuilderDonePayload = Record<string, unknown> & {
  /** Only the execution owner may attest that a failed order persisted no artefact. */
  buildRequestOutcome?: "failed" | "unknown";
};
export type BuilderErrorPayload = { message: string } & Record<string, unknown>;
export type BuilderToolCallPayload = {
  toolName: string;
  toolCallId?: string;
  args?: Record<string, unknown>;
} & Record<string, unknown>;
export type BuilderProgressPayload = Record<string, unknown>;
export type BuilderPingPayload = { ts: number } & Record<string, unknown>;
export type BuilderUiPartsPayload = Array<Record<string, unknown>>;

/** One row inside `integration` SSE `items` (tool suggestions + post-finalize detection). */
export type BuilderIntegrationItemPayload = {
  key?: string;
  name?: string;
  provider?: string;
  intent?: "install" | "connect" | "configure" | "env_vars";
  envVars?: string[];
  status?: string;
  reason?: string;
  setupHint?: string;
  setupGuide?: string;
  marketplaceUrl?: string;
  sourceEvent?: string;
};

/**
 * Own-engine `integration` SSE data. Server emits `{ items: [...] }`; a bare array
 * is still accepted when coercing legacy or proxied payloads.
 */
export type BuilderIntegrationEnvelope = { items: BuilderIntegrationItemPayload[] };
export type BuilderIntegrationPayload =
  | BuilderIntegrationEnvelope
  | BuilderIntegrationItemPayload[];
export type BuilderChatIdPayload = { id?: string; chatId?: string } | string;
export type BuilderProjectIdPayload =
  | { projectId?: string; v0ProjectId?: string; v0_project_id?: string }
  | string;
export type BuilderTextPayload =
  | string
  | {
      text?: string;
      content?: string;
      delta?: string;
      thinking?: string;
      reasoning?: string;
    };

export type BuilderPreviewMode = "dev_only" | "build_only" | "dev_then_build";

export type BuilderPreviewReadyPayload = {
  /** Empty when `previewMode` is `build_only` without a dev URL. */
  previewUrl: string;
  previewSessionId: string;
  previewMode?: BuilderPreviewMode;
  /** 2 = dev preview path without prod build step; 3 = build step ran during preview start. */
  previewTier?: 2 | 3;
  /**
   * Honest boot state (M#pv1, PR #377 runda 4): `true` when the preview-host
   * confirmed `running: true` for this version's session (resume-verified);
   * `false` when the session was created/updated but the boot is only QUEUED —
   * the URL is still handed off so the client can start loading the iframe,
   * but the runtime is not yet confirmed up. Absent on older servers.
   */
  runtimeConfirmed?: boolean;
  /** Present when preview start ran `npm run build` (after dev or `build_only`). */
  prodBuildVerified?: boolean;
  prodBuildLogSnippet?: string;
};

export type BuilderBuildErrorPayload = {
  stage: "repair" | "preview-start" | "install" | "build";
  message: string;
  raw?: string;
};

export type BuilderVersionRepairAvailablePayload = {
  versionId: string;
  summary?: string | null;
  repairAvailableAt?: string | null;
};

export interface BuilderStreamEventMap {
  meta: BuilderMetaPayload;
  thinking: BuilderTextPayload;
  content: BuilderTextPayload;
  parts: BuilderUiPartsPayload;
  integration: BuilderIntegrationPayload;
  "tool-call": BuilderToolCallPayload;
  progress: BuilderProgressPayload;
  /**
   * Plain-language account of the finished turn (`turn-summary.ts`), sent
   * once after the code stream and before `done`. Separate from `content`
   * so the client appends it verbatim instead of stream-merging it.
   */
  "turn-summary": BuilderTextPayload;
  ping: BuilderPingPayload;
  chatId: BuilderChatIdPayload;
  projectId: BuilderProjectIdPayload;
  "preview-ready": BuilderPreviewReadyPayload;
  "build-error": BuilderBuildErrorPayload;
  "version-repair-available": BuilderVersionRepairAvailablePayload;
  done: BuilderDonePayload;
  error: BuilderErrorPayload;
}

export type BuilderStreamEventName = keyof BuilderStreamEventMap;

export type BuilderStreamEvent<TEvent extends BuilderStreamEventName = BuilderStreamEventName> = {
  event: TEvent;
  data: BuilderStreamEventMap[TEvent];
};

const BUILDER_STREAM_EVENT_NAMES = new Set<BuilderStreamEventName>([
  "meta",
  "thinking",
  "content",
  "parts",
  "integration",
  "tool-call",
  "progress",
  "turn-summary",
  "ping",
  "chatId",
  "projectId",
  "preview-ready",
  "build-error",
  "version-repair-available",
  "done",
  "error",
]);

export function isBuilderStreamEventName(value: string): value is BuilderStreamEventName {
  return BUILDER_STREAM_EVENT_NAMES.has(value as BuilderStreamEventName);
}

export function createBuilderStreamEvent<TEvent extends BuilderStreamEventName>(
  event: TEvent,
  data: BuilderStreamEventMap[TEvent],
): BuilderStreamEvent<TEvent> {
  return { event, data };
}
