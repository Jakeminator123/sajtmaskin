import { ENGINE_CHATS_API_PREFIX, engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { ChatMessage } from "@/lib/builder/types";
import { pollBackoffDelayMs } from "@/lib/hooks/poll-backoff";
import { getCurrentInitBuildChoices, restoreSubmittedInitBuildChoices, storedInitBuildChoicesSchema } from "@/lib/builder/init-build-choices";
import { normalizeDesignTheme, type DesignTheme } from "@/lib/builder/theme-presets";

export type UserVersionSelection = { id: string; versionId: string };
type PendingBuildRequest = { id: string; scope: string; intent: string; url: string; body: Record<string, unknown>; chatId?: string; pageInstance?: string; versionSelectionId?: string };
const pageInstance = crypto.randomUUID();
const memory = new Map<string, PendingBuildRequest>();
const memoryOnly = new Set<string>();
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
  if (memoryOnly.has(scope)) return memory.get(scope);
  let saved = memory.get(scope);
  try { saved = JSON.parse(sessionStorage.getItem(prefix + scope) || "null") ?? saved; } catch { /* storage unavailable */ }
  return saved;
}
function readForRecovery(scope: string) {
  if (memoryOnly.has(scope)) return memory.get(scope);
  let raw: string | null;
  try { raw = sessionStorage.getItem(prefix + scope); } catch { return memory.get(scope); }
  if (!raw) return undefined;
  try { return JSON.parse(raw) ?? undefined; } catch { return undefined; }
}
function write(order: PendingBuildRequest) {
  memory.set(order.scope, order);
  try {
    sessionStorage.setItem(prefix + order.scope, JSON.stringify(order));
    memoryOnly.delete(order.scope);
  } catch { memoryOnly.add(order.scope); }
}
export function pendingBuildRequest(scope: string, intent: string, url: string, body: Record<string, unknown>, resumeInit?: { scope: string; chatId: string }, versionSelection?: UserVersionSelection): PendingBuildRequest {
  const canReuse = (saved: PendingBuildRequest) => !versionSelection || saved.versionSelectionId === versionSelection.id ||
    (saved.body?.meta as Record<string, unknown> | undefined)?.engineBaseVersionId === versionSelection.versionId;
  const reuse = (saved: PendingBuildRequest) => {
    if (!versionSelection || saved.versionSelectionId === versionSelection.id) return saved;
    const updated = { ...saved, versionSelectionId: versionSelection.id };
    write(updated);
    return updated;
  };
  if (resumeInit) {
    const init = read(resumeInit.scope);
    if (init?.chatId === resumeInit.chatId && init.intent === intent) {
      if (canReuse(init)) return reuse(init);
      // The next send deliberately starts from a chosen version instead of
      // recovering init. Do not revive the abandoned init receipt after F5.
      finishBuildRequest(init.scope, init.id);
    }
  }
  const saved = read(scope);
  if (saved?.intent === intent && canReuse(saved)) return reuse(saved);
  const next = { id: crypto.randomUUID(), scope, intent, url, body, pageInstance,
    ...(versionSelection && { versionSelectionId: versionSelection.id }),
  };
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
  memoryOnly.delete(scope);
  try {
    const stored = JSON.parse(sessionStorage.getItem(prefix + scope) || "null");
    if (stored?.id === id) sessionStorage.removeItem(prefix + scope);
  } catch { /* storage unavailable */ }
}

/** Read the receipt owner without creating or replacing an order. */
export function isBuildRequestPending(scope: string, id: string): boolean {
  return read(scope)?.id === id;
}

/** Local history may reopen a question only for this exact recoverable order. */
export function recoverableBuildRequestId(projectId: string | null | undefined, chatId: string, message: {
  role: string; content: string; pendingBuildRequestId?: unknown;
}): string | undefined {
  const id = message.pendingBuildRequestId;
  if (message.role !== "user" || typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) return;
  const scopes = [`${projectId ?? "project"}:${chatId}`, ...(projectId ? [`${projectId}:new`] : [])];
  for (const scope of scopes) {
    const saved = readForRecovery(scope);
    try {
      const initial = scope === `${projectId}:new`;
      if (!saved || saved.id !== id || saved.scope !== scope ||
          (initial && saved.chatId !== chatId) ||
          saved.url !== (initial ? `${ENGINE_CHATS_API_PREFIX}/stream` : `${engineChatBaseUrl(chatId)}/stream`) ||
          !saved.body || typeof saved.body.message !== "string" || !saved.body.message.trim()) continue;
      const intent = JSON.parse(saved.intent);
      const original = typeof saved.body.meta?.promptOriginal === "string" ? saved.body.meta.promptOriginal : saved.body.message;
      if (Array.isArray(intent) && intent[0] === message.content.trim() &&
          original.trim() === intent[0] &&
          intent.length === 3 && intent[1] && typeof intent[1] === "object" && !Array.isArray(intent[1])) {
        const choices = storedInitBuildChoicesSchema.safeParse(intent[2]);
        if (choices.success && normalizedJson(choices.data) === normalizedJson(intent[2])) return id;
      }
    } catch { /* An invalid local receipt cannot confer question ownership. */ }
  }
}

