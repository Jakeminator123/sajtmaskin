/**
 * API Route: Stripe Webhook Handler
 * POST /api/stripe/webhook
 *
 * Handles payment confirmation from Stripe.
 * Adds diamonds to user account after successful payment.
 */

import { NextRequest, NextResponse } from "next/server";
import { createTransaction, getTransactionByStripeSession } from "@/lib/db/services/transactions";
import { getUserById } from "@/lib/db/services/users";
import { hasPostgresErrorCode } from "@/lib/db/postgres-errors";
import { SECRETS } from "@/lib/config";
import { domainPaymentMatches } from "@/lib/domains/checkout-state";
import { fulfilDomainOrder, refundDomainOrder, reconcileRegistration } from "@/lib/domains/fulfilment";
import { getDomainOrderById, markDomainOrderExpired, markDomainOrderPaid } from "@/lib/db/services/domain-orders";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import Stripe from "stripe";
import { verifyCreditCheckoutPayment } from "./credit-payment";

// Initialize Stripe
const stripe = SECRETS.stripeSecretKey ? new Stripe(SECRETS.stripeSecretKey) : null;

const webhookSecret = SECRETS.stripeWebhookSecret;
const MAX_STRIPE_WEBHOOK_BYTES = 1_048_576;

type CheckoutCompletedDispatch = "legacy_credits" | "domain_purchase" | "ignored_setup" | "blocked";

/**
 * Keep every new Checkout contract out of the two legacy payment mutation
 * lanes until that contract has its own durable consumer. In particular, an
 * empty or malformed `kind` is not the same thing as no `kind`: only the
 * historical producer's genuinely absent value may reach credits.
 */
function getCheckoutCompletedDispatch(session: Stripe.Checkout.Session): CheckoutCompletedDispatch {
  const metadata: unknown = session.metadata;
  if (
    metadata !== null &&
    metadata !== undefined &&
    (typeof metadata !== "object" || Array.isArray(metadata))
  ) {
    return "blocked";
  }

  const kind =
    metadata === null || metadata === undefined
      ? undefined
      : (metadata as Record<string, unknown>).kind;

  if (kind !== undefined && typeof kind !== "string") {
    return "blocked";
  }

  const mode: unknown = session.mode;
  if (mode === "subscription" || kind === "site_subscription") {
    return "blocked";
  }

  if (mode === "payment") {
    if (kind === undefined) return "legacy_credits";
    if (kind === "domain_purchase") return "domain_purchase";
    return "blocked";
  }

  if (mode === "setup") {
    return kind === "domain_purchase" ? "blocked" : "ignored_setup";
  }

  return "blocked";
}

