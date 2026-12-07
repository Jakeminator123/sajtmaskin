import Stripe from "stripe";

export type CreditPackageForCheckout = {
  id: string;
  name: string;
  diamonds: number;
  price: number;
  priceId?: string;
};

export type CreditCheckoutLineItem =
  | { price: string; quantity: number }
  | {
      price_data: {
        currency: string;
        product_data: {
          name: string;
          description: string;
          images: string[];
        };
        unit_amount: number;
      };
      quantity: number;
    };

/** Bygger price_data-rad från paketlistan — samma belopp som UI visar. */
export function buildCreditPackagePriceDataLineItem(
  packageData: CreditPackageForCheckout,
): CreditCheckoutLineItem {
  return {
    price_data: {
      currency: "sek",
      product_data: {
        name: packageData.name,
        description: `${packageData.diamonds} credits för Sajtmaskin`,
        images: [],
      },
      unit_amount: packageData.price * 100, // öre
    },
    quantity: 1,
  };
}

/**
 * Sant när Stripes pris tar exakt paketets belopp i öre, i svenska kronor, som
 * ett aktivt engångspris.
 */
export function stripePriceMatchesCreditPackage(
  price: Pick<Stripe.Price, "active" | "currency" | "type" | "unit_amount">,
  packageData: CreditPackageForCheckout,
): boolean {
  return (
    price.active === true &&
    price.type === "one_time" &&
    price.currency === "sek" &&
    price.unit_amount === packageData.price * 100
  );
}

/**
 * Ett konfigurerat `STRIPE_PRICE_*` används bara när Stripes pris har paketets
 * belopp och valutan sek. Annars kunde en gammal katalogpost ta det gamla
 * beloppet för paketets nya credits. Ett pris i Stripe kan inte byta belopp
 * eller valuta efter att det skapats, så kontrollen gäller även när sessionen
 * skapas strax efter. Allt annat, även ett fel vid uppslaget, loggas och ger
 * `price_data` från paketlistan.
 */
export async function resolveVerifiedConfiguredPriceId(
  stripe: Stripe,
  packageData: CreditPackageForCheckout,
): Promise<string | undefined> {
  const priceId = packageData.priceId;
  if (!priceId) return undefined;
  try {
    const price = await stripe.prices.retrieve(priceId);
    if (stripePriceMatchesCreditPackage(price, packageData)) return priceId;
    console.warn(
      "[Stripe/checkout] Konfigurerat price-id har inte paketets belopp — använder price_data",
      {
        packageId: packageData.id,
        priceId,
        expectedUnitAmount: packageData.price * 100,
        priceUnitAmount: price.unit_amount,
        priceCurrency: price.currency,
        priceType: price.type,
        priceActive: price.active,
      },
    );
  } catch (error) {
    console.warn("[Stripe/checkout] Konfigurerat price-id kunde inte läsas — använder price_data", {
      packageId: packageData.id,
      priceId,
      stripeCode: error instanceof Stripe.errors.StripeError ? error.code : undefined,
      stripeMessage: error instanceof Error ? error.message : String(error),
    });
  }
  return undefined;
}

/**
 * Sant bara när Stripe avvisar just det konfigurerade price-id:t som saknas —
 * t.ex. live-id mot testnyckel. Andra invalid_request-fel (ogiltig valuta m.m.)
 * ska inte trigga fallback.
 */
export function isStripeMissingConfiguredPriceError(error: unknown): boolean {
  if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) {
    return false;
  }
  if (error.code !== "resource_missing") {
    return false;
  }
  const param = error.param ?? "";
  return param.includes("price");
}

export async function createCreditCheckoutSession(
  stripe: Stripe,
  packageData: CreditPackageForCheckout,
  sessionParams: Omit<Stripe.Checkout.SessionCreateParams, "line_items">,
): Promise<Stripe.Checkout.Session> {
  const verifiedPriceId = await resolveVerifiedConfiguredPriceId(stripe, packageData);
  const primaryLineItem: CreditCheckoutLineItem = verifiedPriceId
    ? { price: verifiedPriceId, quantity: 1 }
    : buildCreditPackagePriceDataLineItem(packageData);

  try {
    return await stripe.checkout.sessions.create({
      ...sessionParams,
      line_items: [primaryLineItem],
    });
  } catch (error) {
    if (
      !verifiedPriceId ||
      !(error instanceof Stripe.errors.StripeInvalidRequestError) ||
      !isStripeMissingConfiguredPriceError(error)
    ) {
      throw error;
    }

    console.warn(
      "[Stripe/checkout] Konfigurerat price-id avvisades av Stripe — faller tillbaka på price_data",
      {
        packageId: packageData.id,
        priceId: verifiedPriceId,
        stripeCode: error.code,
        stripeParam: error.param,
        stripeMessage: error.message,
      },
    );

    return stripe.checkout.sessions.create({
      ...sessionParams,
      line_items: [buildCreditPackagePriceDataLineItem(packageData)],
    });
  }
}
