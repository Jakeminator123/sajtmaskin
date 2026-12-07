/**
 * The Stripe Checkout behind an unpaid domain order.
 *
 * Only Stripe's answer decides what an unpaid order may do next. A return URL
 * with `canceled` proves nothing: the customer can still have the payment page
 * open in another tab. So the purchase route reads the session before handing
 * the same page back, and asks Stripe to close it (and confirm that it closed
 * unpaid) before a new order may replace the old one.
 */

import type Stripe from "stripe";
import type { DomainOrder } from "@/lib/db/services/domain-orders";
import { domainPaymentMatches } from "./checkout-state";

type CheckoutSessions = Pick<Stripe.Checkout.SessionsResource, "retrieve" | "expire">;

/**
 * Stripe limits for the purchase route. Its longest path makes four Stripe
 * calls in a row (read, close, read again, create), and all of them have to
 * finish inside the route's `maxDuration` so the route can still answer and
 * clean up. Each call therefore gets a hard deadline and no retries:
 * stripe-node defaults to 80 s and two retries, and between retries it waits
 * as long as `Retry-After` says, up to 60 s.
 */
export const PURCHASE_STRIPE_TIMEOUT_MS = 4_000;
export const PURCHASE_STRIPE_MAX_CALLS = 4;
export const PURCHASE_STRIPE_CONFIG = { timeout: PURCHASE_STRIPE_TIMEOUT_MS, maxNetworkRetries: 0 };

export type DomainCheckoutState =
  /** Still payable. `url` is the same payment page the customer left. */
  | { state: "open"; url: string }
  /** Stripe confirms it closed unpaid; it can never be paid. */
  | { state: "closed" }
  /** Stripe confirms the payment. The webhook settles the order. */
  | { state: "paid" }
  /** Completed but not yet paid: neither reuse nor replace it. */
  | { state: "processing" }
  /** Stripe could not be reached or answered for a different order. */
  | { state: "unavailable" };

function belongsToOrder(order: DomainOrder, session: Stripe.Checkout.Session): boolean {
  return session.id === order.stripe_session_id && session.mode === "payment" &&
    session.metadata?.kind === "domain_purchase" && session.metadata.domainOrderId === order.id &&
    domainPaymentMatches(order, session);
}

function classify(session: Stripe.Checkout.Session): DomainCheckoutState {
  if (session.status === "open" && session.payment_status === "unpaid" && session.url) {
    return { state: "open", url: session.url };
  }
  if (session.status === "expired" && session.payment_status === "unpaid") return { state: "closed" };
  if (session.status === "complete" && session.payment_status === "paid") return { state: "paid" };
  if (session.status === "complete") return { state: "processing" };
  return { state: "unavailable" };
}

export async function readDomainCheckout(
  sessions: CheckoutSessions,
  order: DomainOrder,
): Promise<DomainCheckoutState> {
  if (!order.stripe_session_id) return { state: "unavailable" };
  let session: Stripe.Checkout.Session;
  try {
    session = await sessions.retrieve(order.stripe_session_id);
  } catch {
    console.error("[domains/open-checkout] Could not read Checkout for order", order.id);
    return { state: "unavailable" };
  }
  if (!belongsToOrder(order, session)) {
    console.error("[domains/open-checkout] Checkout did not match order", order.id);
    return { state: "unavailable" };
  }
  return classify(session);
}

/**
 * Ask Stripe to close the order's Checkout. Returns `closed` only when Stripe
 * itself says the session is expired and unpaid. A refused expire is not
 * trusted either way: the session may have been paid a moment earlier, so
 * Stripe's current state is read again and decides.
 */
export async function closeDomainCheckout(
  sessions: CheckoutSessions,
  order: DomainOrder,
): Promise<DomainCheckoutState> {
  if (!order.stripe_session_id) return { state: "unavailable" };
  try {
    const session = await sessions.expire(order.stripe_session_id);
    if (belongsToOrder(order, session) && classify(session).state === "closed") return { state: "closed" };
  } catch {
    // Already closed, already paid or Stripe unreachable: the read below decides.
  }
  const current = await readDomainCheckout(sessions, order);
  return current.state === "open" ? { state: "unavailable" } : current;
}
