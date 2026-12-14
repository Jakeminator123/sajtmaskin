import { createHash } from "node:crypto";
import { and, desc, eq, getTableName, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { engineChats, engineMessages, engineVersions, generationBillings, promptHandoffs, transactions } from "@/lib/db/schema";
import { ENGINE_ROUTE_BUDGET_SECONDS } from "@/lib/gen/defaults";
import { F3_CONTINUATION_DESIGN_ROUND_NOTICE } from "@/lib/gen/stream/f3-continuation";

/** Private durable orders share the existing handoff store, never its public consume API. */
export const BUILD_REQUEST_PREFIX = "build_request:";
export const BUILD_REQUEST_SOURCE = "engine-build-request";
const SOURCE = BUILD_REQUEST_SOURCE;

/**
 * A receipt is written inside the create/follow-up request, and nothing in
 * that request (its `after()` cleanup included) runs past the route's baked
 * `maxDuration`. A receipt still pending after that ceiling therefore belongs
 * to an invocation that no longer exists; the minute of margin covers the
 * last receipt write in flight at the ceiling. Compared in SQL against the
 * database clock, the same clock that stamped `created_at`.
 */
export const BUILD_REQUEST_DEAD_AFTER_SECONDS = ENGINE_ROUTE_BUDGET_SECONDS + 60;
/**
 * A column with its table spelled out. As a field of a single-table SELECT,
 * drizzle prints a column that sits directly in the expression without its
 * table, and inside the subqueries below a bare `created_at` is the
 * subquery's own column: the comparison with the receipt then always holds.
 */
const col = (column: PgColumn): SQL => sql`${sql.identifier(getTableName(column.table))}.${sql.identifier(column.name)}`;
// Built per query, so importing this module never reads the schema (route tests mock it).
const receiptOutlivedItsBuild = () => sql<boolean>`${col(promptHandoffs.created_at)} < now() - ${BUILD_REQUEST_DEAD_AFTER_SECONDS} * interval '1 second'`;
/**
 * The age of a receipt only says that its invocation is gone, not that it
 * saved nothing: a build saves its version, then charges it (`commitCredits`),
 * and only then marks the receipt (generation-stream-post-finalize.ts). An
 * invocation that died in between leaves a pending receipt behind a saved,
 * charged version. So a dead receipt counts as "nothing saved" only when its
 * chat has no version, billing marker or answer stamped at or after the
 * receipt, and the order has no fixed charge. The timestamps come from the
 * database clock (`NOW()`). A later run in the same chat can also match;
 * that reads as unknown, never as permission to build again.
 *
 * An order can also end without a version: a plan, an answer or a question
 * is saved as an assistant message, and only then is the receipt marked, and
 * the fixed price charged for a plan or a question (plan-mode-persist.ts,
 * `finishWithoutVersion`; a failed order costs 0, F07). The
 * message is found by time like a version. The charge carries the order's id
 * as its idempotency key (`fixedChargeKey` in credits-handler.ts), so it is
 * found by the order itself even when no message was saved. One assistant
 * line is no result: the F3 notice is written before its build starts.
 */
const artifactSinceReceipt = () => sql<boolean>`case when ${receiptOutlivedItsBuild()} then (
  exists (select 1 from ${engineVersions} where ${col(engineVersions.chatId)} = ${col(promptHandoffs.payload)}->>'chatId'
    and ${col(engineVersions.createdAt)} >= ${col(promptHandoffs.created_at)})
  or exists (select 1 from ${generationBillings} where ${col(generationBillings.chat_id)} = ${col(promptHandoffs.payload)}->>'chatId'
    and ${col(generationBillings.created_at)} >= ${col(promptHandoffs.created_at)})
  or exists (select 1 from ${engineMessages} where ${col(engineMessages.chatId)} = ${col(promptHandoffs.payload)}->>'chatId'
    and ${col(engineMessages.role)} = 'assistant' and ${col(engineMessages.content)} <> ${F3_CONTINUATION_DESIGN_ROUND_NOTICE}
    and ${col(engineMessages.createdAt)} >= ${col(promptHandoffs.created_at)})
  or exists (select 1 from ${transactions} where ${col(transactions.user_id)} = ${col(promptHandoffs.user_id)}
    and ${col(transactions.idempotency_key)} = ${col(promptHandoffs.id)})
) else false end`;

type ReceiptPayload = Record<string, unknown> | null | undefined;
/** Pending without a terminal marker after the ceiling: the invocation that owned it no longer exists. */
export function isDeadPendingReceipt(payload: ReceiptPayload, outlivedItsBuild: boolean): boolean {
  return outlivedItsBuild && payload?.pending === true && payload.settled !== true && payload.failed !== true;
}
/**
 * A dead receipt whose chat got no version, charge or answer since it was
 * written and whose order was never charged: it reads as failed and the same
 * order may build again.
 */
function isAbandonedReceipt(row: { payload: ReceiptPayload; outlived: boolean; artifactSince: boolean }): boolean {
  return isDeadPendingReceipt(row.payload, row.outlived) && row.artifactSince !== true;
}
/** `key` is the client's own order id, kept so a returning customer can follow or stop the order. */
export type BuildRequest = { id: string; userId: string; projectId: string; digest: string; key?: string };
export type BuildRequestOutcome = { state: "pending" | "completed" | "failed" | "unknown"; versionId?: string };
export const validBuildRequestId = (id: string | null) => id === null || /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
const receiptId = (userId: string, projectId: string, key: string) =>
  BUILD_REQUEST_PREFIX + createHash("sha256").update(JSON.stringify([userId, projectId, key])).digest("hex");

/** A generation lock as the build holds it: compare-and-delete needs the exact token. */
export type BuildRequestLock = { chatId: string; token: string; scope?: "user" };
/** What the build wrote at admission, so Avbryt can release its locks and a returning customer can retry. */
export type BuildRequestAdmission = {
  userLock?: BuildRequestLock | null;
  chatLock?: BuildRequestLock | null;
  /** The customer's order text, for «Försök igen» after a build that failed while nobody watched. */
  message?: string;
  newSite?: boolean;
  /**
   * L2 PR C: the confirmed build basis the order builds. Its `id` is what
   * `claimPreparationStart` reads as `payload->'preparation'->>'id'`, so this
   * receipt locks that confirmation against every other order key.
   */
  preparation?: { id: string; revision: number; digest: string };
};

function lockOf(value: unknown): BuildRequestLock | null {
  if (!value || typeof value !== "object") return null;
  const { chatId, token, scope } = value as Record<string, unknown>;
  if (typeof chatId !== "string" || !chatId || typeof token !== "string" || !token) return null;
  return { chatId, token, ...(scope === "user" && { scope: "user" as const }) };
}
const lockField = (lock: BuildRequestLock | null | undefined) =>
  lock ? { chatId: lock.chatId, token: lock.token, ...(lock.scope && { scope: lock.scope }) } : undefined;

type ReceiptRow = { payload: ReceiptPayload; outlived: boolean; artifactSince: boolean };
function outcomeOf(row: ReceiptRow): BuildRequestOutcome {
  const payload = row.payload!;
  if (payload.failed === true) return { state: "failed" };
  if (payload.pending === false) return { state: "completed",
    ...(typeof payload.versionId === "string" && payload.versionId && { versionId: payload.versionId }) };
  if (isDeadPendingReceipt(payload, row.outlived)) return { state: isAbandonedReceipt(row) ? "failed" : "unknown" };
  if (payload.pending === true && payload.settled !== true) return { state: "pending" };
  // Old receipts cannot tie a later message/version to this exact execution.
  return { state: "unknown" };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]),
  );
  return value;
}

