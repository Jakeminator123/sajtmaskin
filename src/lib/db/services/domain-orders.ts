/**
 * Domain order ledger — the state machine behind "cannot be bought or charged
 * twice".
 *
 * Every transition here is a CONDITIONAL update that names the state it
 * expects to move out of, and the caller acts on the affected row count. That
 * is what makes the flow safe under redelivered webhooks and concurrent
 * serverless invocations: the second caller updates zero rows and knows it
 * lost, instead of both proceeding on a value they each read a moment earlier.
 *
 * The same shape as `acquireVersionLease` and `consumeF3ContinuationMarker`
 * elsewhere in the repo — deliberately, because inventing a third idempotency
 * idiom for the path that spends money would be the worst place to do it.
 */

import { and, eq, inArray, gt, isNull, isNotNull, lt, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db/client";
import { appProjects, domainOrders } from "@/lib/db/schema";
import {
  LIVE_DOMAIN_ORDER_STATUSES,
  type DomainOrderStatus as DomainOrderStatusType,
} from "@/lib/domains/order-status";
import { assertDbConfigured } from "./shared";
import { hasPostgresErrorCode } from "../postgres-errors";

export type DomainOrder = typeof domainOrders.$inferSelect;

/** An unpaid order stops holding the name after this long. */
export const PENDING_ORDER_TTL_MS = 45 * 60 * 1000;

/** Thrown when the live-domain unique index rejects a second order. */
export class DomainAlreadyOrderedError extends Error {
  readonly code = "DOMAIN_ALREADY_ORDERED" as const;
  constructor(domain: string) {
    super(`A live order already exists for ${domain}`);
    this.name = "DomainAlreadyOrderedError";
  }
}

function isUniqueViolation(error: unknown): boolean {
  return hasPostgresErrorCode(error, "23505");
}

/**
 * Release an unissued reservation, or a legacy order without holder details.
 * An issued pilot Checkout keeps its name and encrypted holder until Stripe
 * confirms its outcome (webhook or scheduled reconciliation).
 */
export async function releaseExpiredPendingOrders(domain?: string): Promise<number> {
  assertDbConfigured();
  const conditions = [
    eq(domainOrders.status, "pending_payment"),
    lt(domainOrders.expires_at, new Date()),
    or(isNull(domainOrders.stripe_session_id), isNull(domainOrders.registrant_encrypted)),
  ];
  if (domain) {
    conditions.push(sql`lower(${domainOrders.domain}) = ${domain.toLowerCase()}`);
  }
  const result = await db
    .update(domainOrders)
    .set({ status: "expired", registrant_encrypted: null, reconcile_after: null, updated_at: new Date(), failure_reason: "checkout_expired" })
    .where(and(...conditions));
  return result.rowCount ?? 0;
}

export interface CreatePendingDomainOrderInput {
  userId: string;
  chatId: string | null;
  projectId: string;
  vercelProjectId: string | null;
  domain: string;
  registrar: string;
  /** Customer-facing amount in öre — exactly what Stripe will charge. */
  priceOre: number;
  /** Registrar wholesale in öre at quote time. */
  wholesaleOre: number | null;
  currency: string;
  holder?: { encrypted: string; renewalOre: number };
}

/**
 * Reserve the name and open an unpaid order.
 *
 * The reservation IS the insert: the partial unique index is what rejects a
 * concurrent second buyer, so there is no read-then-write window to lose.
 */
export async function createPendingDomainOrder(
  input: CreatePendingDomainOrderInput,
): Promise<DomainOrder> {
  assertDbConfigured();
  await releaseExpiredPendingOrders(input.domain);
  try {
    const rows = await db.insert(domainOrders).values(pendingOrderValues(input)).returning();
    return rows[0];
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainAlreadyOrderedError(input.domain);
    throw error;
  }
}

function pendingOrderValues(input: CreatePendingDomainOrderInput) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PENDING_ORDER_TTL_MS);
  return {
    id: nanoid(),
    user_id: input.userId,
    chat_id: input.chatId,
    project_id: input.projectId,
    vercel_project_id: input.vercelProjectId,
    domain: input.domain.toLowerCase(),
    registrar: input.registrar,
    status: "pending_payment",
    price_ore: input.priceOre,
    wholesale_ore: input.wholesaleOre,
    currency: input.currency,
    registrant_encrypted: input.holder?.encrypted,
    terms_accepted_at: input.holder ? now : null,
    renewal_price_ore: input.holder?.renewalOre,
    expires_at: expiresAt,
    reconcile_after: input.holder ? expiresAt : null,
    created_at: now,
    updated_at: now,
  };
}

