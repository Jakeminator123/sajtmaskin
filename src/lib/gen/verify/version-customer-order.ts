import { isAutoRepairPromptMessage, isF3KickPromptMessage } from "@/lib/builder/types";
import type { UserRequestPinSource } from "./live-review-types";

const MAX_USER_REQUEST_CHARS = 4000;

export type LiveReviewUserMessage = {
  id?: string;
  role: string;
  content: string;
  created_at?: string | Date | null;
  createdAt?: string | Date | null;
  ui_parts?: unknown;
  uiParts?: unknown;
};

export type ResolvedUserRequest = {
  text: string;
  source: UserRequestPinSource;
  reason?: string;
};

function parseTimestampMs(value: string | Date | null | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function extractRealUserRequest(message: LiveReviewUserMessage | undefined): string | null {
  if (!message || message.role !== "user") return null;
  const uiParts = (Array.isArray(message.uiParts)
    ? message.uiParts
    : Array.isArray(message.ui_parts)
      ? message.ui_parts
      : []) as Array<Record<string, unknown>>;
  const shaped = { role: "user" as const, content: message.content, uiParts };
  if (isAutoRepairPromptMessage(shaped) || isF3KickPromptMessage(shaped)) return null;
  const original = uiParts.find((part) => part?.type === "sajtagent-build-order")?.originalCustomerPrompt;
  const text = (typeof original === "string" && original.trim() ? original : message.content).trim();
  if (!text) return null;
  return text.slice(0, MAX_USER_REQUEST_CHARS);
}

function findUserRequestPinnedToMessage(
  messages: readonly LiveReviewUserMessage[],
  messageId: string,
): string | null {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return null;
  const atPin = extractRealUserRequest(messages[index]);
  if (atPin) return atPin;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const text = extractRealUserRequest(messages[cursor]);
    if (text) return text;
  }
  return null;
}

function findUserRequestAtOrBefore(
  messages: readonly LiveReviewUserMessage[],
  versionCreatedAt: string | Date | null | undefined,
): string | null {
  const versionMs = parseTimestampMs(versionCreatedAt);
  if (versionMs == null) return null;
  let pinned: string | null = null;
  for (const message of messages) {
    const text = extractRealUserRequest(message);
    if (!text) continue;
    const messageMs = parseTimestampMs(message.created_at ?? message.createdAt);
    if (messageMs == null || messageMs > versionMs) continue;
    pinned = text;
  }
  return pinned;
}

/** Latest real user prompt in the list. Unpinned — do not use for a versioned review. */
export function pickUserRequest(messages: readonly LiveReviewUserMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = extractRealUserRequest(messages[index]);
    if (text) return text;
  }
  return "";
}

/**
 * Pin `userRequest` to the user turn that produced `versionId`.
 * Prefer `version.message_id` (assistant row, or the user row itself), then
 * the last real user prompt at or before `version.created_at`. Latest-user is
 * only a last resort and is logged so the guess is never silent.
 */
export function resolveUserRequestForVersion(params: {
  messages: readonly LiveReviewUserMessage[];
  versionMessageId?: string | null;
  versionEditKind?: string | null;
  versionCreatedAt?: string | Date | null;
  versionId?: string | null;
  allowLatestFallback?: boolean;
}): ResolvedUserRequest {
  const messageId = params.versionMessageId?.trim() || "";
  if (params.versionEditKind === "quick_edit") {
    // Quick edits can write an assistant-only receipt to a separate builder
    // history. A preceding builder prompt is not evidence of this edit's order.
    const pinned = messageId && extractRealUserRequest(params.messages.find((message) => message.id === messageId));
    return pinned
      ? { text: pinned, source: "version_message_id" }
      : { text: "", source: "empty", reason: "quick_edit_order_unpinned" };
  }
  if (messageId) {
    const pinned = findUserRequestPinnedToMessage(params.messages, messageId);
    if (pinned) return { text: pinned, source: "version_message_id" };
  }

  const byTime = findUserRequestAtOrBefore(params.messages, params.versionCreatedAt);
  if (byTime) return { text: byTime, source: "version_created_at" };

  if (params.allowLatestFallback === false) {
    return { text: "", source: "empty", reason: "version_prompt_unresolved" };
  }
  const fallback = pickUserRequest(params.messages);
  if (!fallback) return { text: "", source: "empty", reason: "no_user_prompt" };

  const reason = messageId
    ? "version_message_id_unresolved"
    : params.versionCreatedAt
      ? "version_created_at_unresolved"
      : "missing_version_pin";
  console.warn("[live-review] userRequest fallback to latest user prompt", {
    versionId: params.versionId ?? null,
    reason,
  });
  return { text: fallback, source: "latest_user_fallback", reason };
}