export function identifyBuildRequest(req: Request, userId: string, projectId: string, body: unknown): BuildRequest | null {
  const key = req.headers.get("x-build-request-id");
  if (!key) return null; // Existing callers remain compatible; the builder always sends a key.
  if (!validBuildRequestId(key)) {
    throw new Error("Invalid build request id");
  }
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  return { id: receiptId(userId, projectId, key), userId, projectId, key,
    digest: hash(JSON.stringify(canonical({ path: new URL(req.url).pathname, body }))) };
}

function condition(order: BuildRequest) {
  return and(eq(promptHandoffs.id, order.id), eq(promptHandoffs.user_id, order.userId),
    eq(promptHandoffs.project_id, order.projectId), eq(promptHandoffs.source, SOURCE));
}

/** Read-only observation: a chat binding is acceptance, never proof of completion. */
export async function readBuildRequestState(userId: string, projectId: string, key: string, chatId: string): Promise<BuildRequestOutcome["state"]> {
  return (await readBuildRequestOutcome(userId, projectId, key, chatId)).state;
}

/** An artifact belongs to this completed order, never to the chat's current latest version. */
export async function readBuildRequestOutcome(userId: string, projectId: string, key: string, chatId: string): Promise<BuildRequestOutcome> {
  if (!validBuildRequestId(key)) return { state: "unknown" };
  const { db } = await import("@/lib/db/client");
  const id = receiptId(userId, projectId, key);
  const [row] = await db.select({ payload: promptHandoffs.payload, outlived: receiptOutlivedItsBuild(), artifactSince: artifactSinceReceipt() })
    .from(promptHandoffs).where(condition({ id, userId, projectId, digest: "" })).limit(1);
  if (row?.payload?.chatId !== chatId) return { state: "unknown" };
  return outcomeOf(row);
}