/**
 * The order that holds a name, read only for the customer who placed it.
 *
 * The `user_id` predicate is the whole point: when the name is held by
 * someone else this returns nothing, so the purchase route cannot leak
 * another customer's session, holder or order id.
 */
export async function getLiveDomainOrderForUser(
  domain: string,
  userId: string,
): Promise<DomainOrder | null> {
  assertDbConfigured();
  const rows = await db
    .select()
    .from(domainOrders)
    .where(and(
      sql`lower(${domainOrders.domain}) = ${domain.toLowerCase()}`,
      inArray(domainOrders.status, [...LIVE_DOMAIN_ORDER_STATUSES]),
      eq(domainOrders.user_id, userId),
    ))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Replace a customer's unpaid order with a new one, after Stripe has
 * confirmed that the old Checkout is closed and unpaid. Call it only then:
 * this function does not ask Stripe.
 *
 * One transaction: the old row leaves the live-domain index and the new row
 * enters it, so the transaction itself leaves no gap. A concurrent replacement
 * waits on the old row's lock, matches nothing once this one commits, and then
 * loses at the unique index, so only one new order (and one new Checkout) can
 * come out of it. The name can still be free for a moment before the
 * transaction: closing the session makes Stripe send
 * `checkout.session.expired`, and if the webhook gets there first it releases
 * the old row. The update then matches nothing and the insert decides; if
 * someone else took the name in that moment, this caller gets
 * DomainAlreadyOrderedError. A rollback leaves the old row as it was.
 */
export async function replaceClosedPendingDomainOrder(
  previous: { orderId: string; userId: string; sessionId: string },
  input: CreatePendingDomainOrderInput,
): Promise<DomainOrder> {
  assertDbConfigured();
  try {
    return await db.transaction(async (tx) => {
      await tx.update(domainOrders)
        .set({ status: "canceled", registrant_encrypted: null, reconcile_after: null,
          failure_reason: "checkout_replaced", updated_at: new Date() })
        .where(and(eq(domainOrders.id, previous.orderId), eq(domainOrders.user_id, previous.userId),
          eq(domainOrders.status, "pending_payment"), eq(domainOrders.stripe_session_id, previous.sessionId)));
      const rows = await tx.insert(domainOrders).values(pendingOrderValues(input)).returning();
      return rows[0];
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainAlreadyOrderedError(input.domain);
    throw error;
  }
}

/**
 * Release an order whose payment page could not be created in the request
 * that reserved it. One conditional statement: only the caller's order, only
 * while it is unpaid and has no session. A request that did attach a session
 * therefore never loses its order, and since the route hands out a payment URL
 * only after the attach, a released order has no payment address in anyone's
 * hands. Like a replaced order it loses its holder, so a payment Stripe still
 * reports for it can only be refunded, never registered.
 */
export async function releaseUnissuedDomainOrder(orderId: string, userId: string): Promise<boolean> {
  assertDbConfigured();
  const result = await db.update(domainOrders)
    .set({ status: "canceled", registrant_encrypted: null, reconcile_after: null,
      failure_reason: "checkout_failed", updated_at: new Date() })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.user_id, userId),
      eq(domainOrders.status, "pending_payment"), isNull(domainOrders.stripe_session_id)));
  return result.rowCount === 1;
}