export async function POST(req: NextRequest) {
  if (!stripe || !webhookSecret) {
    console.error("[Stripe/webhook] Stripe not configured");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 });
  }

  // Preserve the exact raw bytes-as-text required by Stripe while bounding the
  // memory an unauthenticated request can make this route retain.
  const bodyResult = await readRequestTextWithLimit(req, MAX_STRIPE_WEBHOOK_BYTES);
  if (!bodyResult.ok) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const body = bodyResult.text;
  const signature = req.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (err) {
    console.error("[Stripe/webhook] Signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  console.info("[Stripe/webhook] Received event:", event.type);

  // Handle the event
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;

      // Fence dispatch before either payment mutation lane. A non-2xx answer
      // preserves Stripe retries for financially unresolved Checkout events;
      // that retry window is limited and does not replace the future durable
      // consumer or its activation gate. Setup-only sessions can be
      // acknowledged because no payment occurred.
      const dispatch = getCheckoutCompletedDispatch(session);
      if (dispatch === "blocked") {
        console.error(
          "[Stripe/webhook] checkout_contract_not_activated",
          session.id,
          "(event:",
          event.id + ")",
        );
        return NextResponse.json({ error: "checkout_contract_not_activated" }, { status: 503 });
      }
      if (dispatch === "ignored_setup") {
        console.info("[Stripe/webhook] unsupported_mode", session.id, "(event:", event.id + ")");
        return NextResponse.json({ received: true, ignored: "unsupported_mode" });
      }

      // Domain purchases share this endpoint but not the credits ledger: they
      // settle against `domain_orders`, so they must branch off BEFORE the
      // transaction lookup below (which would otherwise find nothing, treat the
      // session as new, and try to credit diamonds for a domain).
      if (dispatch === "domain_purchase") {
        if (!session.livemode || session.payment_status !== "paid") {
          return NextResponse.json({ received: true, ignored: "no_live_payment" });
        }
        return handleDomainPurchaseCompleted(session);
      }

      // Check if already processed (idempotency)
      const existingTransaction = await getTransactionByStripeSession(session.id);
      if (existingTransaction) {
        console.info("[Stripe/webhook] Session already processed:", session.id);
        return NextResponse.json({ received: true });
      }

      const userId = session.metadata?.userId;
      const packageId = session.metadata?.packageId;
      const rawDiamonds = session.metadata?.diamonds;
      const diamonds = rawDiamonds ? parseInt(rawDiamonds, 10) : 0;

      // Validate that diamonds is a positive integer (parseInt returns NaN for
      // garbage input, which the previous `!diamonds` only caught coincidentally
      // because NaN is falsy — but didn't catch e.g. "-50" or "1.5").
      if (!userId || !Number.isFinite(diamonds) || diamonds <= 0) {
        // Permanent failure — Stripe must NOT retry. Log session.id only
        // (no metadata blob) to avoid leaking PII into logs.
        console.error(
          "[Stripe/webhook] Rejecting session with invalid metadata:",
          session.id,
          "(event:",
          event.id + ")",
        );
        return NextResponse.json({ received: true, ignored: "invalid_metadata" });
      }

      // F-04/6A-09: betald, skarp i produktion, credits ur katalogen och
      // exakt katalogbelopp. Se `verifyCreditCheckoutPayment`.
      const payment = verifyCreditCheckoutPayment(session, {
        packageId: packageId ?? "",
        credits: diamonds,
        requireLivemode: process.env.VERCEL_ENV === "production",
      });
      if (!payment.ok && (payment.reason === "not_paid" || payment.reason === "not_live")) {
        // Inga pengar som hör hit har dragits: inget att kreditera, inget att
        // försöka igen. Kortköp är alltid betalda när sessionen blir klar.
        console.warn(
          "[Stripe/webhook] Credit session without a live payment:",
          payment.reason,
          session.id,
          "(event:",
          event.id + ")",
        );
        return NextResponse.json({ received: true, ignored: payment.reason });
      }
      if (!payment.ok) {
        // Betalt, men inte vad katalogen säger att paketet kostar. Vår egen
        // checkout kan inte ge det (inga rabattkoder, moms ingår, tidigare
        // priser och storlekar räknas), så inget krediteras. Felsvaret låter Stripe
        // försöka igen i upp till tre dagar och leveransen syns som
        // misslyckad i Stripe: där rättas den för hand (återbetalning eller
        // ny leverans efter rättad katalog). Fast tagg för larmet.
        console.error(
          "[Stripe/webhook] credit_payment_rejected",
          payment.reason,
          session.id,
          "(event:",
          event.id + ")",
        );
        return NextResponse.json({ error: payment.reason }, { status: 409 });
      }

      const user = await getUserById(userId);
      if (!user) {
        // Kunden har betalat men kontot hittas inte. Ett 200-svar skulle
        // tyst behålla pengarna utan credits. Felsvaret låter Stripe försöka
        // igen (en läsning som missade raden rättar sig) och lämnar en
        // misslyckad leverans i Stripe att återbetala för hand om kontot är
        // borta. Logga bara session.id, aldrig userId. Fast tagg för larmet.
        console.error(
          "[Stripe/webhook] credit_payment_unknown_user",
          session.id,
          "(event:",
          event.id + ")",
        );
        return NextResponse.json({ error: "unknown_user" }, { status: 500 });
      }

      try {
        await createTransaction(
          userId,
          "purchase",
          payment.credits,
          `Köp: ${payment.packageId}`,
          session.payment_intent as string,
          session.id,
        );

        console.info("[Stripe/webhook] Added", payment.credits, "diamonds for session", session.id);
      } catch (error) {
        // Race-condition idempotency guard: when two concurrent webhook
        // deliveries race past the SELECT-by-session-id check above, the
        // unique index on transactions.stripe_session_id will reject the
        // second insert and roll back its balance update. Treat that as
        // success so Stripe doesn't retry.
        //
        // The query builder wraps the Postgres error (`DrizzleQueryError`,
        // SQLSTATE on `cause`), so the code is read through the whole cause
        // chain; reading only the outer error made the duplicate a 500. The
        // session's own ledger row must exist before we acknowledge, so a
        // unique violation that did not credit this session is never acked.
        if (
          hasPostgresErrorCode(error, "23505") &&
          (await getTransactionByStripeSession(session.id).catch(() => null))
        ) {
          console.info("[Stripe/webhook] Duplicate session insert ignored:", session.id);
          return NextResponse.json({ received: true });
        }
        console.error("[Stripe/webhook] Failed to add diamonds:", error);
        return NextResponse.json({ error: "Failed to add diamonds" }, { status: 500 });
      }

      break;
    }

    case "checkout.session.expired": {
      const session = event.data.object as Stripe.Checkout.Session;
      const expiredOrderId = session.metadata?.domainOrderId;
      if (session.livemode && session.mode === "payment" && session.payment_status === "unpaid" && session.metadata?.kind === "domain_purchase" && expiredOrderId) {
        try {
          await markDomainOrderExpired(expiredOrderId, session.id);
        } catch {
          return NextResponse.json({ error: "domain_order_update_failed" }, { status: 503 });
        }
      }
      break;
    }

    case "payment_intent.payment_failed": {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;
      console.info(
        "[Stripe/webhook] Payment failed:",
        paymentIntent.id,
        paymentIntent.last_payment_error?.message,
      );
      break;
    }

    default:
      console.info("[Stripe/webhook] Unhandled event type:", event.type);
  }

  return NextResponse.json({ received: true });
}

