/**
 * Domain purchase
 * ===============
 *
 * POST /api/domains/purchase  { domain, chatId } → Stripe Checkout URL
 * GET  /api/domains/purchase?orderId=… → order status for polling
 *
 * The invariants this route exists to hold:
 *
 *  - **Never charge an estimated price.** The offer must carry a binding
 *    registrar quote (`quote.binding`); a per-TLD reference figure is fine for
 *    a search result and never fine for a card charge.
 *  - **Freeze the price before payment.** The öre amount written to the order
 *    row is the amount sent to Stripe. Re-reading the registrar later cannot
 *    change what the customer approved.
 *  - **Reserve before paying.** The order row is inserted first, so the
 *    partial unique index on live domains rejects a second buyer at the
 *    database rather than after both have paid.
 *  - **One payable Checkout per name.** A customer who left Stripe and comes
 *    back gets the same payment page if nothing changed. Changed details
 *    replace the order only after Stripe has confirmed that the old page is
 *    closed and unpaid. Another customer's order is never described.
 *
 * POST { resumeOrderId } hands back the open payment page of the caller's own
 * unpaid order, for a customer whose holder details are no longer in the form.
 *
 * Fulfilment (the registrar call) deliberately does NOT happen here — it hangs
 * off the Stripe webhook, because a card charge that succeeds while our
 * response is in flight must still result in a registered domain.
 */

import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { getCurrentUser } from "@/lib/auth/auth";
import { FEATURES, SECRETS, URLS } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import { resolveDomainOffer } from "@/lib/domains/registrar";
import { decryptValue, encryptValue, hasEnvVarEncryptionKey } from "@/lib/crypto/env-var-cipher";
import { registrantSchema, type Registrant } from "@/lib/domains/registrant";
import { closeDomainCheckout, PURCHASE_STRIPE_CONFIG, readDomainCheckout } from "@/lib/domains/open-checkout";
import { normalizeObservedDomain } from "@/lib/domains/domain-observation";
import { sekToOre } from "@/lib/domains/pricing";
import { resolveChatProjectContext } from "@/lib/domains/resolve-vercel-project";
import { customerDomainWritesEnabled } from "@/lib/domains/customer-domain-flow";
import { getProjectByIdForOwner } from "@/lib/db/services/projects";
import { normalizeDomainHostname } from "@/lib/live-site-url";
import {
  DomainAlreadyOrderedError,
  attachStripeSession,
  createPendingDomainOrder,
  getDomainOrderById,
  getLiveDomainOrderForUser,
  releaseUnissuedDomainOrder,
  replaceClosedPendingDomainOrder,
  PENDING_ORDER_TTL_MS,
  type CreatePendingDomainOrderInput,
  type DomainOrder,
} from "@/lib/db/services/domain-orders";
import {
  campaignAccountBlockedBody,
  isCampaignAccountProvider,
} from "@/lib/kostnadsfri/campaign-account";

export const maxDuration = 20;
const MAX_DOMAIN_RESOURCE_ID_CHARS = 128;

// Short deadline, no retries: see PURCHASE_STRIPE_CONFIG. A slow Stripe then
// gets this route's own answer instead of a request cut off at maxDuration.
const stripe = SECRETS.stripeSecretKey ? new Stripe(SECRETS.stripeSecretKey, PURCHASE_STRIPE_CONFIG) : null;

/** Swedish copy for why a domain cannot be bought, keyed by the offer reason. */
const BLOCKED_COPY: Record<string, string> = {
  not_available: "Domänen är redan tagen.",
  unknown_availability: "Vi kunde inte bekräfta att domänen är ledig just nu. Försök igen.",
  no_binding_price:
    "Vi har inget bindande pris för den här domänen just nu, så den går inte att köpa här. Priset du ser är en uppskattning.",
  no_registrar_for_tld: "Vi kan inte registrera den här toppdomänen ännu.",
  purchase_disabled: "Domänköp är inte aktiverat i den här miljön.",
};

type CheckoutSessions = NonNullable<typeof stripe>["checkout"]["sessions"];

/** The name is held by an order the caller may not see. Says nothing about it. */
function alreadyOrdered() {
  return NextResponse.json(
    { error: "Domänen håller redan på att köpas. Försök igen om en stund.", reason: "already_ordered" },
    { status: 409 },
  );
}

/** The caller's own order is paid: the payment stands and nothing new is created. */
function alreadyPaid(order: DomainOrder) {
  return NextResponse.json({ success: true, outcome: "already_paid", orderId: order.id, domain: order.domain });
}