export async function attachStripeSession(
  orderId: string,
  sessionId: string,
): Promise<void> {
  assertDbConfigured();
  const result = await db.update(domainOrders)
    .set({ stripe_session_id: sessionId, updated_at: new Date() })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "pending_payment"),
      gt(domainOrders.expires_at, new Date()),
      or(isNull(domainOrders.stripe_session_id), eq(domainOrders.stripe_session_id, sessionId))));
  if (result.rowCount !== 1) throw new Error("Checkout reservation is no longer available");
}

export async function getDomainOrderById(
  orderId: string,
  userId?: string,
): Promise<DomainOrder | null> {
  assertDbConfigured();
  const conditions = [eq(domainOrders.id, orderId)];
  // Tenant scoping is the caller's only protection here: order ids are
  // guessable enough that an unscoped read would be a cross-tenant leak.
  if (userId) conditions.push(eq(domainOrders.user_id, userId));
  const rows = await db
    .select()
    .from(domainOrders)
    .where(and(...conditions))
    .limit(1);
  return rows[0] ?? null;
}

/** Outcome of trying to move an order to `paid`. */
export type MarkPaidResult =
  | { outcome: "paid"; order: DomainOrder }
  /**
   * Already `paid` or further along — a redelivered webhook.
   *
   * The row travels with the outcome because "already paid" is NOT the same as
   * "already delivered": an invocation that died between the paid-marking and
   * fulfilment leaves the order sitting at `paid` with nothing registered. The
   * caller needs the status to tell a genuine duplicate from an interrupted
   * one.
   */
  | { outcome: "already_handled"; order: DomainOrder }
  /** No such order. */
  | { outcome: "not_found" }
  | { outcome: "other_session" }
  /**
   * The order had lapsed AND another live order now holds the name, so the
   * database refused to revive it. The payment must be refunded.
   */
  | { outcome: "domain_taken" };

/**
 * Move an order to `paid`, keyed by ORDER ID rather than session id.
 *
 * Keying on the order id (carried in Stripe metadata) removes a hole: the
 * session id is written to the row after the Checkout session is created, so a
 * failure in that window would leave a payable session no lookup could match.
 * The session id is written here instead, as part of the same statement that
 * accepts the payment.
 *
 * A lapsed order is revived rather than abandoned. `expired`/`canceled` mean
 * "we stopped waiting", not "the customer did not pay" — and a late
 * `checkout.session.completed` says they did. Whether reviving is allowed is
 * decided by the database: moving back into a live status re-enters the
 * partial unique index, so if another customer legitimately took the name in
 * the meantime the UPDATE fails and we refund instead of selling it twice.
 */
export async function markDomainOrderPaid(
  orderId: string,
  sessionId: string,
  paymentIntentId: string | null,
): Promise<MarkPaidResult> {
  assertDbConfigured();
  const revivable: DomainOrderStatusType[] = ["pending_payment", "expired", "canceled"];
  try {
    const rows = await db
      .update(domainOrders)
      .set({
        status: "paid",
        reconcile_after: new Date(Date.now() + 120_000),
        stripe_session_id: sessionId,
        stripe_payment_intent: paymentIntentId,
        paid_at: new Date(),
        updated_at: new Date(),
        failure_reason: null,
      })
      .where(and(eq(domainOrders.id, orderId), inArray(domainOrders.status, revivable),
        or(isNull(domainOrders.stripe_session_id), eq(domainOrders.stripe_session_id, sessionId))))
      .returning();
    if (rows[0]) return { outcome: "paid", order: rows[0] };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // A concurrent revival may win after the unique conflict. Only the worker
    // that durably claims the refund may ask Stripe to return the money.
    const claim = await db.update(domainOrders).set({
      status: "registration_failed", failure_reason: "refund_pending: domain_taken_before_late_payment",
      stripe_session_id: sessionId, stripe_payment_intent: paymentIntentId, paid_at: new Date(),
      registrant_encrypted: null, reconcile_after: new Date(), updated_at: new Date(),
    }).where(and(eq(domainOrders.id, orderId), inArray(domainOrders.status, ["expired", "canceled"]),
      or(isNull(domainOrders.stripe_session_id), eq(domainOrders.stripe_session_id, sessionId))));
    if (claim.rowCount === 1) return { outcome: "domain_taken" };
  }
  const existing = await getDomainOrderById(orderId);
  if (existing?.stripe_session_id && existing.stripe_session_id !== sessionId) return { outcome: "other_session" };
  if (existing?.stripe_payment_intent && existing.stripe_payment_intent !== paymentIntentId) return { outcome: "other_session" };
  return existing ? { outcome: "already_handled", order: existing } : { outcome: "not_found" };
}