/** How long a returning customer is told about an order that ended while nobody watched. */
const RETURN_WINDOW_HOURS = 24;
export type LatestBuildRequest = BuildRequestOutcome & {
  /** The client's order id: follow and stop the order with it. Only for an order still running or failed. */
  buildRequestId?: string;
  newSite?: boolean;
  /** The customer pressed Avbryt: no «Försök igen» for a stop they chose. */
  stopped?: boolean;
  message?: string;
};

/**
 * The newest order in this chat for this customer, from the last day: a
 * customer who closed the tab comes back to a build that is still running,
 * done, or failed. Older orders are no news. Read-only.
 */
export async function readLatestBuildRequest(userId: string, projectId: string, chatId: string): Promise<LatestBuildRequest | { state: "none" }> {
  const { db } = await import("@/lib/db/client");
  const [row] = await db.select({ payload: promptHandoffs.payload, prompt: promptHandoffs.prompt,
    outlived: receiptOutlivedItsBuild(), artifactSince: artifactSinceReceipt() })
    .from(promptHandoffs)
    .where(and(eq(promptHandoffs.source, SOURCE), eq(promptHandoffs.user_id, userId), eq(promptHandoffs.project_id, projectId),
      sql`${promptHandoffs.payload}->>'chatId' = ${chatId}`,
      sql`${col(promptHandoffs.created_at)} > now() - ${RETURN_WINDOW_HOURS} * interval '1 hour'`))
    .orderBy(desc(promptHandoffs.created_at)).limit(1);
  if (!row?.payload) return { state: "none" };
  const outcome = outcomeOf(row);
  if (outcome.state !== "pending" && outcome.state !== "failed") return outcome;
  const key = row.payload.requestKey;
  return { ...outcome,
    ...(typeof key === "string" && validBuildRequestId(key) && { buildRequestId: key }),
    ...(row.payload.newSite === true && { newSite: true }),
    ...(row.payload.stopRequested === true && { stopped: true }),
    ...(row.prompt && { message: row.prompt }) };
}

/** The running build's poll: has the customer pressed Avbryt? */
export async function readBuildStopRequested(order: BuildRequest): Promise<boolean> {
  const { db } = await import("@/lib/db/client");
  const [row] = await db.select({ payload: promptHandoffs.payload }).from(promptHandoffs).where(condition(order)).limit(1);
  return row?.payload?.stopRequested === true;
}

export type BuildStop = { id: string; stopped: boolean; locks: BuildRequestLock[]; outcome?: BuildRequestOutcome };

