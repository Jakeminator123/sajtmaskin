"use client";

/**
 * Beständig historik för Sajtagenten i buildern (`agent_messages`).
 *
 * Builderns egen historik (`engine_messages`) läses av byggmotorn, så
 * agentens samtal lagras separat och hydreras in i `openclaw-store` när en
 * chatt öppnas. Fail-soft hela vägen: saknas tabellen eller svarar API:t
 * fel fortsätter chatten utan beständighet (tabellen appliceras på eget
 * DB-mandat).
 */

import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { useOpenClawStore, type OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { classifyAgentMessage, type AgentMessageKind } from "@/lib/openclaw/agent-message-kind";
import { isBuilderWelcomeScope } from "@/lib/builder/studio-ui";
import { isFirstBuildReference, isSocialMessage } from "@/lib/builder/composer-route";
import { describeQuickEditReceipt, quickEditReceiptSchema, type QuickEditReceipt } from "./quick-edit-receipt";
import { parseOpenClawMessage } from "./text-field-actions";
import { verifiedRegistryChoicesSchema, type VerifiedRegistryChoices } from "./registry-advice-receipt";

export interface PersistedAgentMessage {
  id: string;
  role: "user" | "assistant";
  kind: AgentMessageKind;
  content: string;
  createdAt: string;
  meta: {
    anchorBuilderMessageId?: string | null;
    anchorBuilderMessageIndex?: number | null;
    builderTarget?: OpenClawMessage["builderTarget"];
    turnId?: string;
    originatingTurnId?: string;
    quickEditReceipt?: QuickEditReceipt;
    verifiedRegistryChoices?: VerifiedRegistryChoices;
  } | null;
}

export function agentMessagesUrl(chatId: string): string {
  return `${engineChatBaseUrl(chatId)}/agent-messages`;
}

/** Rader som redan kvitterats (eller kommit från servern) — skickas aldrig om. */
const persistedIds = new Set<string>();

// Only the first creation response can bind the current tab's welcome transcript.
// A normal project navigation never calls this function.
let welcomeHistory: { chatId: string; messages: OpenClawMessage[] } | null = null;
const unconfirmedWelcome = new Map<string, OpenClawMessage[]>();
const unconfirmedReceipts = new Map<string, OpenClawMessage[]>();

function studioWelcomeMessages(): OpenClawMessage[] {
  const state = useOpenClawStore.getState();
  if (!isBuilderWelcomeScope(state.scopeKey)) return [];
  const messages: OpenClawMessage[] = [];
  for (const message of state.messages) {
    if (message.hydrated || message.builderTarget || classifyAgentMessage(message) !== "chat" ||
      (message.role === "assistant" && message.delivery !== "complete")) continue;
    const content = message.role === "assistant" ? parseOpenClawMessage(message.content).visibleContent : message.content;
    if (content.trim()) messages.push({
      id: message.id, role: message.role, content, timestamp: message.timestamp, kind: "chat", anchorBuilderMessageIndex: 0,
    });
  }
  return messages;
}

/** A short, explicit order can refer back to the idea discussed before a site exists. */
export function studioFirstBuildBrief(order: string): string | null {
  if (!isFirstBuildReference(order)) return order;
  const messages = studioWelcomeMessages();
  const hasIdea = messages.some(({ role, content }) =>
    role === "user" && !isSocialMessage(content) && !isFirstBuildReference(content),
  );
  if (!hasIdea || !messages.some((message) => message.role === "assistant")) return null;
  const conversation = messages.map((message) => (message.role === "user" ? "Användaren" : "Sajtagenten") + ": " + message.content).join("\n\n");
  return order + "\n\nSamtalet om den här sajten före första bygget:\n" + conversation;
}

export function bindStudioWelcomeHistory(chatId: string): void {
  if (!chatId || welcomeHistory?.chatId === chatId) return;
  const messages = studioWelcomeMessages();
  if (!messages.some((message) => message.role === "user")) return;
  welcomeHistory = { chatId, messages };
  unconfirmedWelcome.set(chatId, messages);
  void persistAgentMessages(chatId, []);
}

/** Speglar routens gränser (`agent-messages/route.ts`): rader per POST och tecken per rad. */
export const AGENT_MESSAGES_MAX_PER_POST = 20;
export const AGENT_MESSAGE_MAX_CONTENT_CHARS = 20_000;

function clampContent(content: string): string {
  return content.length > AGENT_MESSAGE_MAX_CONTENT_CHARS
    ? `${content.slice(0, AGENT_MESSAGE_MAX_CONTENT_CHARS - 1)}…`
    : content;
}

function hydrateQuickEditReceipt(row: PersistedAgentMessage): Pick<OpenClawMessage, "quickEditReceipt"> {
  const parsed = quickEditReceiptSchema.safeParse(row.meta?.quickEditReceipt);
  return parsed.success ? { quickEditReceipt: parsed.data } : {};
}

export function toStoreMessage(row: PersistedAgentMessage): OpenClawMessage {
  const createdAt = Date.parse(row.createdAt);
  const registryAdvice = verifiedRegistryChoicesSchema.safeParse(row.meta?.verifiedRegistryChoices);
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    timestamp: Number.isFinite(createdAt) ? createdAt : 0,
    kind: row.kind,
    anchorBuilderMessageId: row.meta?.anchorBuilderMessageId ?? undefined,
    anchorBuilderMessageIndex:
      typeof row.meta?.anchorBuilderMessageIndex === "number"
        ? row.meta.anchorBuilderMessageIndex
        : undefined,
    builderTarget: row.meta?.builderTarget ?? null,
    ...(row.meta?.turnId ? { turnId: row.meta.turnId } : {}),
    ...(row.meta?.originatingTurnId ? { originatingTurnId: row.meta.originatingTurnId } : {}),
    ...hydrateQuickEditReceipt(row),
    ...(row.role === "assistant" && registryAdvice.success && { verifiedRegistryChoices: registryAdvice.data }),
    hydrated: true,
  };
}