/**
 * `paid` → `registering`. The lease that guarantees exactly one registrar call.
 *
 * Returns `false` for every loser, including a retry of the same delivery, so
 * the expensive irreversible step runs once even if the webhook arrives twice
 * on two instances at the same moment.
 */
export async function claimDomainOrderForRegistration(orderId: string, failureReason = "dispatch_started"): Promise<boolean> {
  assertDbConfigured();
  const result = await db
    .update(domainOrders)
    .set({ status: "registering", failure_reason: failureReason, updated_at: new Date(), reconcile_after: new Date(Date.now() + 120_000) })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "paid")));
  return (result.rowCount ?? 0) > 0;
}

/** An accepted order stays reserved while the registry processes it. */
export async function saveRegistrarReference(orderId: string, reference: string): Promise<void> {
  const result = await db.update(domainOrders).set({
    order_id: reference, registrant_encrypted: null, failure_reason: null, reconcile_after: new Date(),
  }).where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "registering"), isNull(domainOrders.order_id)));
  if (result.rowCount !== 1) throw new Error("Registrar reference could not be saved");
}

/** An interrupted, non-idempotent dispatch needs the reseller to recover its reference. */
export async function flagUnconfirmedDomainDispatch(orderId: string) {
  await db.update(domainOrders).set({ failure_reason: "awaiting_registrar_review", reconcile_after: null, registrant_encrypted: null })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "registering"),
      eq(domainOrders.failure_reason, "dispatch_started"), isNull(domainOrders.order_id)));
}

/** Claim due work for a bounded interval; an interrupted worker becomes eligible again. */
export async function claimDueDomainOrders(limit: number): Promise<DomainOrder[]> {
  const now = new Date();
  const due = await db.select({ id: domainOrders.id }).from(domainOrders)
    .where(lt(domainOrders.reconcile_after, now)).orderBy(domainOrders.reconcile_after).limit(limit);
  if (!due.length) return [];
  return db.update(domainOrders).set({ reconcile_after: new Date(now.getTime() + 180_000) })
    .where(and(inArray(domainOrders.id, due.map((row) => row.id)), lt(domainOrders.reconcile_after, now))).returning();
}

export async function getDomainOrderSummary(userId: string, chatId: string, domain: string) {
  const [order] = await db.select({ status: domainOrders.status, linked: domainOrders.domain_added_to_project })
    .from(domainOrders).where(and(eq(domainOrders.user_id, userId), eq(domainOrders.chat_id, chatId), eq(domainOrders.domain, domain)))
    .orderBy(sql`created_at DESC`).limit(1);
  return order ?? null;
}

/**
 * The account page's view of one customer's domains. Tenant scoping is the
 * `user_id` predicate, and the projection leaves out holder details, payment
 * ids and registrar references: the account page has no use for them. The
 * owner-scoped project join gives the project's current domain, which says
 * whether the domain is still connected after a disconnect.
 */