/**
 * Settle a paid domain order.
 *
 * Idempotency is carried by the conditional `pending_payment → paid` update:
 * only the first delivery gets a row back, so only the first delivery reaches
 * the registrar. A redelivery finds the order already past `pending_payment`,
 * gets `null`, and answers 200 so Stripe stops retrying something that is
 * already done.
 *
 * 500 is reserved for states a retry could actually fix — everything else
 * (unknown session, already handled, refunded) is a delivered outcome and must
 * not be re-sent.
 */
async function handleDomainPurchaseCompleted(
  session: Stripe.Checkout.Session,
): Promise<NextResponse> {
  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : null;
  // Keyed on the order id from metadata, not the session id: the session id is
  // written to the order AFTER Stripe creates the session, so a failure in
  // that window would otherwise leave a payable session no lookup can match.
  const orderId = session.metadata?.domainOrderId;

  if (!orderId) {
    console.error("[Stripe/webhook] Domain session without order id:", session.id);
    return await refundUnmatchedDomainPayment(paymentIntent, "missing_order_id");
  }

  let result;
  try {
    const existing = await getDomainOrderById(orderId);
    if (!existing) return refundUnmatchedDomainPayment(paymentIntent, "unknown_domain_order");
    if (!paymentIntent) return NextResponse.json({ error: "domain_payment_mismatch" }, { status: 409 });
    if (!domainPaymentMatches(existing, session)) {
      return NextResponse.json({ error: "domain_payment_mismatch" }, { status: 409 });
    }
    if ((existing.stripe_session_id && existing.stripe_session_id !== session.id) ||
        (existing.stripe_payment_intent && existing.stripe_payment_intent !== paymentIntent)) {
      return refundUnmatchedDomainPayment(paymentIntent, "unexpected_domain_session");
    }
    result = await markDomainOrderPaid(orderId, session.id, paymentIntent);
  } catch (error) {
    console.error("[Stripe/webhook] Could not mark domain order paid:", error);
    return NextResponse.json({ error: "domain_order_update_failed" }, { status: 500 });
  }

  // A redelivery is not proof that fulfilment finished. `markDomainOrderPaid`
  // answers `already_handled` for every non-revivable status, including a row
  // that is still `paid` because the first delivery died between the
  // paid-marking and fulfilment. Returning 200 there would burn Stripe's only
  // retry and strand a charged customer with no domain and no refund. Resuming
  // is safe: `fulfilDomainOrder` claims `paid` → `registering` in one
  // statement, so a genuine duplicate loses the claim and returns without ever
  // reaching the registrar.
  if (result.outcome === "already_handled" && result.order.status !== "paid") {
    if (result.order.status === "registering") {
      const outcome = await reconcileRegistration(result.order);
      return NextResponse.json({ received: true, outcome: outcome.status }, {
        status: ["registered", "refunded"].includes(outcome.status) ? 200 : 503,
      });
    }
    const failure = result.order.failure_reason ?? "";
    if (result.order.status === "registration_failed" && !failure.startsWith("post_registration_failure:") &&
      (failure.startsWith("refund_pending:") || failure.includes("(refund failed:") || failure.includes("(no refund possible:"))) {
      const refunded = await refundDomainOrder(
        { id: orderId, stripe_payment_intent: paymentIntent ?? result.order.stripe_payment_intent,
          stripe_refund_id: result.order.stripe_refund_id },
        "retry_pending_refund",
      ).catch(() => false);
      return refunded
        ? NextResponse.json({ received: true, outcome: "refunded" })
        : NextResponse.json({ error: "domain_refund_pending" }, { status: 500 });
    }
    console.info("[Stripe/webhook] Domain order already handled:", orderId);
    return NextResponse.json({ received: true, alreadyHandled: true });
  }
  if (result.outcome === "other_session") return refundUnmatchedDomainPayment(paymentIntent, "unexpected_domain_session");
  if (result.outcome === "not_found") {
    // A signed session for an order we do not have cannot be fixed by
    // retrying, but the customer was still charged — refund rather than
    // silently keep the money.
    console.error("[Stripe/webhook] No domain order for id:", orderId);
    return await refundUnmatchedDomainPayment(paymentIntent, "unknown_domain_order");
  }
  if (result.outcome === "domain_taken") {
    // The order had lapsed and someone else legitimately holds the name now.
    // The database refused to revive it, so the only correct answer is money
    // back — see `markDomainOrderPaid`.
    console.warn("[Stripe/webhook] Domain taken before late payment:", orderId);
    const refunded = await refundDomainOrder(
      { id: orderId, stripe_payment_intent: paymentIntent },
      "domain_taken_before_late_payment",
    ).catch((err) => { console.error("[Stripe/webhook] Refund failed:", err); return false; });
    if (!refunded) return NextResponse.json({ error: "domain_refund_pending" }, { status: 500 });
    return NextResponse.json({ received: true, outcome: "refunded" });
  }

  // `fulfilDomainOrder` owns its own compensation: it knows whether an
  // exception happened before or after the registrar call, which is the only
  // way to decide between refunding and escalating.
  const outcome = await fulfilDomainOrder(result.order);
  if (outcome.status === "registering" || outcome.status === "needs_manual_handling" || outcome.status === "already_handled") {
    // Losing the registration claim only proves another worker claimed it,
    // not that it delivered. A retry will read the persisted terminal state.
    return NextResponse.json({ error: "domain_order_unresolved" }, { status: 500 });
  }
  if (outcome.status === "refund_pending") {
    return NextResponse.json({ error: "domain_refund_pending" }, { status: 500 });
  }
  console.info(
    "[Stripe/webhook] Domain order",
    result.order.id,
    "fulfilment outcome:",
    outcome.status,
  );
  return NextResponse.json({ received: true, outcome: outcome.status });
}

