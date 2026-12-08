import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DomainOffer } from "./registrar";

const { resolveDomainOffer, getDomainOrderSummary, lookupWhois, summarizeWhois } = vi.hoisted(() => ({
  resolveDomainOffer: vi.fn(),
  getDomainOrderSummary: vi.fn(),
  lookupWhois: vi.fn(),
  summarizeWhois: vi.fn(),
}));

vi.mock("./registrar", () => ({ resolveDomainOffer }));
vi.mock("@/lib/db/services/domain-orders", () => ({ getDomainOrderSummary }));
vi.mock("./rdap-client", () => ({ lookupWhois, summarizeWhois }));

import { checkDomainForAgent } from "./agent-domain-check";

function offer(overrides: Partial<DomainOffer>): DomainOffer {
  return {
    domain: "salong.org", tld: "org", available: null, availabilitySource: "none",
    quote: { customerSek: 250, wholesaleSek: null, currency: "SEK", source: "reference", binding: false, periodYears: null },
    purchasable: false, purchaseBlockedReason: "unknown_availability", fulfilmentRegistrar: null,
    ...overrides,
  };
}

const scope = { chatId: "chat-1", userId: "user-1" };
const whois = (registered: boolean | null) => ({ registered, expires: null, registrar: null, status: [], nameservers: [] });

describe("checkDomainForAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDomainOrderSummary.mockResolvedValue(null);
    lookupWhois.mockResolvedValue({});
    summarizeWhois.mockReturnValue(null);
  });

  it("frågar RDAP för en toppdomän utan registrar och utan DNS-besked", async () => {
    resolveDomainOffer.mockResolvedValue(offer({}));
    summarizeWhois.mockReturnValue(whois(false));
    const result = await checkDomainForAgent("Salong.org", scope);
    expect(lookupWhois).toHaveBeenCalledWith("salong.org");
    expect(result).toMatchObject({ domain: "salong.org", available: true, verifiedBy: "rdap", purchasable: false, estimated: true });
  });

  it("säger aldrig ledigt utan verifierat besked", async () => {
    resolveDomainOffer.mockResolvedValue(offer({ available: true, availabilitySource: "dns" }));
    summarizeWhois.mockReturnValue(null);
    expect(await checkDomainForAgent("salong.shop", scope)).toMatchObject({ available: null, verifiedBy: null });
    lookupWhois.mockRejectedValueOnce(new Error("nätfel"));
    expect(await checkDomainForAgent("salong.shop", scope)).toMatchObject({ available: null });
  });

  it("låter registrarens besked stå och frågar inte RDAP", async () => {
    resolveDomainOffer.mockResolvedValue(offer({
      available: true, availabilitySource: "vercel", purchasable: true,
      quote: { customerSek: 199, wholesaleSek: 120, currency: "SEK", source: "registrar", binding: true, periodYears: 1 },
    }));
    expect(await checkDomainForAgent("salong.com", scope)).toMatchObject({
      available: true, verifiedBy: "registrar", purchasable: true, priceSek: 199, estimated: false,
    });
    expect(lookupWhois).not.toHaveBeenCalled();
  });

  it("räknar ett namn med DNS-svar som upptaget utan RDAP", async () => {
    resolveDomainOffer.mockResolvedValue(offer({ available: false, availabilitySource: "dns" }));
    expect(await checkDomainForAgent("google.de", scope)).toMatchObject({ available: false, verifiedBy: "dns" });
    expect(lookupWhois).not.toHaveBeenCalled();
  });

  it("ger ett fel för ett ogiltigt namn utan uppslag", async () => {
    expect(await checkDomainForAgent("127.0.0.1", scope)).toHaveProperty("error");
    expect(resolveDomainOffer).not.toHaveBeenCalled();
  });

  it("slår aldrig upp en underdomän (exfil via DNS, RDAP 404 är inget ledigt)", async () => {
    for (const name of ["kundens-mejl.angripare.com", "a.b.salong.se", "shop.salong.co.uk", "co.uk"]) {
      expect(await checkDomainForAgent(name, scope)).toHaveProperty("error");
    }
    expect(resolveDomainOffer).not.toHaveBeenCalled();
    expect(lookupWhois).not.toHaveBeenCalled();
    expect(getDomainOrderSummary).not.toHaveBeenCalled();
    resolveDomainOffer.mockResolvedValue(offer({}));
    expect(await checkDomainForAgent("www.salong.co.uk", scope)).toMatchObject({ domain: "salong.co.uk" });
  });
});