export async function listDomainOrdersForUser(userId: string, limit = 20) {
  assertDbConfigured();
  return db
    .select({
      id: domainOrders.id,
      domain: domainOrders.domain,
      status: domainOrders.status,
      project_id: domainOrders.project_id,
      price_ore: domainOrders.price_ore,
      renewal_price_ore: domainOrders.renewal_price_ore,
      domain_added_to_project: domainOrders.domain_added_to_project,
      registered_at: domainOrders.registered_at,
      failure_reason: domainOrders.failure_reason,
      created_at: domainOrders.created_at,
      project_custom_domain: appProjects.custom_domain,
      project_custom_domain_verified_at: appProjects.custom_domain_verified_at,
    })
    .from(domainOrders)
    .leftJoin(appProjects, and(eq(appProjects.id, domainOrders.project_id), eq(appProjects.user_id, userId)))
    .where(
      and(
        eq(domainOrders.user_id, userId),
        inArray(domainOrders.status, ["paid", "registering", "registered", "registration_failed", "refunded"]),
      ),
    )
    .orderBy(sql`${domainOrders.created_at} DESC`)
    .limit(limit);
}

export type DomainOrderListRow = Awaited<ReturnType<typeof listDomainOrdersForUser>>[number];

export async function getRegisteredLoopiaOrder(userId: string, projectId: string, domain: string) {
  const [row] = await db.select({ customer: domainOrders.loopia_customer_number }).from(domainOrders)
    .where(and(eq(domainOrders.user_id, userId), eq(domainOrders.project_id, projectId),
      eq(domainOrders.domain, domain), eq(domainOrders.registrar, "loopia"), eq(domainOrders.status, "registered")))
    .limit(1);
  return row?.customer ?? null;
}

export async function markDomainOrderRegistered(
  orderId: string,
  registrarOrderId: string | null,
  customerNumber?: string,
): Promise<void> {
  assertDbConfigured();
  await db
    .update(domainOrders)
    .set({
      status: "registered",
      registrant_encrypted: null,
      loopia_customer_number: customerNumber,
      reconcile_after: customerNumber ? new Date() : null,
      order_id: registrarOrderId,
      registered_at: new Date(),
      updated_at: new Date(),
      failure_reason: null,
    })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "registering")));
}

export async function markDomainOrderRegistrationFailed(
  orderId: string,
  reason: string,
  refundId?: string,
  paymentIntent?: string,
): Promise<void> {
  assertDbConfigured();
  await db
    .update(domainOrders)
    .set({
      status: "registration_failed",
      stripe_refund_id: refundId,
      stripe_payment_intent: paymentIntent,
      registrant_encrypted: null,
      reconcile_after: reason.startsWith("refund_pending:") ? new Date(Date.now() + 120_000) : null,
      failure_reason: reason.slice(0, 500),
      updated_at: new Date(),
    })
    .where(and(eq(domainOrders.id, orderId), inArray(domainOrders.status, ["registering", "registration_failed", "expired", "canceled"])));
}

export async function markDomainOrderRefunded(
  orderId: string,
  refundId: string | null,
  reason: string,
): Promise<void> {
  assertDbConfigured();
  await db
    .update(domainOrders)
    .set({
      status: "refunded",
      registrant_encrypted: null,
      reconcile_after: null,
      stripe_refund_id: refundId,
      refunded_at: new Date(),
      failure_reason: reason.slice(0, 500),
      updated_at: new Date(),
    })
    .where(and(eq(domainOrders.id, orderId), inArray(domainOrders.status, ["registering", "registration_failed", "expired", "canceled"])));
}

/** Stripe told us the checkout window closed unpaid — release the name. */
export async function markDomainOrderExpired(orderId: string, sessionId: string): Promise<void> {
  assertDbConfigured();
  await db
    .update(domainOrders)
    .set({ status: "expired", registrant_encrypted: null, reconcile_after: null, failure_reason: "checkout_expired", updated_at: new Date() })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "pending_payment"),
      or(isNull(domainOrders.stripe_session_id), eq(domainOrders.stripe_session_id, sessionId))));
}

