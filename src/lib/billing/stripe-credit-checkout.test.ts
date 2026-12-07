import { beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import {
  buildCreditPackagePriceDataLineItem,
  createCreditCheckoutSession,
  isStripeMissingConfiguredPriceError,
  resolveVerifiedConfiguredPriceId,
  stripePriceMatchesCreditPackage,
  type CreditPackageForCheckout,
  type StripePriceForCreditPackage,
} from "./stripe-credit-checkout";

const PACKAGE: CreditPackageForCheckout = {
  id: "popular",
  name: "Mellanpaket",
  diamonds: 400,
  price: 360,
  priceId: "price_valid",
};

const SEK_OPTION = {
  custom_unit_amount: null,
  tax_behavior: null,
  unit_amount: 36000,
  unit_amount_decimal: "36000",
};

// Så svarar Stripe för ett vanligt engångspris i kronor när `currency_options`
// begärs med `expand`: prisets egen valuta är den enda som finns.
const MATCHING_PRICE: StripePriceForCreditPackage = {
  active: true,
  type: "one_time",
  currency: "sek",
  unit_amount: 36000,
  custom_unit_amount: null,
  transform_quantity: null,
  currency_options: { sek: SEK_OPTION },
};

// Samma pris med ett belopp i euro också. Checkout visar då euro för en kund
// med euro som lokal valuta, och tar 9 euro i stället för 360 kr.
const ALSO_IN_EURO: StripePriceForCreditPackage = {
  ...MATCHING_PRICE,
  currency_options: {
    sek: SEK_OPTION,
    eur: { ...SEK_OPTION, unit_amount: 900, unit_amount_decimal: "900" },
  },
};

function missingPriceError(): Stripe.errors.StripeInvalidRequestError {
  return new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error",
    code: "resource_missing",
    param: "line_items[0][price]",
    message: "No such price: 'price_valid'",
    statusCode: 404,
  });
}

describe("isStripeMissingConfiguredPriceError", () => {
  it("matchar resource_missing på price-parametern", () => {
    expect(isStripeMissingConfiguredPriceError(missingPriceError())).toBe(true);
  });

  it("ignorerar andra invalid_request-fel", () => {
    const error = new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      code: "parameter_unknown",
      param: "currency",
      message: "Unknown currency",
    });
    expect(isStripeMissingConfiguredPriceError(error)).toBe(false);
  });

  it("ignorerar resource_missing på annan resurs än price", () => {
    const error = new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      code: "resource_missing",
      param: "customer",
      message: "No such customer",
    });
    expect(isStripeMissingConfiguredPriceError(error)).toBe(false);
  });

  it("ignorerar autentiseringsfel", () => {
    const error = new Stripe.errors.StripeAuthenticationError({
      type: "authentication_error",
      message: "Invalid API Key",
    });
    expect(isStripeMissingConfiguredPriceError(error)).toBe(false);
  });

  it("ignorerar kortfel", () => {
    const error = new Stripe.errors.StripeCardError({
      type: "card_error",
      code: "card_declined",
      message: "Your card was declined.",
    });
    expect(isStripeMissingConfiguredPriceError(error)).toBe(false);
  });
});

describe("stripePriceMatchesCreditPackage", () => {
  it("godtar bara ett aktivt engångspris med paketets belopp i öre och sek", () => {
    expect(stripePriceMatchesCreditPackage(MATCHING_PRICE, PACKAGE)).toBe(true);
    // Den gamla katalogposten: 99 kr för Mellanpaketet.
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, unit_amount: 9900 }, PACKAGE)).toBe(false);
    // Beloppet ska stämma på öret: varken ett öre under eller ett öre över duger.
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, unit_amount: 35999 }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, unit_amount: 36001 }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, currency: "eur" }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, unit_amount: null }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, type: "recurring" }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, active: false }, PACKAGE)).toBe(false);
  });

  it("godtar inte ett pris som kan ta något annat än paketets belopp i kronor", () => {
    expect(stripePriceMatchesCreditPackage(ALSO_IN_EURO, PACKAGE)).toBe(false);
    // Utan `currency_options` går det inte att veta om priset har fler valutor.
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, currency_options: undefined }, PACKAGE)).toBe(false);
    expect(stripePriceMatchesCreditPackage({ ...MATCHING_PRICE, currency_options: {} }, PACKAGE)).toBe(true);
    // Kunden väljer belopp själv.
    expect(
      stripePriceMatchesCreditPackage(
        { ...MATCHING_PRICE, custom_unit_amount: { maximum: null, minimum: 100, preset: null } },
        PACKAGE,
      ),
    ).toBe(false);
    // Antalet räknas om innan det prissätts: ett paket kan bli noll enheter.
    expect(
      stripePriceMatchesCreditPackage(
        { ...MATCHING_PRICE, transform_quantity: { divide_by: 10, round: "down" } },
        PACKAGE,
      ),
    ).toBe(false);
  });
});