/**
 * A captured payment with no order behind it. There is nothing to deliver, so
 * the money goes back; failing that we log loudly, because this is the one
 * shape of the flow that cannot be reconciled from the order table.
 */
async function refundUnmatchedDomainPayment(
  paymentIntent: string | null,
  reason: string,
): Promise<NextResponse> {
  if (!stripe || !paymentIntent) {
    console.error("[Stripe/webhook] Cannot refund unmatched domain payment:", reason);
    return NextResponse.json({ error: "domain_refund_pending", reason }, { status: 500 });
  }
  try {
    const refund = await stripe.refunds.create({
      payment_intent: paymentIntent,
      reason: "requested_by_customer",
    }, { idempotencyKey: `domain-refund:${paymentIntent}` });
    if (refund.status !== "succeeded") {
      const latest = await stripe.refunds.retrieve(refund.id);
      if (latest.status !== "succeeded") return NextResponse.json({ error: "domain_refund_pending", reason }, { status: 503 });
    }
    console.info("[Stripe/webhook] Refunded unmatched domain payment:", reason);
    return NextResponse.json({ received: true, outcome: "refunded", reason });
  } catch (err) {
    console.error("[Stripe/webhook] Refund of unmatched domain payment FAILED:", err);
    return NextResponse.json({ error: "domain_refund_pending", reason }, { status: 500 });
  }
}