/** Atomically reserve the empty project address once. A later unlink or a different candidate wins. */
export async function claimPurchasedDomainConnection(order: DomainOrder): Promise<boolean> {
  const userId = order.user_id;
  if (!userId) return false;
  return db.transaction(async (tx) => {
    const [current] = await tx.select({ started: domainOrders.connection_started_at }).from(domainOrders)
      .where(and(eq(domainOrders.id, order.id), eq(domainOrders.status, "registered"),
        eq(domainOrders.user_id, userId), eq(domainOrders.domain_added_to_project, false), isNotNull(domainOrders.reconcile_after))).for("update");
    if (!current) return false;
    const owned = and(eq(appProjects.id, order.project_id), eq(appProjects.user_id, userId));
    if (current.started) {
      const [match] = await tx.select({ id: appProjects.id }).from(appProjects)
        .where(and(owned, eq(appProjects.custom_domain, order.domain)));
      return Boolean(match);
    }
    const [project] = await tx.update(appProjects).set({ custom_domain: order.domain })
      .where(and(owned, or(isNull(appProjects.custom_domain), eq(appProjects.custom_domain, order.domain))))
      .returning({ id: appProjects.id });
    if (!project) return false;
    await tx.update(domainOrders).set({ connection_started_at: new Date() }).where(eq(domainOrders.id, order.id));
    return true;
  });
}

export type DomainWriteScope = { projectId: string; userId: string; orderId?: string };

/** Cancel pending automatic connections before starting a user-requested Vercel unlink. */
export async function stopPurchasedDomainConnections(projectId: string, hosts: string[]): Promise<void> {
  assertDbConfigured();
  await db.update(domainOrders).set({ reconcile_after: null, updated_at: new Date() })
    .where(and(eq(domainOrders.project_id, projectId), inArray(domainOrders.domain, hosts),
      eq(domainOrders.registrar, "loopia"), eq(domainOrders.status, "registered"), isNotNull(domainOrders.reconcile_after)));
}

/** Serialize one bounded provider mutation with project unlink, transfer or address changes. */
export async function withSelectedDomainWrite<T>(
  scope: DomainWriteScope,
  domain: string,
  apply: () => Promise<T>,
): Promise<T> {
  assertDbConfigured();
  return db.transaction(async (tx) => {
    if (scope.orderId) {
      // The unlink update waits for this provider call, then fences all later calls.
      const [scheduled] = await tx.select({ id: domainOrders.id }).from(domainOrders)
        .where(and(eq(domainOrders.id, scope.orderId), eq(domainOrders.project_id, scope.projectId),
          eq(domainOrders.user_id, scope.userId), eq(domainOrders.domain, domain),
          eq(domainOrders.status, "registered"), isNotNull(domainOrders.reconcile_after))).for("update");
      if (!scheduled) throw new Error("Automatic domain connection is no longer scheduled");
    }
    const [project] = await tx.select({ id: appProjects.id }).from(appProjects)
      .where(and(eq(appProjects.id, scope.projectId), eq(appProjects.user_id, scope.userId),
        eq(appProjects.custom_domain, domain))).for("update");
    if (!project) throw new Error("Project domain is no longer selected");
    return apply();
  });
}

export async function deferDomainConnection(orderId: string, next: Date | null) {
  await db.update(domainOrders).set({ reconcile_after: next })
    .where(and(eq(domainOrders.id, orderId), eq(domainOrders.status, "registered"),
      eq(domainOrders.domain_added_to_project, false), isNotNull(domainOrders.reconcile_after)));
}

export async function setDomainAddedToProject(
  orderId: string,
  added: boolean,
): Promise<void> {
  assertDbConfigured();
  await db
    .update(domainOrders)
    .set({ domain_added_to_project: added, reconcile_after: added ? null : new Date(), updated_at: new Date() })
    .where(and(eq(domainOrders.id, orderId), added ? isNotNull(domainOrders.reconcile_after) : undefined));
}
