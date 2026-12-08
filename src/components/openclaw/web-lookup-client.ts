/**
 * Klientsidan av Alinas webb- och domänuppslag (B1, B5): anropet till
 * `agent-lookup` och kortet där kunden godkänner en sidläsning.
 *
 * Godkännandet är en liten modulbunden butik, som kvittona i
 * `OpenClawMessage`: nycklarna är meddelande-id:n från den här sessionen.
 */
import { useSyncExternalStore } from "react";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import {
  buildWebLookupUnavailableTurn,
  type OpenClawWebLookupAction,
} from "@/lib/openclaw/web-lookup";

export type WebLookupOutcome = { turn: string } | { needsApproval: true };

export async function requestWebLookupTurn(
  chatId: string,
  action: OpenClawWebLookupAction,
  options: { approved?: boolean; signal?: AbortSignal } = {},
): Promise<WebLookupOutcome> {
  const body = action.type === "search_web"
    ? { kind: action.type, query: action.query }
    : action.type === "read_source_page"
      ? { kind: action.type, url: action.url, approved: options.approved === true }
      : { kind: action.type, domains: action.domains };
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/agent-lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: options.signal,
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => null)) as { ok?: unknown; turn?: unknown; error?: unknown } | null;
    if (response.status === 409 && data?.error === "needs_approval") return { needsApproval: true };
    if (response.ok && data?.ok === true && typeof data.turn === "string" && data.turn.trim()) return { turn: data.turn };
  } catch {
    // faller till beskedet nedan
  }
  return { turn: buildWebLookupUnavailableTurn(action.type) };
}

const pending = new Set<string>();
const listeners = new Set<() => void>();
type DecisionHandler = (messageId: string, approved: boolean) => void;
const decisionHandlers = new Set<DecisionHandler>();

function emit() {
  for (const listener of listeners) listener();
}

export function markSourcePageApprovalPending(messageId: string) {
  if (pending.has(messageId)) return;
  pending.add(messageId);
  emit();
}

export function clearSourcePageApproval(messageId: string) {
  if (pending.delete(messageId)) emit();
}

export function isSourcePageApprovalPending(messageId: string): boolean {
  return pending.has(messageId);
}

export function useSourcePageApprovalPending(messageId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending.has(messageId),
    () => false,
  );
}

/** Kundens val i kortet. Den som kör uppslagen (`SajtagentProvider`) tar emot det. */
export function decideSourcePage(messageId: string, approved: boolean) {
  if (!pending.has(messageId)) return;
  clearSourcePageApproval(messageId);
  for (const handler of decisionHandlers) handler(messageId, approved);
}

export function onSourcePageDecision(handler: DecisionHandler): () => void {
  decisionHandlers.add(handler);
  return () => decisionHandlers.delete(handler);
}

export function resetSourcePageApprovalsForTests() {
  pending.clear();
  decisionHandlers.clear();
  emit();
}