export function toPersistedPayload(message: OpenClawMessage): Omit<PersistedAgentMessage, "createdAt"> & {
  timestamp: number;
} {
  return {
    id: message.id,
    role: message.role,
    kind: message.kind ?? "chat",
    content: clampContent(message.content),
    timestamp: message.timestamp,
    meta: {
      anchorBuilderMessageId: message.anchorBuilderMessageId ?? null,
      anchorBuilderMessageIndex: message.anchorBuilderMessageIndex ?? null,
      builderTarget: message.builderTarget ?? null,
      ...(message.turnId ? { turnId: message.turnId } : {}),
      ...(message.originatingTurnId ? { originatingTurnId: message.originatingTurnId } : {}),
      ...(message.quickEditReceipt ? { quickEditReceipt: message.quickEditReceipt } : {}),
      ...(message.verifiedRegistryChoices && { verifiedRegistryChoices: message.verifiedRegistryChoices }),
    },
  };
}

function isPersistedAgentMessage(value: unknown): value is PersistedAgentMessage {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    (row.role === "user" || row.role === "assistant") &&
    (row.kind === "chat" || row.kind === "internal") &&
    typeof row.content === "string" &&
    typeof row.createdAt === "string"
  );
}

/**
 * Läs historiken för `chatId` och fyll på storen — bara om samma chatt
 * fortfarande är öppen när svaret kommer.
 */
export async function hydrateAgentHistory(
  chatId: string,
  isStillCurrent: () => boolean,
): Promise<number> {
  if (isStillCurrent() && welcomeHistory) {
    if (welcomeHistory.chatId === chatId) {
      useOpenClawStore.getState().hydrateMessages(welcomeHistory.messages.map((message) => ({ ...message, hydrated: true })));
    }
    welcomeHistory = null;
  }
  try {
    const res = await fetch(agentMessagesUrl(chatId));
    if (!res.ok) return 0;
    const data = (await res.json().catch(() => null)) as { messages?: unknown } | null;
    if (!data || !Array.isArray(data.messages)) return 0;
    if (!isStillCurrent()) return 0;
    const rows = data.messages.filter(isPersistedAgentMessage);
    for (const row of rows) persistedIds.add(row.id);
    const messageIds = new Set(rows.map((row) => row.id));
    const receipts = new Map<string, QuickEditReceipt>();
    const messages = rows.map(toStoreMessage).filter((message) => {
      const receipt = message.quickEditReceipt;
      if (!receipt || !messageIds.has(receipt.actionId) || receipt.actionId === message.id) return true;
      receipts.set(receipt.actionId, receipt);
      return false;
    }).map((message) => {
      const receipt = receipts.get(message.id);
      return receipt ? { ...message, quickEditReceipt: receipt } : message;
    });
    useOpenClawStore.getState().hydrateMessages(messages);
    return messages.length;
  } catch {
    return 0;
  }
}

