import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import Stripe from "stripe";

const getCurrentUser = vi.hoisted(() => vi.fn());
const getPackageById = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
const retrievePrice = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _bucket: string, handler: () => Promise<Response>) =>
    handler(),
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/billing/stripe", () => ({ getPackageById }));
vi.mock("@/lib/config", () => ({
  SECRETS: { stripeSecretKey: "sk_test_x" },
  URLS: { baseUrl: "http://localhost:3000" },
}));
const getTransactionByStripeSession = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/transactions", () => ({
  getTransactionByStripeSession,
}));

vi.mock("stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("stripe")>();
  return {
    default: class FakeStripe {
      checkout = {
        sessions: {
          create: (...args: unknown[]) => createSession(...(args as [])),
        },
      };
      prices = {
        retrieve: (...args: unknown[]) => retrievePrice(...(args as [])),
      };
      static errors = actual.default.errors;
    },
  };
});

const { GET, POST } = await import("./route");

const PACKAGE = {
  id: "popular",
  name: "Mellanpaket",
  diamonds: 400,
  price: 360,
  priceId: "price_live_only",
  popular: true,
};

// Stripes svar för ett engångspris på 360 kr som bara finns i kronor.
const SEK_PRICE = {
  active: true,
  type: "one_time",
  currency: "sek",
  unit_amount: 36000,
  custom_unit_amount: null,
  transform_quantity: null,
  currency_options: { sek: { unit_amount: 36000 } },
};

function postCheckout(body: unknown = { packageId: "popular" }): NextRequest {
  return new NextRequest("http://localhost/api/stripe/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function missingPriceError(): Stripe.errors.StripeInvalidRequestError {
  return new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error",
    code: "resource_missing",
    param: "line_items[0][price]",
    message: "No such price: 'price_live_only'",
    statusCode: 404,
  });
}