describe("createCreditCheckoutSession", () => {
  const create = vi.fn();
  const retrieve = vi.fn();
  const stripe = {
    checkout: { sessions: { create } },
    prices: { retrieve },
  } as unknown as Stripe;

  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ id: "cs_test", url: "https://checkout.stripe.test/cs_test" });
    retrieve.mockResolvedValue(MATCHING_PRICE);
  });

  it("skapar session med price-id när Stripes pris har paketets belopp", async () => {
    await createCreditCheckoutSession(stripe, PACKAGE, { mode: "payment" });

    expect(retrieve).toHaveBeenCalledWith("price_valid", { expand: ["currency_options"] });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      mode: "payment",
      line_items: [{ price: "price_valid", quantity: 1 }],
    });
  });

  it("frågar inte Stripe om något pris när inget price-id är konfigurerat", async () => {
    const withoutPriceId = { ...PACKAGE, priceId: undefined };
    await createCreditCheckoutSession(stripe, withoutPriceId, { mode: "payment" });

    expect(retrieve).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({
      mode: "payment",
      line_items: [buildCreditPackagePriceDataLineItem(withoutPriceId)],
    });
  });

  it.each([
    ["en gammal katalogpost med fel belopp", { ...MATCHING_PRICE, unit_amount: 9900 }],
    ["ett pris i annan valuta", { ...MATCHING_PRICE, currency: "eur" }],
    ["ett pris som också säljs i euro", ALSO_IN_EURO],
    ["ett pris där andra valutor inte gick att läsa", { ...MATCHING_PRICE, currency_options: undefined }],
  ])("använder price_data, inte %s", async (_label, price) => {
    retrieve.mockResolvedValueOnce(price);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await createCreditCheckoutSession(stripe, PACKAGE, { mode: "payment" });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toEqual({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "sek",
            unit_amount: 36000,
            product_data: { name: "Mellanpaket", description: "400 credits för Sajtmaskin", images: [] },
          },
          quantity: 1,
        },
      ],
    });
    expect(warnSpy).toHaveBeenCalledWith(
      "[Stripe/checkout] Konfigurerat price-id har inte paketets belopp — använder price_data",
      expect.objectContaining({ packageId: "popular", priceId: "price_valid", expectedUnitAmount: 36000 }),
    );
    warnSpy.mockRestore();
  });

  it("använder price_data när priset inte går att läsa", async () => {
    retrieve.mockRejectedValueOnce(missingPriceError());
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await resolveVerifiedConfiguredPriceId(stripe, PACKAGE)).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      "[Stripe/checkout] Konfigurerat price-id kunde inte läsas — använder price_data",
      expect.objectContaining({ packageId: "popular", priceId: "price_valid", stripeCode: "resource_missing" }),
    );
    warnSpy.mockRestore();
  });

  it("faller tillbaka på price_data med rätt belopp och valuta när sessionen avvisar ett kontrollerat price-id", async () => {
    create
      .mockRejectedValueOnce(missingPriceError())
      .mockResolvedValueOnce({ id: "cs_fallback", url: "https://checkout.stripe.test/cs_fallback" });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const session = await createCreditCheckoutSession(stripe, PACKAGE, { mode: "payment" });

    expect(session.id).toBe("cs_fallback");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]?.[0]).toMatchObject({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "sek",
            unit_amount: 36000,
            product_data: {
              name: "Mellanpaket",
              description: "400 credits för Sajtmaskin",
            },
          },
          quantity: 1,
        },
      ],
    });
    expect(warnSpy).toHaveBeenCalledWith(
      "[Stripe/checkout] Konfigurerat price-id avvisades av Stripe — faller tillbaka på price_data",
      expect.objectContaining({
        packageId: "popular",
        priceId: "price_valid",
        stripeCode: "resource_missing",
      }),
    );

    warnSpy.mockRestore();
  });

  it("bubblar andra Stripe-fel utan fallback", async () => {
    const authError = new Stripe.errors.StripeAuthenticationError({
      type: "authentication_error",
      message: "Invalid API Key provided",
    });
    create.mockRejectedValueOnce(authError);

    await expect(createCreditCheckoutSession(stripe, PACKAGE, { mode: "payment" })).rejects.toBe(
      authError,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
});
