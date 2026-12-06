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
import { encryptValue, hasEnvVarEncryptionKey } from "@/lib/crypto/env-var-cipher";
import { registrantSchema } from "@/lib/domains/registrant";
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
  PENDING_ORDER_TTL_MS,
} from "@/lib/db/services/domain-orders";
import {
  campaignAccountBlockedBody,
  isCampaignAccountProvider,
} from "@/lib/kostnadsfri/campaign-account";

export const maxDuration = 20;
const MAX_DOMAIN_RESOURCE_ID_CHARS = 128;

const stripe = SECRETS.stripeSecretKey ? new Stripe(SECRETS.stripeSecretKey) : null;

/** Swedish copy for why a domain cannot be bought, keyed by the offer reason. */
const BLOCKED_COPY: Record<string, string> = {
  not_available: "Domänen är redan tagen.",
  unknown_availability: "Vi kunde inte bekräfta att domänen är ledig just nu. Försök igen.",
  no_binding_price:
    "Vi har inget bindande pris för den här domänen just nu, så den går inte att köpa här. Priset du ser är en uppskattning.",
  no_registrar_for_tld: "Vi kan inte registrera den här toppdomänen ännu.",
  purchase_disabled: "Domänköp är inte aktiverat i den här miljön.",
};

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

    let body: { domain?: unknown; chatId?: unknown; registrant?: unknown; priceSek?: unknown; renewalSek?: unknown };
    try {
      body = await req.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
    } catch {
      return NextResponse.json({ error: "Ogiltig begäran." }, { status: 400 });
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

    // Reserve first. A concurrent buyer loses here, at the unique index,
    // instead of after their card has been charged.
    let order;
    try {
      order = await createPendingDomainOrder({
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
      });
    } catch (error) {
      if (error instanceof DomainAlreadyOrderedError) {
        return NextResponse.json(
          {
            error: "Domänen håller redan på att köpas. Försök igen om en stund.",
            reason: "already_ordered",
          },
          { status: 409 },
        );
      }
      console.error("[domains/purchase] Could not reserve domain");
      return NextResponse.json({ error: "Kunde inte skapa ordern." }, { status: 500 });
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
      // The reservation stays, but it expires on its own (PENDING_ORDER_TTL_MS)
      // and `releaseExpiredPendingOrders` reclaims it on the next attempt, so a
      // failed checkout cannot lock a name out permanently.
      return NextResponse.json(
        { error: "Kunde inte starta betalningen. Försök igen." },
        { status: 502 },
      );
    }
  });
}