/**
 * Avbryt. Marks a running order so its build, on whichever instance, stops
 * and finishes the way a stopped build always did, and hands back the build's
 * lock tokens so they are released now instead of after cleanup. An order
 * the server has not admitted yet gets a tombstone under its id: the late
 * request then meets a conflict and builds nothing. Repeating it is harmless.
 */
export async function stopBuildRequest(userId: string, projectId: string, key: string, chatId: string | null): Promise<BuildStop | null> {
  if (!validBuildRequestId(key)) return null;
  const { db } = await import("@/lib/db/client");
  const order: BuildRequest = { id: receiptId(userId, projectId, key), userId, projectId, digest: "" };
  const flag = () => db.update(promptHandoffs)
    .set({ payload: sql`${promptHandoffs.payload} || '{"stopRequested": true}'::jsonb` })
    .where(and(condition(order),
      sql`${promptHandoffs.payload}->>'pending' = 'true'`,
      sql`coalesce(${promptHandoffs.payload}->>'settled', '') <> 'true'`,
      sql`coalesce(${promptHandoffs.payload}->>'failed', '') <> 'true'`))
    .returning({ payload: promptHandoffs.payload });
  let [row] = await flag();
  if (!row) {
    const tombstone = await db.insert(promptHandoffs).values({ id: order.id, prompt: "", source: SOURCE,
      user_id: userId, project_id: projectId,
      payload: { digest: "stopped", pending: false, failed: true, stopRequested: true, ...(chatId && { chatId }) },
    }).onConflictDoNothing({ target: promptHandoffs.id }).returning({ id: promptHandoffs.id });
    if (tombstone.length) return { id: order.id, stopped: true, locks: [] };
    // Admitted in between: the receipt exists now and may still be running.
    [row] = await flag();
  }
  if (row) {
    const locks = [lockOf(row.payload?.chatLock), lockOf(row.payload?.userLock)].filter((lock): lock is BuildRequestLock => lock !== null);
    return { id: order.id, stopped: true, locks };
  }
  const [ended] = await db.select({ payload: promptHandoffs.payload, outlived: receiptOutlivedItsBuild(), artifactSince: artifactSinceReceipt() })
    .from(promptHandoffs).where(condition(order)).limit(1);
  return { id: order.id, stopped: false, locks: [], ...(ended?.payload && { outcome: outcomeOf(ended) }) };
}

/** Called after a persisted terminal result, independently of response delivery. */
export async function completeBuildRequest(order: BuildRequest | null, versionId?: string) {
  if (!order) return;
  const { db } = await import("@/lib/db/client");
  await db.update(promptHandoffs).set({ payload: sql`${promptHandoffs.payload} || ${JSON.stringify({ pending: false, ...(versionId && { versionId }) })}::jsonb` }).where(condition(order));
}

/** Execution stopped without necessarily confirming persistence (e.g. a lost DB acknowledgement). */
export async function settleBuildRequest(order: BuildRequest | null) {
  if (!order) return;
  const { db } = await import("@/lib/db/client");
  await db.update(promptHandoffs).set({ payload: sql`${promptHandoffs.payload} || '{"settled": true}'::jsonb` }).where(condition(order));
}

export async function replayBuildRequest(order: BuildRequest | null): Promise<Response | null> {
  if (!order) return null;
  const { db } = await import("@/lib/db/client");
  const [row] = await db.select({ payload: promptHandoffs.payload, outlived: receiptOutlivedItsBuild(), artifactSince: artifactSinceReceipt() })
    .from(promptHandoffs).where(condition(order)).limit(1);
  if (!row) return null;
  if (row.payload?.digest !== order.digest) return Response.json({ error: "build_request_conflict" }, { status: 409 });
  // Replaying a receipt whose build can no longer be running would trap the
  // order forever. Let admission continue; acceptBuildRequest re-arms it. A
  // dead receipt whose chat got a version or a charge since is replayed like
  // any ended order: the client reads it as unknown and builds nothing.
  if (isAbandonedReceipt(row)) return null;
  if (row.payload?.failed === true) return Response.json({ reason: "build_request_failed", message: "Det tidigare byggförsöket avslutades utan en ny artefakt. Skicka beställningen på nytt för ett nytt försök." }, { status: 409 });
  const chatId = row.payload?.chatId;
  if (typeof chatId === "string") {
    // A project move/deletion must not turn an old receipt into chat access.
    const [chat] = await db.select({ id: engineChats.id }).from(engineChats)
      .where(and(eq(engineChats.id, chatId), eq(engineChats.projectId, order.projectId))).limit(1);
    if (chat) return Response.json({ id: chat.id, reusedBuildRequest: true });
  }
  return Response.json({ reason: "build_request_accepted", message: "Beställningen är mottagen. Återanslut om en stund; inget nytt bygge startades." }, { status: 409 });
}

