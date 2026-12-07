import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveDomainOffer = vi.hoisted(() => vi.fn());
const resolvePricingSettings = vi.hoisted(() => vi.fn());
const lookupWhois = vi.hoisted(() => vi.fn());
const summarizeWhois = vi.hoisted(() => vi.fn());

vi.mock("@/lib/domains/registrar", () => ({ resolveDomainOffer }));
vi.mock("@/lib/db/services/pricing-settings", () => ({ resolvePricingSettings }));
vi.mock("@/lib/domains/rdap-client", () => ({
  lookupWhois,
  summarizeWhois,
}));
vi.mock("@/lib/vercel/vercel-client", () => ({ isVercelConfigured: vi.fn(() => false) }));
vi.mock("@/lib/loopia/loopia-client", () => ({ isLoopiaConfigured: vi.fn(() => false) }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

const { POST } = await import("./route");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/domains/check", () => {
  it.each([null, [], { query: 42 }])("rejects an invalid payload before provider work: %j", async (body) => {
    const response = await POST(
      new NextRequest("http://localhost/api/domains/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

    expect(response.status).toBe(400);
    expect(resolvePricingSettings).not.toHaveBeenCalled();
    expect(resolveDomainOffer).not.toHaveBeenCalled();
    expect(lookupWhois).not.toHaveBeenCalled();
  });

  it.each(["bad domain", "-invalid", "x".repeat(254)])(
    "rejects an invalid domain query before provider work: %s",
    async (query) => {
      const response = await POST(
        new NextRequest("http://localhost/api/domains/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query }),
        }),
      );

      expect(response.status).toBe(400);
      expect(resolvePricingSettings).not.toHaveBeenCalled();
      expect(resolveDomainOffer).not.toHaveBeenCalled();
      expect(lookupWhois).not.toHaveBeenCalled();
    },
  );

  function offer(overrides: Record<string, unknown>) {
    return {
      domain: "upptaget.se",
      tld: "se",
      available: true,
      availabilitySource: "dns",
      quote: { customerSek: 149, currency: "SEK", binding: false, renewalSek: null },
      purchasable: false,
      purchaseBlockedReason: "no_binding_price",
      fulfilmentRegistrar: null,
      ...overrides,
    };
  }

  async function check(domain: string) {
    const response = await POST(
      new NextRequest("http://localhost/api/domains/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: domain }),
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()).results[0];
  }

  it("låter registrets besked vinna över en DNS-ledtråd: ett registrerat namn visas aldrig som ledigt", async () => {
    resolvePricingSettings.mockResolvedValue({ domain: {} });
    resolveDomainOffer.mockResolvedValue(offer({}));
    lookupWhois.mockResolvedValue({});
    summarizeWhois.mockReturnValue({ registered: true });

    const result = await check("upptaget.se");

    expect(result).toMatchObject({
      available: false,
      provider: "dns",
      purchasable: false,
      purchaseBlockedReason: "not_available",
      purchaseUrl: null,
      whois: { registered: true },
    });
  });

  it("behåller DNS-ledtråden och den externa köpvägen när registret inte känner namnet", async () => {
    resolvePricingSettings.mockResolvedValue({ domain: {} });
    resolveDomainOffer.mockResolvedValue(offer({}));
    lookupWhois.mockResolvedValue({});
    summarizeWhois.mockReturnValue({ registered: false });

    const result = await check("upptaget.se");

    expect(result.available).toBe(true);
    expect(result.purchaseUrl).toContain("upptaget.se");
    expect(result.purchaseBlockedReason).toBe("no_binding_price");
  });

  it("rör inte en registrars eget besked om lediga namn", async () => {
    resolvePricingSettings.mockResolvedValue({ domain: {} });
    resolveDomainOffer.mockResolvedValue(
      offer({
        availabilitySource: "loopia",
        purchasable: true,
        purchaseBlockedReason: null,
        fulfilmentRegistrar: "loopia",
        quote: { customerSek: 149, currency: "SEK", binding: true, renewalSek: 149 },
      }),
    );
    lookupWhois.mockResolvedValue({});
    summarizeWhois.mockReturnValue({ registered: true });

    const result = await check("upptaget.se");

    expect(result).toMatchObject({ available: true, provider: "loopia", purchasable: true });
  });

  it("does not expose pricing or provider failures", async () => {
    resolvePricingSettings.mockRejectedValue(new Error("postgres://secret-host"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const response = await POST(
        new NextRequest("http://localhost/api/domains/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "example.com" }),
        }),
      );

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "Domain check failed" });
    } finally {
      error.mockRestore();
    }
  });
});