function checkoutStarting() {
  return NextResponse.json(
    { error: "Betalningen för domänen startas redan. Vänta en stund och försök igen.", reason: "checkout_pending" },
    { status: 409 },
  );
}

function paymentProcessing() {
  return NextResponse.json(
    { error: "Betalningen behandlas hos Stripe. Vänta en stund innan du försöker igen.", reason: "payment_processing" },
    { status: 409 },
  );
}

/** Stripe could not confirm anything, so the started purchase stays as it was. */
function checkoutUnavailable() {
  return NextResponse.json(
    { error: "Vi når inte betalningen just nu. Ditt påbörjade köp finns kvar, försök igen om en stund.", reason: "checkout_unavailable" },
    { status: 503 },
  );
}

function resumedCheckout(order: DomainOrder, url: string) {
  return NextResponse.json({
    success: true,
    resumed: true,
    orderId: order.id,
    domain: order.domain,
    priceSek: order.price_ore === null ? null : order.price_ore / 100,
    currency: order.currency ?? "SEK",
    url,
  });
}

/** Holder details compared field by field, independent of key order. */
function sameHolder(stored: string | null, holder: Registrant): boolean {
  if (!stored) return false;
  try {
    const previous = JSON.parse(decryptValue(stored)) as Record<string, unknown>;
    const current = holder as Record<string, unknown>;
    const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
    return [...keys].every((key) => previous[key] === current[key]);
  } catch {
    return false;
  }
}

/** Everything the customer approved for the open order, compared with this request. */
function sameTerms(order: DomainOrder, terms: CreatePendingDomainOrderInput, holder: Registrant): boolean {
  return order.user_id === terms.userId && order.project_id === terms.projectId &&
    order.chat_id === terms.chatId && order.domain === terms.domain.toLowerCase() &&
    order.registrar === terms.registrar && order.price_ore === terms.priceOre &&
    order.currency === terms.currency && order.renewal_price_ore === terms.holder?.renewalOre &&
    sameHolder(order.registrant_encrypted, holder);
}

/**
 * The caller lost the reservation insert. If the name is held by their own
 * order: hand back the same open payment page, report a payment that already
 * went through, or (changed details, or a page that can no longer be paid)
 * replace the order once Stripe has confirmed the old page closed unpaid.
 * Returns the new order when a Checkout should be created for it.
 */
async function continueOwnOrder(
  sessions: CheckoutSessions,
  terms: CreatePendingDomainOrderInput,
  holder: Registrant,
): Promise<NextResponse | DomainOrder> {
  const existing = await getLiveDomainOrderForUser(terms.domain, terms.userId);
  if (!existing || !(await getProjectByIdForOwner(existing.project_id, { userId: terms.userId }))) {
    return alreadyOrdered();
  }
  if (existing.status !== "pending_payment") return alreadyPaid(existing);
  // No session yet: another request is still creating it (a double click or
  // a second tab). Replacing now could leave two payable pages.
  const sessionId = existing.stripe_session_id;
  if (!sessionId) return checkoutStarting();

  let current = await readDomainCheckout(sessions, existing);
  if (current.state === "open") {
    if (sameTerms(existing, terms, holder)) return resumedCheckout(existing, current.url);
    current = await closeDomainCheckout(sessions, existing);
  }
  if (current.state === "paid") return alreadyPaid(existing);
  if (current.state === "processing") return paymentProcessing();
  if (current.state !== "closed") return checkoutUnavailable();

  try {
    return await replaceClosedPendingDomainOrder({ orderId: existing.id, userId: terms.userId, sessionId }, terms);
  } catch (error) {
    // A concurrent replacement won the name; its Checkout is the only one.
    if (error instanceof DomainAlreadyOrderedError) return checkoutStarting();
    throw error;
  }
}

/** POST { resumeOrderId }: the caller's own open payment page, or why there is none. */
async function resumeOwnOrder(
  sessions: CheckoutSessions,
  userId: string,
  rawOrderId: unknown,
): Promise<NextResponse> {
  const orderId = typeof rawOrderId === "string" ? rawOrderId.trim() : "";
  if (!orderId || orderId.length > MAX_DOMAIN_RESOURCE_ID_CHARS) {
    return NextResponse.json({ error: "orderId krävs." }, { status: 400 });
  }
  const order = await getDomainOrderById(orderId, userId);
  if (!order || !(await getProjectByIdForOwner(order.project_id, { userId }))) {
    return NextResponse.json({ error: "Ordern hittades inte." }, { status: 404 });
  }
  if (order.status === "paid" || order.status === "registering" || order.status === "registered") {
    return alreadyPaid(order);
  }
  if (order.status !== "pending_payment") return checkoutClosed();
  if (!order.stripe_session_id) return checkoutStarting();
  const current = await readDomainCheckout(sessions, order);
  if (current.state === "open") return resumedCheckout(order, current.url);
  if (current.state === "paid") return alreadyPaid(order);
  if (current.state === "processing") return paymentProcessing();
  return current.state === "closed" ? checkoutClosed() : checkoutUnavailable();
}