/** INSERT's primary key is the cross-process arbiter; Redis leases are not the receipt. */
export async function acceptBuildRequest(order: BuildRequest | null, chatId?: string, admission: BuildRequestAdmission = {}): Promise<Response | null> {
  if (!order) return null;
  const { db } = await import("@/lib/db/client");
  const userLock = lockField(admission.userLock);
  const chatLock = lockField(admission.chatLock);
  const { preparation } = admission;
  // The same payload is the first INSERT and the re-arm below, so a restarted receipt keeps its confirmation.
  const payload = { digest: order.digest, pending: true, ...(chatId && { chatId }),
    ...(order.key && { requestKey: order.key }), ...(userLock && { userLock }), ...(chatLock && { chatLock }),
    ...(admission.newSite && { newSite: true }),
    ...(preparation && { preparation: { id: preparation.id, revision: preparation.revision, digest: preparation.digest } }) };
  const inserted = await db.insert(promptHandoffs).values({ id: order.id, prompt: admission.message ?? "", source: SOURCE,
    user_id: order.userId, project_id: order.projectId, payload,
  }).onConflictDoNothing({ target: promptHandoffs.id }).returning({ id: promptHandoffs.id });
  if (inserted.length) return null;
  // The same order whose receipt outlived any possible build, and whose chat
  // got no version or charge since: start it anew under the same id. The
  // conditional UPDATE is the arbiter, so of two simultaneous retries one
  // re-arms and the other follows the live receipt.
  const rearmed = await db.update(promptHandoffs).set({ payload, ...(admission.message && { prompt: admission.message }), created_at: sql`now()` })
    .where(and(condition(order), receiptOutlivedItsBuild(), sql`not ${artifactSinceReceipt()}`,
      sql`${promptHandoffs.payload}->>'digest' = ${order.digest}`,
      sql`${promptHandoffs.payload}->>'pending' = 'true'`,
      sql`coalesce(${promptHandoffs.payload}->>'settled', '') <> 'true'`,
      sql`coalesce(${promptHandoffs.payload}->>'failed', '') <> 'true'`))
    .returning({ id: promptHandoffs.id });
  if (rearmed.length) return null;
  return await replayBuildRequest(order) ?? Response.json({ error: "build_request_unavailable" }, { status: 409 });
}

/** A new site's chat (and its lock, for Avbryt) exists only after admission. */
export async function bindBuildRequestChat(order: BuildRequest | null, chatId: string, chatLock?: BuildRequestLock | null) {
  if (!order) return;
  const { db } = await import("@/lib/db/client");
  const lock = lockField(chatLock);
  const updated = await db.update(promptHandoffs).set({ payload: sql`${promptHandoffs.payload} || ${JSON.stringify({ chatId, ...(lock && { chatLock: lock }) })}::jsonb` })
    .where(condition(order)).returning({ id: promptHandoffs.id });
  if (updated.length !== 1) throw new Error("Build request could not be bound to chat");
}

/** Only call before generation starts, or after the engine confirms no artefact was persisted. */
export async function failBuildRequest(order: BuildRequest | null) {
  if (!order) return;
  const { db } = await import("@/lib/db/client");
  await db.update(promptHandoffs).set({ payload: sql`${promptHandoffs.payload} || '{"failed": true}'::jsonb` }).where(condition(order));
}
