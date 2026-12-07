/**
 * API Route: Stripe Checkout
 * POST /api/stripe/checkout — create a checkout session
 * GET  /api/stripe/checkout?session_id=cs_… — has the webhook credited this
 *      session yet? (purchase confirmation, #36/Codex P2)
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { buyCreditsCheckoutUrls } from "@/lib/billing/buy-credits-return";
import { createCreditCheckoutSession } from "@/lib/billing/stripe-credit-checkout";
import {
  creditPackageIdFromPurchaseDescription,
  creditPackageMeasurement,
} from "@/lib/billing/credit-packages";
import { getPackageById } from "@/lib/billing/stripe";
import { URLS, SECRETS } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import { getTransactionByStripeSession } from "@/lib/db/services/transactions";
import {
  campaignAccountBlockedBody,
  isCampaignAccountProvider,
} from "@/lib/kostnadsfri/campaign-account";
import Stripe from "stripe";

// Initialize Stripe
const stripe = SECRETS.stripeSecretKey ? new Stripe(SECRETS.stripeSecretKey) : null;
const MAX_STRIPE_SESSION_ID_CHARS = 255;

/**
 * Purchase confirmation for the buy-credits redirect (#36, Codex P2 on PR
 * #391): the client cannot reliably confirm a purchase by watching its own
 * balance — if the webhook lands before the baseline is captured, the balance
 * never "increases past baseline" and the UI stays stuck in confirming. This
 * endpoint answers the authoritative question instead: has the webhook
 * recorded a transaction for this checkout session (unique
 * `transactions.stripe_session_id`)? Scoped to the logged-in user so one user
 * cannot probe another user's session ids.
 */
export async function GET(req: NextRequest) {
  return withRateLimit(req, "stripe:checkout", async () => {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ success: false, error: "Inte inloggad" }, { status: 401 });
    }
    const sessionId = req.nextUrl.searchParams.get("session_id");
    if (
      !sessionId ||
      sessionId.length > MAX_STRIPE_SESSION_ID_CHARS ||
      !/^cs_[A-Za-z0-9_]+$/.test(sessionId)
    ) {
      return NextResponse.json(
        { success: false, error: "Ogiltigt session-id" },
        { status: 400 },
      );
    }
    try {
      const transaction = await getTransactionByStripeSession(sessionId);
      const credited = Boolean(transaction && transaction.user_id === user.id);
      if (!credited) {
        return NextResponse.json({ success: true, credited: false });
      }
      // Köpets credits avgör vilket belopp som gällde: en checkout från före
      // en prisändring rapporterar det som betalades, inte dagens pris.
      const measurement = creditPackageMeasurement(
        creditPackageIdFromPurchaseDescription(transaction?.description),
        Number(transaction?.amount),
      );
      return NextResponse.json({
        success: true,
        credited: true,
        packageId: measurement?.packageId ?? null,
        name: measurement?.name ?? null,
        amount: measurement?.amount ?? null,
        currency: measurement?.currency ?? "SEK",
      });
    } catch (error) {
      console.error("[Stripe/checkout] Confirmation lookup failed:", error);
      return NextResponse.json(
        { success: false, error: "Kunde inte verifiera köpet" },
        { status: 500 },
      );
    }
  });
}

export async function POST(req: NextRequest) {
  // Rate-limit checkout sessions to prevent abuse: a logged-in (or
  // compromised) client could otherwise spam Stripe with session creates,
  // generating phishing-friendly URLs and unnecessary Stripe load.
  // Discovered in Wave 5 security audit (2026-04-24).
  return withRateLimit(req, "stripe:checkout", async () => {
    try {
      if (!stripe) {
        console.error("[Stripe/checkout] Stripe not configured");
        return NextResponse.json(
          { success: false, error: "Betalningssystemet är inte konfigurerat" },
          { status: 500 },
        );
      }

      const user = await getCurrentUser(req);
      if (!user) {
        return NextResponse.json(
          {
            success: false,
            error: "Du måste vara inloggad för att köpa credits",
          },
          { status: 401 },
        );
      }
      if (isCampaignAccountProvider(user.provider)) {
        return NextResponse.json(campaignAccountBlockedBody("payment"), { status: 403 });
      }

      const body = await req.json().catch(() => null);
      const fields =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : null;
      const packageId = typeof fields?.packageId === "string" ? fields.packageId.trim() : "";

      if (!packageId) {
        return NextResponse.json({ success: false, error: "Paket-ID saknas" }, { status: 400 });
      }

      const packageData = getPackageById(packageId);
      if (!packageData) {
        return NextResponse.json({ success: false, error: "Ogiltigt paket" }, { status: 400 });
      }

      // Metadata och belopp kommer ur samma paketrad: webhooken ger exakt de
      // credits som stod i paketet när sessionen skapades.
      const { successUrl, cancelUrl } = buyCreditsCheckoutUrls(URLS.baseUrl, fields?.returnTo);

      const session = await createCreditCheckoutSession(stripe, packageData, {
        mode: "payment",
        payment_method_types: ["card"],
        customer_email: user.email || undefined,
        metadata: {
          userId: user.id,
          packageId: packageData.id,
          diamonds: packageData.diamonds.toString(),
        },
        success_url: successUrl,
        cancel_url: cancelUrl,
      });

      console.info("[Stripe/checkout] Created session:", session.id);

      return NextResponse.json({
        success: true,
        sessionId: session.id,
        url: session.url,
      });
    } catch (error) {
      console.error("[Stripe/checkout] Error:", error);

      if (error instanceof Stripe.errors.StripeError) {
        return NextResponse.json(
          { success: false, error: "Betaltjänsten kunde inte starta checkout." },
          { status: 502 },
        );
      }

      return NextResponse.json(
        {
          success: false,
          error: "Kunde inte starta betalning. Kontrollera att du är inloggad och försök igen.",
        },
        { status: 500 },
      );
    }
  });
}