function checkoutClosed() {
  return NextResponse.json(
    { error: "Betalningssidan har stängts. Fyll i uppgifterna igen för att köpa domänen.", reason: "checkout_closed" },
    { status: 409 },
  );
}

export async function GET(req: NextRequest) {
  return withRateLimit(req, "domains:purchase", async () => {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Du måste vara inloggad." }, { status: 401 });
    }
    const orderId = req.nextUrl.searchParams.get("orderId")?.trim();
    if (!orderId || orderId.length > MAX_DOMAIN_RESOURCE_ID_CHARS) {
      return NextResponse.json({ error: "orderId krävs." }, { status: 400 });
    }
    // Scoped to the caller: order ids are short and an unscoped read would let
    // one customer poll another customer's purchase.
    const order = await getDomainOrderById(orderId, user.id);
    if (!order) {
      return NextResponse.json({ error: "Ordern hittades inte." }, { status: 404 });
    }
    const project = order.status === "registered" ? await getProjectByIdForOwner(order.project_id, { userId: user.id }) : null;
    const connectionPending = Boolean(order.status === "registered" && !order.domain_added_to_project &&
      order.reconcile_after && project?.vercel_project_id && customerDomainWritesEnabled() &&
      (!project.custom_domain || project.custom_domain === order.domain));
    return NextResponse.json({
      success: true,
      order: {
        id: order.id,
        domain: order.domain,
        status: order.status,
        priceSek: order.price_ore === null ? null : order.price_ore / 100,
        currency: order.currency,
        linkedToProject: Boolean(order.domain_added_to_project && project?.custom_domain_verified_at && project.custom_domain === order.domain),
        connectionPending,
        refundPending: order.status === "registration_failed" && order.failure_reason?.startsWith("refund_pending:"),
        needsReview: order.status === "registering" && !order.order_id &&
          (order.failure_reason === "awaiting_registrar_review" || Date.now() - order.updated_at.getTime() > 5 * 60_000),
        renewalSek: order.renewal_price_ore == null ? null : order.renewal_price_ore / 100,
      },
    });
  });
}

