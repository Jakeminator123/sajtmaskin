import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { ChatMessage } from "@/lib/builder/types";
import { getCurrentInitBuildChoices, restoreSubmittedInitBuildChoices } from "@/lib/builder/init-build-choices";

type PendingBuildRequest = { id: string; scope: string; intent: string; url: string; body: Record<string, unknown>; chatId?: string; pageInstance?: string };
const pageInstance = crypto.randomUUID();
const memory = new Map<string, PendingBuildRequest>();
const prefix = "sajtmaskin:pending-build:";
/** A server `done` frame confirmed failure; unlike a transport error, this attempt has ended. */
export class ConfirmedBuildFailure extends Error {}

function normalizedJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, normalize(child)]));
    return input;
  };
  return JSON.stringify(normalize(value));
}

/** Preserve the original endpoint and payload too: init retries may already have a chat id. */
function read(scope: string) {
  let saved = memory.get(scope);
  try { saved = JSON.parse(sessionStorage.getItem(prefix + scope) || "null") ?? saved; } catch { /* storage unavailable */ }
  return saved;
}
function write(order: PendingBuildRequest) {
  memory.set(order.scope, order);
  try { sessionStorage.setItem(prefix + order.scope, JSON.stringify(order)); } catch { /* memory fallback */ }
}
export function pendingBuildRequest(scope: string, intent: string, url: string, body: Record<string, unknown>, resumeInit?: { scope: string; chatId: string }): PendingBuildRequest {
  if (resumeInit) {
    const init = read(resumeInit.scope);
    if (init?.chatId === resumeInit.chatId && init.intent === intent) return init;
  }
  const saved = read(scope);
  if (saved?.intent === intent) return saved;
  const next = { id: crypto.randomUUID(), scope, intent, url, body, pageInstance };
  write(next);
  return next;
}

export function bindPendingBuildChat(scope: string, id: string, chatId: string) {
  const order = read(scope);
  if (order?.id === id) write({ ...order, chatId });
}

export function isDefiniteBuildRejection(status: number, data: Record<string, unknown> | null) {
  if ([400, 401, 403, 404, 412].includes(status)) return true;
  return status === 409 && ["stale_base_version", "build_request_failed"].includes(String(data?.reason));
}

export function finishBuildRequest(scope: string, id: string) {
  const saved = memory.get(scope);
  if (saved && saved.id !== id) return;
  memory.delete(scope);
  try {
    const stored = JSON.parse(sessionStorage.getItem(prefix + scope) || "null");
    if (stored?.id === id) sessionStorage.removeItem(prefix + scope);
  } catch { /* storage unavailable */ }
}

/** Read the receipt owner without creating or replacing an order. */
export function isBuildRequestPending(scope: string, id: string): boolean {
  return read(scope)?.id === id;
}

export function buildRequestIntent(message: string, options: unknown) {
  return normalizedJson([message.trim(), options, getCurrentInitBuildChoices()]);
}

function matchesSubmittedInputs(saved: PendingBuildRequest, message: string, options: unknown, controls: Record<string, unknown>) {
  const [text, input] = JSON.parse(saved.intent);
  if (text !== message.trim() || normalizedJson(input.options ?? {}) !== normalizedJson(options ?? {})) return false;
  const normalize = (value: unknown) => value === "" || value == null ? null : value;
  return !Object.entries(controls).some(([key, value]) => normalizedJson(normalize(input[key])) !== normalizedJson(normalize(value)));
}

/** Recover lost in-memory choices before brief preparation or construction of a retry body. */
export function restorePendingBuildChoices(scope: string, message: string, options: unknown, controls: Record<string, unknown>, resumeInit?: { scope: string; chatId: string }) {
  const initial = resumeInit ? read(resumeInit.scope) : undefined;
  const saved = initial?.chatId === resumeInit?.chatId && initial ? initial : read(scope);
  if (!saved || saved.pageInstance === pageInstance) return;
  try {
    if (!matchesSubmittedInputs(saved, message, options, controls)) return;
    const choices = JSON.parse(saved.intent)[2];
    if (restoreSubmittedInitBuildChoices(choices)) write({ ...saved, pageInstance });
  } catch { /* Malformed local snapshots are not applied to current controls. */ }
}

/** Read-only check before the separate paid initial-brief endpoint is called. */
export function pendingInitialBuild(scope: string, message: string, options: unknown, controls: Record<string, unknown>) {
  restorePendingBuildChoices(scope, message, options, controls);
  const saved = read(scope);
  if (!saved) return null;
  try {
    const choices = JSON.parse(saved.intent)[2];
    if (!matchesSubmittedInputs(saved, message, options, controls) || normalizedJson(choices) !== normalizedJson(getCurrentInitBuildChoices())) return null;
    return saved;
  } catch { return null; }
}

export async function readReplayedBuildChat(chatId: string, signal: AbortSignal): Promise<ChatMessage[]> {
  const response = await fetch(engineChatBaseUrl(chatId), { signal });
  if (!response.ok) throw new Error("Den sparade beställningen kunde inte läsas. Försök återansluta igen.");
  const data = await response.json();
  signal.throwIfAborted();
  if (data.id !== chatId || !Array.isArray(data.messages)) throw new Error("Ogiltig sparad byggchatt");
  return data.messages.filter((message: ChatMessage) => typeof message.id === "string" &&
    (message.role === "user" || message.role === "assistant") && typeof message.content === "string");
}
