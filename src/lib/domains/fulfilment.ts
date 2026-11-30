import Stripe from "stripe";
import { SECRETS } from "@/lib/config";
import { decryptValue, isEncrypted } from "@/lib/crypto/env-var-cipher";
import { resolvePricingSettings } from "@/lib/db/services/pricing-settings";
import {
  claimDomainOrderForRegistration,
  markDomainOrderRefunded,
  markDomainOrderRegistered,
  markDomainOrderRegistrationFailed,
  saveRegistrarReference,
  type DomainOrder,
} from "@/lib/db/services/domain-orders";
import { LoopiaOrderRejected, observeLoopiaOrder } from "@/lib/loopia/loopia-client";
import { providersForTld, tldOf } from "./registrar";
import { registrantSchema } from "./registrant";

export type FulfilmentOutcome =
  | { status: "registered" | "registering" | "already_handled" | "needs_manual_handling" }
  | { status: "refunded" | "refund_pending"; reason: string };

export async function refundDomainOrder(
  order: Pick<DomainOrder, "id" | "stripe_payment_intent"> &
    Partial<Pick<DomainOrder, "stripe_refund_id">>,
  reason: string,
): Promise<boolean> {
  const key = SECRETS.stripeSecretKey;
  const intent = order.stripe_payment_intent;
  if (key && intent) {
    try {
      const stripe = new Stripe(key);
      const refund = order.stripe_refund_id
        ? await stripe.refunds.retrieve(order.stripe_refund_id)
        : await stripe.refunds.create(
            { payment_intent: intent, reason: "requested_by_customer" },
            { idempotencyKey: "domain-refund:" + intent },
          );
      if (refund.status === "succeeded") {
        await markDomainOrderRefunded(order.id, refund.id, reason);
        return true;
      }
      const state =
        refund.status === "canceled" || refund.status === "failed"
          ? "refund_review: "
          : "refund_pending: ";
      await markDomainOrderRegistrationFailed(order.id, state + reason, refund.id, intent);
      return false;
    } catch {
      // The payment intent and stable Stripe key identify the same refund on retry.
    }
  }
  await markDomainOrderRegistrationFailed(
    order.id,
    "refund_pending: " + reason,
    undefined,
    intent ?? undefined,
  );
  return false;
}

async function compensate(order: DomainOrder, reason: string): Promise<FulfilmentOutcome> {
  // Persist the decision before contacting Stripe. A lost refund response cannot
  // bring an order back into the registration path.
  await markDomainOrderRegistrationFailed(order.id, "refund_pending: " + reason);
  const refunded = await refundDomainOrder(order, reason);
  return { status: refunded ? "refunded" : "refund_pending", reason };
}

/** Poll an already submitted order. Registration is never resubmitted on a timeout. */
export async function reconcileRegistration(order: DomainOrder): Promise<FulfilmentOutcome> {
  if (order.failure_reason?.startsWith("refund_pending:")) {
    return compensate(order, order.failure_reason.slice("refund_pending:".length).trim());
  }
  if (order.registrar !== "loopia" || !order.order_id) return { status: "needs_manual_handling" };
  const observation = await observeLoopiaOrder(order.order_id, order.domain);
  if (observation.status === "deleted") return compensate(order, "registrar_deleted_order");
  if (observation.status !== "registered") return { status: "registering" };
  await markDomainOrderRegistered(order.id, order.order_id, observation.customer);
  return { status: "registered" };
}

async function prepareRegistration(order: DomainOrder) {
  const provider = providersForTld(tldOf(order.domain)).find(
    (p) => p.id === order.registrar && p.canRegister(),
  );
  if (!provider?.register || provider.id !== "loopia")
    return { reason: "registrar_unavailable" } as const;
  if (
    !order.terms_accepted_at ||
    !order.registrant_encrypted ||
    !isEncrypted(order.registrant_encrypted)
  ) {
    return { reason: "missing_holder" } as const;
  }
  let holder;
  try {
    holder = registrantSchema.parse(JSON.parse(decryptValue(order.registrant_encrypted)));
  } catch {
    return { reason: "holder_unreadable_before_registration" } as const;
  }
  const pricing = (await resolvePricingSettings()).domain;
  const fresh = await provider.getQuote(order.domain, pricing);
  if (
    !fresh.quote.binding ||
    fresh.quote.registrarPrice?.currency !== "SEK" ||
    fresh.quote.periodYears !== 1
  ) {
    return { reason: "no_binding_quote_at_fulfilment" } as const;
  }
  if (fresh.available !== true) {
    return {
      reason:
        fresh.available === false
          ? "domain_taken_before_fulfilment"
          : "unknown_availability_at_fulfilment",
    } as const;
  }
  if (
    !order.price_ore ||
    !order.wholesale_ore ||
    Math.round(fresh.quote.registrarPrice.amount * 100) > order.price_ore
  ) {
    return { reason: "wholesale_price_exceeded_charge" } as const;
  }
  if (
    order.renewal_price_ore == null ||
    fresh.quote.renewalSek == null ||
    Math.round(fresh.quote.renewalSek * 100) > order.renewal_price_ore
  )
    return { reason: "renewal_price_changed" } as const;
  return { submit: () => provider.register!(order.domain, fresh.quote, pricing, holder) };
}

export async function fulfilDomainOrder(order: DomainOrder): Promise<FulfilmentOutcome> {
  // Prepare while still paid. Concurrent workers may read prices, but only
  // the winner of the conditional update can dispatch a purchase or refund.
  const prepared = await prepareRegistration(order);
  const reason = prepared.reason;
  if (
    !(await claimDomainOrderForRegistration(
      order.id,
      reason ? "refund_pending: " + reason : "dispatch_started",
    ))
  ) {
    return { status: "already_handled" };
  }
  if (reason) return compensate(order, reason);
  try {
    const { registrarOrderId } = await prepared.submit!();
    if (!registrarOrderId) return { status: "needs_manual_handling" };
    await saveRegistrarReference(order.id, registrarOrderId);
    return { status: "registering" };
  } catch (err) {
    if (err instanceof LoopiaOrderRejected) return compensate(order, "registrar_rejected");
    // Loopia has no client idempotency key. Keep the name reserved and the
    // payment intact until the reseller can match an interrupted dispatch.
    console.error("[domains] Unconfirmed registrar dispatch", order.id);
    return { status: "needs_manual_handling" };
  }
}