export async function POST(req: NextRequest) {
  return withRateLimit(req, "domains:purchase", async () => {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Du måste vara inloggad." }, { status: 401 });
    }
    if (isCampaignAccountProvider(user.provider)) {
      return NextResponse.json(campaignAccountBlockedBody("domain"), { status: 403 });
    }

    if (!FEATURES.useDomainPurchase || !stripe) {
      return NextResponse.json(
        { error: BLOCKED_COPY.purchase_disabled, reason: "purchase_disabled" },
        { status: 503 },
      );
    }

    let body: { domain?: unknown; chatId?: unknown; registrant?: unknown; priceSek?: unknown; renewalSek?: unknown; resumeOrderId?: unknown };
    try {
      body = await req.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
    } catch {
      return NextResponse.json({ error: "Ogiltig begäran." }, { status: 400 });
    }
    if (body.resumeOrderId !== undefined) {
      return resumeOwnOrder(stripe.checkout.sessions, user.id, body.resumeOrderId);
    }

    const domainInput = typeof body.domain === "string" ? body.domain.trim().toLowerCase() : "";
    const domain = normalizeDomainHostname(domainInput);
    const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";

    if (!domain || domain !== domainInput || !domain.includes(".")) {
      return NextResponse.json({ error: "Ogiltigt domännamn." }, { status: 400 });
    }
    if (!chatId || chatId.length > MAX_DOMAIN_RESOURCE_ID_CHARS) {
      return NextResponse.json({ error: "chatId krävs." }, { status: 400 });
    }

    const context = await resolveChatProjectContext(req, chatId);
    if (!context.ok) {
      return NextResponse.json({ error: context.error }, { status: context.status });
    }

    const offer = await resolveDomainOffer(domain);
    if (!offer.purchasable || offer.quote.customerSek === null || !offer.fulfilmentRegistrar) {
      const reason = offer.purchaseBlockedReason ?? "no_binding_price";
      return NextResponse.json(
        { error: BLOCKED_COPY[reason] ?? BLOCKED_COPY.no_binding_price, reason },
        { status: 409 },
      );
    }

    if (offer.fulfilmentRegistrar !== "loopia" || !normalizeObservedDomain(domain).ok ||
        !/^[a-z0-9-]+\.se$/.test(domain) || offer.quote.renewalSek == null ||
        !offer.quote.binding || !hasEnvVarEncryptionKey()) {
      return NextResponse.json({ error: BLOCKED_COPY.no_registrar_for_tld }, { status: 409 });
    }
    if (offer.quote.customerSek !== body.priceSek || offer.quote.renewalSek !== body.renewalSek) {
      return NextResponse.json({ error: "Priset har ändrats. Sök igen för att godkänna det nya priset." }, { status: 409 });
    }
    const holder = registrantSchema.safeParse(body.registrant);
    if (!holder.success) {
      return NextResponse.json({ error: "Kontrollera innehavaruppgifterna och godkänn domänvillkoren." }, { status: 400 });
    }
    const priceOre = sekToOre(offer.quote.customerSek);
    if (priceOre <= 0 || !offer.quote.wholesaleSek || priceOre < sekToOre(offer.quote.wholesaleSek)) {
      return NextResponse.json(
        { error: BLOCKED_COPY.no_binding_price, reason: "no_binding_price" },
        { status: 409 },
      );
    }

    const terms: CreatePendingDomainOrderInput = {
      userId: user.id,
      chatId,
      projectId: context.appProjectId,
      vercelProjectId: context.vercelProjectId,
      domain,
      registrar: offer.fulfilmentRegistrar,
      priceOre,
      wholesaleOre:
        offer.quote.wholesaleSek === null ? null : sekToOre(offer.quote.wholesaleSek),
      currency: "SEK",
      holder: { encrypted: encryptValue(JSON.stringify(holder.data)), renewalOre: sekToOre(offer.quote.renewalSek) },
    };

    // Reserve first. A concurrent buyer loses here, at the unique index,
    // instead of after their card has been charged.
    let order: DomainOrder;
    try {
      order = await createPendingDomainOrder(terms);
    } catch (error) {
      if (!(error instanceof DomainAlreadyOrderedError)) {
        console.error("[domains/purchase] Could not reserve domain");
        return NextResponse.json({ error: "Kunde inte skapa ordern." }, { status: 500 });
      }
      try {
        const next = await continueOwnOrder(stripe.checkout.sessions, terms, holder.data);
        if (next instanceof NextResponse) return next;
        order = next;
      } catch {
        console.error("[domains/purchase] Could not continue the started purchase");
        return NextResponse.json({ error: "Kunde inte skapa ordern." }, { status: 500 });
      }
    }

    try {
      const returnUrl = new URL("/builder", URLS.baseUrl);
      returnUrl.search = new URLSearchParams({ chatId, project: context.appProjectId, domainOrder: order.id }).toString();
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        payment_method_types: ["card"],
        customer_email: user.email || undefined,
        line_items: [
          {
            price_data: {
              currency: "sek",
              product_data: {
                name: `Domän: ${domain}`,
                description: `Registrering av ${domain} i 1 år via Sajtmaskin`,
              },
              unit_amount: priceOre,
            },
            quantity: 1,
          },
        ],
        metadata: {
          kind: "domain_purchase",
          domainOrderId: order.id,
          userId: user.id,
          domain,
        },
        // Keep Stripe's window and our reservation window aligned: a session
        // that outlives the reservation could be paid after another customer
        // legitimately reserved the same name.
        expires_at: Math.floor((order.expires_at?.getTime() ?? Date.now() + PENDING_ORDER_TTL_MS) / 1000),
        success_url: `${returnUrl}&domainPurchase=success`,
        cancel_url: `${returnUrl}&domainPurchase=canceled`,
      });

      // The signed webhook also binds the session to this order if this write is interrupted.
      await attachStripeSession(order.id, session.id);

      return NextResponse.json({
        success: true,
        orderId: order.id,
        domain,
        priceSek: offer.quote.customerSek,
        currency: "SEK",
        url: session.url,
      });
    } catch {
      console.error("[domains/purchase] Checkout setup failed for order", order.id);
      // The payment URL is returned only after the session is attached, so an
      // order without a session has no payment address in anyone's hands.
      // Release it now so the next attempt reserves again instead of waiting
      // for PENDING_ORDER_TTL_MS. A session Stripe did create (a lost answer
      // or a failed attach) expires on its own at the order's `expires_at`.
      try {
        await releaseUnissuedDomainOrder(order.id, user.id);
      } catch {
        console.error("[domains/purchase] Could not release order", order.id);
      }
      return NextResponse.json(
        { error: "Kunde inte starta betalningen. Försök igen." },
        { status: 502 },
      );
    }
  });
}