/**
 * Skriv ner allt i storen som ännu inte kvitterats. Anroparen lämnar hela
 * listan (inte bara senaste turen), så rader som släpptes efter ett misslyckat
 * försök följer med automatiskt nästa gång. Tomma platshållare, hydrerade
 * rader och redan kvitterade id:n hoppas över; större mängder delas upp i
 * routens batchstorlek. `true` bara när allt nytt faktiskt kvitterats.
 */
export async function persistAgentMessages(
  chatId: string,
  messages: readonly OpenClawMessage[],
): Promise<boolean> {
  const pending = unconfirmedWelcome.get(chatId) ?? [];
  const ordered = new Map([...pending, ...(unconfirmedReceipts.get(chatId) ?? []), ...messages.filter((message) => !message.hydrated)].map((message) => [message.id, message]));
  const fresh = [...ordered.values()].filter(
    (message) =>
      !persistedIds.has(message.id) && message.content.trim().length > 0,
  );
  if (fresh.length === 0) return false;
  for (const message of fresh) persistedIds.add(message.id);
  let allPersisted = true;
  for (let start = 0; start < fresh.length; start += AGENT_MESSAGES_MAX_PER_POST) {
    const batch = fresh.slice(start, start + AGENT_MESSAGES_MAX_PER_POST);
    if (!(await postBatch(chatId, batch))) {
      // Routen är fail-soft: ett DB-fel ger 200 med `persisted: false`. Bara ett
      // uttryckligt `persisted: true` är ett kvitto — annars släpps raderna så
      // nästa anrop (nästa avslutade tur) skickar dem igen.
      for (const message of batch) persistedIds.delete(message.id);
      allPersisted = false;
    } else {
      const confirmed = new Set(batch.map((message) => message.id));
      for (const queue of [unconfirmedWelcome, unconfirmedReceipts]) {
        const remaining = (queue.get(chatId) ?? []).filter((message) => !confirmed.has(message.id));
        if (remaining.length) queue.set(chatId, remaining);
        else queue.delete(chatId);
      }
    }
  }
  return allPersisted;
}

async function postBatch(chatId: string, batch: readonly OpenClawMessage[]): Promise<boolean> {
  try {
    const res = await fetch(agentMessagesUrl(chatId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: batch.map(toPersistedPayload) }),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { persisted?: unknown } | null;
    return data?.persisted === true;
  } catch {
    return false;
  }
}

/** A result is appended separately because the historical assistant row is immutable. */
export function recordQuickEditReceipt(chatId: string, scopeKey: string, receipt: QuickEditReceipt): void {
  const live = useOpenClawStore.getState();
  const related = live.scopeKey === scopeKey ? live.messages.find((message) => message.id === receipt.actionId) : undefined;
  if (related) {
    useOpenClawStore.setState((state) => ({
      messages: state.messages.map((message) => message.id === receipt.actionId ? { ...message, quickEditReceipt: receipt } : message),
    }));
  }
  const row: OpenClawMessage = {
    id: `${receipt.actionId.slice(0, 76)}:quick-edit:${crypto.randomUUID()}`,
    timestamp: Date.now(),
    role: "assistant",
    content: describeQuickEditReceipt(receipt),
    kind: "chat",
    ...(related && {
      anchorBuilderMessageId: related.anchorBuilderMessageId,
      anchorBuilderMessageIndex: related.anchorBuilderMessageIndex,
    }),
    quickEditReceipt: receipt,
  };
  unconfirmedReceipts.set(chatId, [...(unconfirmedReceipts.get(chatId) ?? []), row]);
  void persistAgentMessages(chatId, []);
}

export function resetAgentHistoryForTests(): void {
  welcomeHistory = null;
  unconfirmedWelcome.clear();
  unconfirmedReceipts.clear();
  persistedIds.clear();
}
