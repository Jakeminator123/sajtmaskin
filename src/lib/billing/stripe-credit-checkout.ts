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
 * Fälten kontrollen läser. `currency_options` följer bara med när uppslaget
 * begär det (`expand`).
 */
export type StripePriceForCreditPackage = Pick<
  Stripe.Price,
  | "active"
  | "currency"
  | "currency_options"
  | "custom_unit_amount"
  | "transform_quantity"
  | "type"
  | "unit_amount"
>;

/**
 * Sant när priset bara kan betalas i svenska kronor. Ett pris med fler valutor
 * (`currency_options`) visas av Checkout i kundens lokala valuta och tar då den
 * valutans belopp, så beloppet i sek säger inget om vad kunden betalar. Saknas
 * fältet har det inte hämtats, och då går frågan inte att avgöra.
 */
function isSekOnlyStripePrice(price: StripePriceForCreditPackage): boolean {
  const options: Record<string, unknown> | null | undefined = price.currency_options;
  if (options === undefined) return false;
  return Object.keys(options ?? {}).every((currency) => currency === "sek");
}

/**
 * Sant när Stripes pris tar exakt paketets belopp i öre, bara i svenska kronor,
 * som ett aktivt engångspris med fast styckpris.
 */
export function stripePriceMatchesCreditPackage(
  price: StripePriceForCreditPackage,
  packageData: CreditPackageForCheckout,
): boolean {
  return (
    price.active === true &&
    price.type === "one_time" &&
    price.currency === "sek" &&
    isSekOnlyStripePrice(price) &&
    price.custom_unit_amount == null &&
    price.transform_quantity == null &&
    price.unit_amount === packageData.price * 100
  );
}

/**
 * Ett konfigurerat `STRIPE_PRICE_*` används bara när Stripes pris har paketets
 * belopp och bara finns i sek. Annars kunde en gammal katalogpost ta det gamla
 * beloppet för paketets nya credits, eller ett pris med fler valutor ta ett
 * annat belopp av en kund utomlands. Ett pris i Stripe kan inte byta belopp
 * efter att det skapats, men valutor kan läggas till: därför läses priset vid
 * varje köp. Allt annat, även ett fel vid uppslaget, loggas och ger
 * `price_data` från paketlistan.
 */
export async function resolveVerifiedConfiguredPriceId(
  stripe: Stripe,
  packageData: CreditPackageForCheckout,
): Promise<string | undefined> {
  const priceId = packageData.priceId;
  if (!priceId) return undefined;
  try {
    const price = await stripe.prices.retrieve(priceId, { expand: ["currency_options"] });
    if (stripePriceMatchesCreditPackage(price, packageData)) return priceId;
    console.warn(
      "[Stripe/checkout] Konfigurerat price-id har inte paketets belopp — använder price_data",
      {
        packageId: packageData.id,
        priceId,
        expectedUnitAmount: packageData.price * 100,
        priceUnitAmount: price.unit_amount,
        priceCurrency: price.currency,
        priceCurrencyOptions: price.currency_options
          ? Object.keys(price.currency_options)
          : "inte hämtade",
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
