import Stripe from "stripe";
import { SECRETS } from "@/lib/config";
import { markDomainOrderExpired, markDomainOrderPaid, type DomainOrder } from "@/lib/db/services/domain-orders";

export function domainPaymentMatches(order: DomainOrder, session: Stripe.Checkout.Session): boolean {
  return Boolean(session.amount_total && session.amount_total === order.price_ore &&
    session.currency === order.currency?.toLowerCase() && session.metadata?.userId === order.user_id &&
    session.metadata?.domain === order.domain);
}

/** An elapsed local deadline schedules a read of the Checkout that was actually issued. */
export async function reconcileDomainCheckout(order: DomainOrder): Promise<void> {
  if (!order.stripe_session_id) return;
  if (!SECRETS.stripeSecretKey) throw new Error("Stripe unavailable for domain checkout reconciliation");
  const session = await new Stripe(SECRETS.stripeSecretKey).checkout.sessions.retrieve(order.stripe_session_id);
  if (session.id !== order.stripe_session_id || !session.livemode || session.mode !== "payment" ||
      session.metadata?.kind !== "domain_purchase" || session.metadata.domainOrderId !== order.id ||
      !domainPaymentMatches(order, session)) throw new Error("Domain checkout did not match its order");
  if (session.status === "expired" && session.payment_status === "unpaid") {
    await markDomainOrderExpired(order.id, session.id);
  } else if (session.status === "complete" && session.payment_status === "paid" && typeof session.payment_intent === "string") {
    // The paid/refund transitions schedule their own work and also accept a
    // concurrent signed webhook. No registrar call is made by this reader.
    await markDomainOrderPaid(order.id, session.id, session.payment_intent);
  }
}
