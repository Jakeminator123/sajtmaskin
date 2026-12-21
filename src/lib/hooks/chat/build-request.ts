import { toast } from "sonner";
import { ENGINE_CHATS_API_PREFIX, engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { ChatMessage } from "@/lib/builder/types";
import { pollBackoffDelayMs } from "@/lib/hooks/poll-backoff";
import { getCurrentInitBuildChoices, restoreSubmittedInitBuildChoices, storedInitBuildChoicesSchema } from "@/lib/builder/init-build-choices";
import { normalizeDesignTheme, type DesignTheme } from "@/lib/builder/theme-presets";
import { DEFAULT_SCAFFOLD_ID, DEFAULT_SCAFFOLD_MODE } from "@/lib/builder/defaults";
import { GENERATION_IN_PROGRESS_MESSAGE } from "./helpers-errors";
import { UNCONFIRMED_REGISTER_ADDRESS_MESSAGE, UNCONFIRMED_REGISTER_ADDRESS_REASON } from "@/lib/kostnadsfri/register-address-guard";
import { SYSTEM_AUTOFIX_UNVERIFIED_REASON } from "@/lib/api/engine/chats/system-autofix";

export type UserVersionSelection = { id: string; versionId: string };
export type BuildControlRecoveryContext = {
  projectId?: string | null;
  chatId?: string | null;
  scaffoldSelectionChanged?: boolean;
  versionSelection?: UserVersionSelection;
};
type PendingBuildRequest = { id: string; scope: string; intent: string; url: string; body: Record<string, unknown>; chatId?: string; pageInstance?: string; versionSelectionId?: string };
const pageInstance = crypto.randomUUID();
const memory = new Map<string, PendingBuildRequest>();
const memoryOnly = new Set<string>();
const prefix = "sajtmaskin:pending-build:";
/** A server `done` frame confirmed failure; unlike a transport error, this attempt has ended. */
export class ConfirmedBuildFailure extends Error {}
/** The build ended, but whether it saved anything is unknown: never a reason to rebuild. */
export class UnknownBuildOutcome extends Error {}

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

/** The server's refusal of a repair past the free ones on a waived version (2026-12-12). */
export const REPAIR_CAP_REACHED_REASON = "repair_cap_reached";

/**
 * SM-204: `code` of the version repair cap's 403 (SM-200), the server's
 * `QUALITY_GATE_VERSION_REPAIR_CAP_CODE`. Written out here so the client
 * bundle never imports the billing service.
 */
export const VERSION_REPAIR_CAP_CODE = "quality_gate_version_repair_cap";

/**
 * B9: Alinas tur förde in registrets obekräftade gatuadress; servern stoppade
 * den före allt arbete. Koden och klartexten har en källa, spärrens modul.
 */
export { UNCONFIRMED_REGISTER_ADDRESS_MESSAGE, UNCONFIRMED_REGISTER_ADDRESS_REASON };

/** SM-201: the server could not verify the automatic fix and ran nothing (`system-autofix.ts`). */
export { SYSTEM_AUTOFIX_UNVERIFIED_REASON };

/**
 * B1 on #2290: the guard on our cost refused the build start (the server's
 * `OUR_COST_GUARD_CODE`). Written out here so the client bundle never imports
 * the billing service.
 */
export const OUR_COST_RETRY_LIMIT_REASON = "our_cost_retry_limit";

export function isDefiniteBuildRejection(status: number, data: Record<string, unknown> | null) {
  if ([400, 401, 403, 404, 412].includes(status)) return true;
  return status === 409 && ["stale_base_version", "build_request_failed", "draft_needs_first_build",
    "quick_start_taken", REPAIR_CAP_REACHED_REASON, UNCONFIRMED_REGISTER_ADDRESS_REASON,
    SYSTEM_AUTOFIX_UNVERIFIED_REASON, OUR_COST_RETRY_LIMIT_REASON].includes(String(data?.reason));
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

/** Recover only a validated submitted request; its original body remains immutable. */
export function restorePendingBuildChoices(scope: string, message: string, options: unknown, controls: Record<string, unknown>, resumeInit?: { scope: string; chatId: string }, context: BuildControlRecoveryContext = {}) {
  const projectId = context.projectId ?? scope.slice(0, scope.lastIndexOf(":"));
  const chatId = context.chatId ?? resumeInit?.chatId ?? (scope.endsWith(":new") ? null : scope.slice(scope.lastIndexOf(":") + 1));
  // The pending follow-up is more specific than an older bound init. Only a
  // matching message/options pair can select either receipt.
  for (const candidateScope of [scope, ...(resumeInit && resumeInit.scope !== scope ? [resumeInit.scope] : [])]) {
    const saved = readForRecovery(candidateScope) as PendingBuildRequest | undefined;
    try {
      const initial = candidateScope.endsWith(":new");
      const url = initial ? `${ENGINE_CHATS_API_PREFIX}/stream` : `${engineChatBaseUrl(chatId!)}/stream`;
      if (!saved || saved.scope !== candidateScope || saved.url !== url ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(saved.id) ||
          (initial && chatId && saved.chatId !== chatId) || typeof saved.body?.message !== "string") continue;
      const bodyMeta = saved.body.meta as Record<string, unknown> | undefined;
      if (bodyMeta?.appProjectId != null && bodyMeta.appProjectId !== projectId) continue;
      const original = typeof bodyMeta?.promptOriginal === "string" ? bodyMeta.promptOriginal : saved.body.message;
      const intent = JSON.parse(saved.intent);
      if (!Array.isArray(intent) || intent.length !== 3 || intent[0] !== message.trim() ||
          original.trim() !== intent[0] || !intent[1] || typeof intent[1] !== "object" || Array.isArray(intent[1])) continue;
      const storedChoices = storedInitBuildChoicesSchema.safeParse(intent[2]);
      if (!storedChoices.success || normalizedJson(storedChoices.data) !== normalizedJson(intent[2])) continue;
      const selection = context.versionSelection;
      if (selection && saved.versionSelectionId !== selection.id && bodyMeta?.engineBaseVersionId !== selection.versionId) continue;
      const input = intent[1] as Record<string, unknown>;
      const recovered = { ...controls };
      const reloaded = saved.pageInstance !== pageInstance;
      // The request and per-chat instruction owner both trim this field. Keep
      // older raw intent strings only when their actual instruction is equal.
      const instructionText = (value: unknown) => typeof value === "string" ? value.trim() : value == null ? "" : value;
      if (instructionText(input.systemPrompt) === instructionText(controls.systemPrompt)) {
        if (Object.hasOwn(input, "systemPrompt")) recovered.systemPrompt = input.systemPrompt;
        else delete recovered.systemPrompt;
      }
      if (reloaded && recovered.promptHandoffId == null && typeof input.promptHandoffId === "string") {
        recovered.promptHandoffId = input.promptHandoffId;
      }
      if (reloaded && !context.scaffoldSelectionChanged && controls.scaffoldMode === DEFAULT_SCAFFOLD_MODE &&
          controls.scaffoldId == null && ["auto", "manual", "off"].includes(String(input.scaffoldMode)) &&
          (input.scaffoldId == null || typeof input.scaffoldId === "string")) {
        recovered.scaffoldMode = input.scaffoldMode;
        recovered.scaffoldId = input.scaffoldId ?? DEFAULT_SCAFFOLD_ID;
      }
      let customerPreferenceChanged = false;
      for (const [effective, raw] of [
        ["enableImageMaterialization", "blobMediaPreference"],
        ["enableImageGenerations", "imageGenerationPreference"],
      ]) {
        const preference = controls[raw];
        if (typeof preference !== "boolean") continue;
        // A legacy true effective value proves the preference was enabled;
        // a legacy false value is deliberately ambiguous.
        const submittedPreference = typeof input[raw] === "boolean" ? input[raw] : input[effective] === true ? true : undefined;
        if (submittedPreference !== undefined && submittedPreference !== preference) { customerPreferenceChanged = true; break; }
        if (reloaded && submittedPreference === preference) recovered[effective] = input[effective];
        if (input[raw] === undefined) delete recovered[raw];
      }
      if (customerPreferenceChanged) continue;
      if (!matchesSubmittedInputs(saved, message, options, recovered)) continue;
      if (reloaded) restoreSubmittedInitBuildChoices(storedChoices.data);
      if (normalizedJson(storedChoices.data) !== normalizedJson(getCurrentInitBuildChoices())) continue;
      // Keep the receipt's page of origin. Later retries on this same reloaded
      // page still need to distinguish lost inputs from explicit new choices.
      return { order: saved, controls: recovered };
    } catch { /* Malformed local snapshots cannot restore an order. */ }
  }
}

/** Read-only check before the separate paid initial-brief endpoint is called. */
export function pendingInitialBuild(scope: string, message: string, options: unknown, controls: Record<string, unknown>, context?: BuildControlRecoveryContext) {
  return restorePendingBuildChoices(scope, message, options, controls, undefined, context)?.order ?? null;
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

/**
 * Lines the customer sees after the connection to a build was lost. `running`
 * replaces `checking` once the receipt says the build is still going: it
 * finishes on the server without the customer (H24). `failed` is said only
 * when the server knows nothing was saved; when it cannot know, the line is
 * `unknown`, which offers no new build. Every line is shown after «Varning: »
 * (`appendStreamWarning`), so it has to read as a warning.
 */
export const STALLED_BUILD_MESSAGES = {
  checking: "Vi tappade kontakten med bygget. Vi kollar om det hann bli klart …",
  running: "Kontakten bröts, men bygget fortsätter på servern. Den nya versionen visas här när den är klar.",
  failed: "Bygget avbröts innan något sparades. Tryck på Försök igen för att bygga på nytt.",
  unknown: "Bygget stannade och vi kan inte se om något hann sparas. Titta i versionslistan, eller ladda om sidan, innan du bygger igen.",
  unresolved: "Vi kunde inte nå bygget just nu. Tryck på Försök igen för att kolla igen.",
} as const;

/** A «Försök igen» belongs to the chat its failure happened in (`null`: a new site before its chat existed). */
export type BuildRetry = { chatId: string | null; run: () => void };
const BUILD_RETRY_TOAST_ID = "sajtmaskin-build-retry";
let retryOfferedInChat: string | null | undefined;
function retryToast(retry: BuildRetry, label = "Försök igen") {
  retryOfferedInChat = retry.chatId;
  return {
    id: BUILD_RETRY_TOAST_ID, duration: Infinity, closeButton: true,
    action: { label, onClick: () => { retryOfferedInChat = undefined; retry.run(); } },
  };
}

/** The button that starts the paid repair; nothing else starts it. */
export const PAID_REPAIR_ACTION_LABEL = "Reparera för credits";

/**
 * Ägarbeslut 2026-12-12 («ja 2»): the server refused a repair past the two
 * free ones on a version waived after our fault, before anything ran. The
 * customer reads why and what it costs, and only their click starts the paid
 * repair (`retry` resends with `acceptPaidRepair`). Like «Försök igen» it is
 * one toast at a time, removed by a new send or by leaving the chat.
 */
export function announcePaidRepairOffer(message: string, retry: BuildRetry): string {
  toast.message(message, retryToast(retry, PAID_REPAIR_ACTION_LABEL));
  return message;
}

/**
 * At most one retry is on screen, and only while it still applies: a new send
 * removes it, and so does leaving the chat it was offered in (pass the chat
 * now open). Otherwise a late click would resend into another chat, or order
 * a build that already ran again.
 */
export function dismissBuildRetry(openChatId?: string | null) {
  if (retryOfferedInChat === undefined) return;
  if (openChatId !== undefined && openChatId === retryOfferedInChat) return;
  retryOfferedInChat = undefined;
  toast.dismiss(BUILD_RETRY_TOAST_ID);
}

/**
 * Tell the customer what a given-up build became and return the chat line.
 * The retry stays on screen until it is used, closed or no longer applies,
 * so nobody has to reload to build again. An unknown outcome gets no retry.
 */
export function announceStalledBuild(state: Exclude<StalledBuildOutcome["state"], "completed">, retry: BuildRetry): string {
  const message = STALLED_BUILD_MESSAGES[state];
  if (state === "unknown") toast.message(message);
  else toast.message(message, retryToast(retry));
  return message;
}

/**
 * A 409 from the build lock. A sender that keeps the customer's text (the
 * composer) needs the line alone; any other sender (Laga, repairs) gets the
 * retry on screen, since the customer has nothing else to press.
 */
export function announceBuildBusy(retry?: BuildRetry): string {
  if (!retry) toast.error(GENERATION_IN_PROGRESS_MESSAGE);
  else toast.error(GENERATION_IN_PROGRESS_MESSAGE, retryToast(retry));
  return GENERATION_IN_PROGRESS_MESSAGE;
}

/**
 * The background check that follows a given-up build belongs to the chat it
 * was started in. Marked so that leaving that chat can stop it before it
 * writes the old chat's messages over the new one.
 */
const buildChecks = new WeakSet<AbortController>();
export function startBuildCheck(): AbortController {
  const check = new AbortController();
  buildChecks.add(check);
  return check;
}
export function isBuildCheck(controller: AbortController | null | undefined): boolean {
  return Boolean(controller && buildChecks.has(controller));
}

export type StalledBuildOutcome =
  | { state: "completed"; versionId?: string }
  | { state: "failed" }
  | { state: "unknown" }
  | { state: "unresolved" };

/**
 * Avbryt: ask the server to stop this order wherever its build runs. Leaving
 * the page, switching chat or losing the network never calls this; those
 * builds run on, and the customer can come back to them. A new site before
 * the server named its chat is stopped through its project, resolved the way
 * the create stream resolved it. `keepalive` lets the request outlive a
 * navigation right after Avbryt. Failures are silent: the build then simply
 * finishes and is charged as a finished build.
 */
export function requestBuildStop(
  target: { chatId?: string | null; appProjectId?: string | null; projectId?: string | null },
  id: string,
): Promise<void> {
  let url: string | null = null;
  if (target.chatId) url = `${engineChatBaseUrl(target.chatId)}/build-request`;
  else if (target.appProjectId || target.projectId) {
    const query = new URLSearchParams();
    if (target.appProjectId) query.set("appProjectId", target.appProjectId);
    if (target.projectId) query.set("projectId", target.projectId);
    url = `${ENGINE_CHATS_API_PREFIX}/build-request?${query.toString()}`;
  }
  if (!url) return Promise.resolve();
  return fetch(url, { method: "DELETE", headers: { "x-build-request-id": id }, keepalive: true })
    .then(() => undefined, () => undefined);
}

/** The newest order in a chat, as a returning customer finds it (`none`: nothing from the last day). */
export type ChatBuild =
  | { state: "pending" | "failed"; buildRequestId?: string; newSite?: boolean; stopped?: boolean; message?: string }
  | { state: "completed"; versionId?: string }
  | { state: "unknown" | "none" };

/** Read-only. A null result means the server could not be asked; nothing is shown then. */
export async function readChatBuild(chatId: string, signal: AbortSignal): Promise<ChatBuild | null> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/build-request`, { signal, cache: "no-store" });
    if (!response.ok) return null;
    const data = await response.json();
    return data && typeof data.state === "string" ? data as ChatBuild : null;
  } catch {
    return null;
  }
}

/**
 * The connection to a build was lost: read what its order became instead of
 * showing an error. The build runs on after its client leaves (H24) and marks
 * the receipt when it ends, and a receipt that outlived any build ends too
 * (failed when its chat got nothing since, otherwise unknown), so following
 * it ends. A failed
 * order is finished here so that a new attempt gets a new order id. An
 * unknown outcome may have saved a paid version, so its order is kept and no
 * retry is offered; an unresolved read is kept so a retry reconnects to it.
 * `onRunning` runs once, at the first read that finds the build still going.
 * Never resubmits.
 */
export async function resolveStalledBuildRequest(
  chatId: string,
  order: { scope: string; id: string },
  signal: AbortSignal,
  onSnapshot: (messages: ChatMessage[]) => void,
  onRunning?: () => void,
): Promise<StalledBuildOutcome> {
  let running = false;
  const pending = () => {
    if (running) return;
    running = true;
    onRunning?.();
  };
  try {
    const replayed = await followReplayedBuildRequest(chatId, order.id, signal, onSnapshot, pending);
    finishBuildRequest(order.scope, order.id);
    return { state: "completed", ...replayed };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ConfirmedBuildFailure) {
      finishBuildRequest(order.scope, order.id);
      return { state: "failed" };
    }
    return { state: error instanceof UnknownBuildOutcome ? "unknown" : "unresolved" };
  }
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
    if (state !== "pending") throw new UnknownBuildOutcome("Byggförsökets utfall är fortfarande okänt. Samma order behålls för återanslutning.");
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