export function buildRequestIntent(message: string, options: unknown) {
  return normalizedJson([message.trim(), options, getCurrentInitBuildChoices()]);
}

/** A pending follow-up owns the palette before an older bound initial order. */
export function readPendingBuildDesignTheme(projectId: string | null | undefined, chatId: string): DesignTheme | null {
  if (!projectId) return null;
  for (const initial of [false, true]) {
    const scope = initial ? `${projectId}:new` : `${projectId}:${chatId}`;
    const saved = readForRecovery(scope);
    try {
      if (!saved || saved.scope !== scope || (initial && saved.chatId !== chatId) ||
          saved.url !== (initial ? `${ENGINE_CHATS_API_PREFIX}/stream` : `${engineChatBaseUrl(chatId)}/stream`)) continue;
      const submittedProject = (saved.body?.meta as Record<string, unknown> | undefined)?.appProjectId;
      if (submittedProject != null && submittedProject !== projectId) continue;
      const [text, controls] = JSON.parse(saved.intent);
      if (typeof text !== "string" || recoverableBuildRequestId(projectId, chatId, {
        role: "user", content: text, pendingBuildRequestId: saved.id,
      }) !== saved.id) continue;
      const theme = controls?.designThemePreset;
      // A valid older-format follow-up without a palette must not revive the
      // palette of an earlier init order instead.
      return typeof theme === "string" && normalizeDesignTheme(theme) === theme ? theme as DesignTheme : null;
    } catch { /* An invalid local receipt cannot restore a palette. */ }
  }
  return null;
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
  const response = await fetch(engineChatBaseUrl(chatId), { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Den sparade beställningen kunde inte läsas. Försök återansluta igen.");
  const data = await response.json();
  signal.throwIfAborted();
  if (data.id !== chatId || !Array.isArray(data.messages)) throw new Error("Ogiltig sparad byggchatt");
  return data.messages.filter((message: ChatMessage) => typeof message.id === "string" &&
    (message.role === "user" || message.role === "assistant") && typeof message.content === "string");
}

/** Follow this receipt, never resubmit a generation while observing it. */
export async function followReplayedBuildRequest(chatId: string, id: string, signal: AbortSignal, onSnapshot: (messages: ChatMessage[]) => void, onActivity: () => void): Promise<{ versionId?: string }> {
  const deadline = Date.now() + 20 * 60_000;
  let polls = 0;
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch(`${engineChatBaseUrl(chatId)}/build-request`, {
      signal, cache: "no-store", headers: { "x-build-request-id": id },
    });
    if (!response.ok) throw new Error("Den sparade beställningen kunde inte följas. Försök återansluta igen.");
    const { state, versionId } = await response.json();
    signal.throwIfAborted();
    if (state === "failed") throw new ConfirmedBuildFailure("Det tidigare byggförsöket avslutades utan en ny artefakt. Försök igen.");
    // Read AFTER the terminal marker. A snapshot from before completion may
    // contain the previous turn's version/question and must not end this order.
    if (state === "completed") {
      const messages = await readReplayedBuildChat(chatId, signal);
      signal.throwIfAborted();
      onSnapshot(messages);
      return typeof versionId === "string" && versionId ? { versionId } : {};
    }
    if (state !== "pending") throw new Error("Byggförsökets utfall är fortfarande okänt. Samma order behålls för återanslutning.");
    if (Date.now() >= deadline) throw new Error("Beställningen följs fortfarande av servern. Försök återansluta igen.");
    onActivity();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener("abort", aborted);
      // Share the builder's read backoff: 4s initially, then cap at 15s + jitter.
      const delay = pollBackoffDelayMs(4000, ++polls, { maxMs: 15_000 });
      const timer = setTimeout(() => { cleanup(); resolve(); }, delay);
      const aborted = () => { clearTimeout(timer); cleanup(); reject(signal.reason); };
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }
}