describe("POST /api/stripe/checkout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: "user-1", email: "buyer@example.com" });
    getPackageById.mockReturnValue(PACKAGE);
    retrievePrice.mockResolvedValue(SEK_PRICE);
    createSession.mockResolvedValue({
      id: "cs_ok",
      url: "https://checkout.stripe.test/cs_ok",
    });
  });

  it("returnerar checkout-url när price-id har paketets belopp", async () => {
    const response = await POST(postCheckout());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, sessionId: "cs_ok" });
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [{ price: "price_live_only", quantity: 1 }],
      }),
    );
  });

  // Webhooken ger credits ur sessionens metadata. Belopp och credits sätts ur
  // samma paketrad när sessionen skapas, så en session från före en
  // prisändring ger de gamla credits för det gamla beloppet.
  it("sätter beloppet och de credits webhooken ger ur samma paketrad", async () => {
    getPackageById.mockReturnValue({ ...PACKAGE, priceId: undefined });

    await POST(postCheckout());

    expect(retrievePrice).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { userId: "user-1", packageId: "popular", diamonds: "400" },
        line_items: [expect.objectContaining({ price_data: expect.objectContaining({ currency: "sek", unit_amount: 36000 }) })],
      }),
    );
  });

  it("använder price_data när ett konfigurerat price-id har det gamla beloppet", async () => {
    retrievePrice.mockResolvedValueOnce({ ...SEK_PRICE, unit_amount: 9900 });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await POST(postCheckout());

    expect(response.status).toBe(200);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.mock.calls[0]?.[0]).toMatchObject({
      metadata: { diamonds: "400" },
      line_items: [{ price_data: { currency: "sek", unit_amount: 36000 } }],
    });
    warnSpy.mockRestore();
  });

  // Ett pris med fler valutor tas i kundens lokala valuta. Beloppet i kronor
  // stämmer, men en kund utomlands skulle betala eurobeloppet för samma credits.
  it("använder price_data när ett konfigurerat price-id också säljs i en annan valuta", async () => {
    retrievePrice.mockResolvedValueOnce({
      ...SEK_PRICE,
      currency_options: { ...SEK_PRICE.currency_options, eur: { unit_amount: 900 } },
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await POST(postCheckout());

    expect(response.status).toBe(200);
    expect(retrievePrice).toHaveBeenCalledWith("price_live_only", { expand: ["currency_options"] });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.mock.calls[0]?.[0]).toMatchObject({
      metadata: { diamonds: "400" },
      line_items: [{ price_data: { currency: "sek", unit_amount: 36000 } }],
    });
    warnSpy.mockRestore();
  });

  it("skickar en giltig väg tillbaka till bygget genom Stripe och ignorerar andra", async () => {
    await POST(postCheckout({ packageId: "popular", returnTo: "/builder?chatId=abc" }));
    expect(createSession.mock.calls[0]?.[0]).toMatchObject({
      success_url:
        "http://localhost:3000/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}&returnTo=%2Fbuilder%3FchatId%3Dabc",
      cancel_url: "http://localhost:3000/buy-credits?canceled=true&returnTo=%2Fbuilder%3FchatId%3Dabc",
    });

    for (const returnTo of ["//evil.example", "https://evil.example/builder", "/admin", 42]) {
      createSession.mockClear();
      await POST(postCheckout({ packageId: "popular", returnTo }));
      expect(createSession.mock.calls[0]?.[0]).toMatchObject({
        success_url: "http://localhost:3000/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}",
        cancel_url: "http://localhost:3000/buy-credits?canceled=true",
      });
    }
  });

  it("stoppar köp från ett osparat kampanjkonto", async () => {
    getCurrentUser.mockResolvedValue({ id: "campaign-1", email: null, provider: "kostnadsfri" });

    const response = await POST(postCheckout());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "campaign_account_unclaimed" });
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([null, [], { packageId: 42 }, { packageId: "   " }])(
    "returnerar 400 för ogiltig checkout-payload: %j",
    async (body) => {
      const response = await POST(postCheckout(body));

      expect(response.status).toBe(400);
      expect(getPackageById).not.toHaveBeenCalled();
      expect(createSession).not.toHaveBeenCalled();
    },
  );

  it("faller tillbaka på price_data när price-id saknas i Stripe-kontot", async () => {
    createSession
      .mockRejectedValueOnce(missingPriceError())
      .mockResolvedValueOnce({ id: "cs_fallback", url: "https://checkout.stripe.test/cs_fallback" });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await POST(postCheckout());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, sessionId: "cs_fallback" });
    expect(createSession.mock.calls[1]?.[0]).toMatchObject({
      line_items: [
        {
          price_data: {
            currency: "sek",
            unit_amount: 36000,
          },
        },
      ],
    });
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it("maskerar andra Stripe-fel utan fallback", async () => {
    const authError = new Stripe.errors.StripeAuthenticationError({
      type: "authentication_error",
      message: "Invalid API Key provided",
    });
    createSession.mockRejectedValueOnce(authError);

    const response = await POST(postCheckout());
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.success).toBe(false);
    expect(body.error).toBe("Betaltjänsten kunde inte starta checkout.");
    expect(JSON.stringify(body)).not.toContain("Invalid API Key");
    expect(createSession).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/stripe/checkout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: "user-1", email: "buyer@example.com" });
    getTransactionByStripeSession.mockResolvedValue(null);
  });

  it("rejects an oversized session id before database lookup", async () => {
    const response = await GET(
      new NextRequest(`http://localhost/api/stripe/checkout?session_id=cs_${"x".repeat(254)}`),
    );

    expect(response.status).toBe(400);
    expect(getTransactionByStripeSession).not.toHaveBeenCalled();
  });

  it("returnerar credited=false utan pixelpayload när sessionen saknas", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/stripe/checkout?session_id=cs_missing"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, credited: false });
  });

  it("returnerar paketbelopp i öre när webhooken har krediterat sessionen", async () => {
    getTransactionByStripeSession.mockResolvedValue({
      user_id: "user-1",
      description: "Köp: popular",
      amount: 400,
    });

    const response = await GET(
      new NextRequest("http://localhost/api/stripe/checkout?session_id=cs_ok"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      credited: true,
      packageId: "popular",
      name: "Mellanpaket",
      amount: 36000,
      currency: "SEK",
    });
  });

  it("rapporterar det som betalades för en checkout från före prisändringen", async () => {
    getTransactionByStripeSession.mockResolvedValue({
      user_id: "user-1",
      description: "Köp: popular",
      amount: 99,
    });

    const response = await GET(
      new NextRequest("http://localhost/api/stripe/checkout?session_id=cs_old"),
    );
    await expect(response.json()).resolves.toMatchObject({
      credited: true,
      packageId: "popular",
      amount: 9900,
    });
  });

  it("rapporterar inget belopp när köpets credits inte stämmer med något paket", async () => {
    getTransactionByStripeSession.mockResolvedValue({
      user_id: "user-1",
      description: "Köp: popular",
      amount: 25,
    });

    const response = await GET(
      new NextRequest("http://localhost/api/stripe/checkout?session_id=cs_odd"),
    );
    await expect(response.json()).resolves.toEqual({
      success: true,
      credited: true,
      packageId: null,
      name: null,
      amount: null,
      currency: "SEK",
    });
  });

  it("nekas för en annan användares session", async () => {
    getTransactionByStripeSession.mockResolvedValue({
      user_id: "other-user",
      description: "Köp: popular",
    });

    const response = await GET(
      new NextRequest("http://localhost/api/stripe/checkout?session_id=cs_ok"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, credited: false });
  });
});
