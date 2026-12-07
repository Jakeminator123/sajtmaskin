import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getCurrentUser = vi.hoisted(() => vi.fn());
const resolveDomainOffer = vi.hoisted(() => vi.fn());
const resolveChatProjectContext = vi.hoisted(() => vi.fn());
const getDomainOrderById = vi.hoisted(() => vi.fn());
const createPendingDomainOrder = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
const holder = { firstname: "Test", lastname: "Person", company: "", orgno: "000000-0000",
  street: "Testvägen 1", zip: "12345", city: "Teststad", email: "holder@example.test", phone: "070-0000000", acceptedTerms: true };
const checkout = { domain: "exempel.se", chatId: "chat_1", registrant: holder, priceSek: 200, renewalSek: 300 };

const getProjectByIdForOwner = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/config", () => ({
  FEATURES: { useDomainPurchase: true },
  SECRETS: { stripeSecretKey: "sk_live_fixture", envVarEncryptionKey: "fixture" },
  URLS: { baseUrl: "http://localhost" },
}));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));
vi.mock("@/lib/domains/customer-domain-flow", () => ({ customerDomainWritesEnabled: () => true }));
vi.mock("@/lib/domains/registrar", () => ({ resolveDomainOffer }));
vi.mock("@/lib/domains/resolve-vercel-project", () => ({ resolveChatProjectContext }));
vi.mock("@/lib/db/services/domain-orders", () => ({
  DomainAlreadyOrderedError: class DomainAlreadyOrderedError extends Error {},
  attachStripeSession: vi.fn(),
  createPendingDomainOrder,
  getDomainOrderById,
  PENDING_ORDER_TTL_MS: 60_000,
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    checkout = { sessions: { create: createSession } };
  },
}));

const { GET, POST } = await import("./route");

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/domains/purchase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: "user_1", provider: "email" });
  resolveChatProjectContext.mockResolvedValue({ ok: true, appProjectId: "project1", vercelProjectId: null });
  resolveDomainOffer.mockResolvedValue({ purchasable: true, fulfilmentRegistrar: "loopia", quote: { binding: true, customerSek: 200, wholesaleSek: 100, renewalSek: 300 } });
  createPendingDomainOrder.mockResolvedValue({ id: "order1", expires_at: new Date(Date.now() + 2700000) });
  createSession.mockResolvedValue({ id: "cs_1", url: "https://checkout.stripe.test/fixture" });
});

describe("POST /api/domains/purchase", () => {
  it("reserves the exact price, encrypts the holder, and returns to the project that initiated payment", async () => {
    const response = await POST(request(checkout));
    expect(response.status).toBe(200);
    const data = createPendingDomainOrder.mock.calls[0][0];
    expect(data).toMatchObject({ userId: "user_1", projectId: "project1", priceOre: 20000,
      holder: { renewalOre: 30000, encrypted: expect.stringMatching(/^enc:/) } });
    const { decryptValue } = await import("@/lib/crypto/env-var-cipher");
    expect(JSON.parse(decryptValue(data.holder.encrypted))).toEqual(holder);
    const session = createSession.mock.calls[0][0];
    expect(session.line_items[0].price_data.unit_amount).toBe(data.priceOre);
    expect(JSON.stringify(session)).not.toContain(holder.orgno);
    const url = new URL(session.success_url);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ chatId: "chat_1", project: "project1", domainOrder: "order1", domainPurchase: "success" });
  });

  it.each([{ priceSek: 199 }, { renewalSek: 250 }, { registrant: { ...holder, acceptedTerms: false } },
    { registrant: { ...holder, orgno: "" } },
    // The server never rewrites a personnummer: a + or twelve digits are refused, not turned into NNNNNN-NNNN.
    { registrant: { ...holder, orgno: "260101+0000" } }, { registrant: { ...holder, orgno: "19160101-0000" } },
  ])("rejects a changed price or incomplete holder %j", async (change) => {
    const response = await POST(request({ ...checkout, ...change }));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(createPendingDomainOrder).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([
    "good.-bad.com",
    "good.bad-.com",
    `${"a".repeat(64)}.com`,
    "example.com:443",
  ])("rejects an invalid domain before purchase work: %s", async (domain) => {
    const response = await POST(request({ domain, chatId: "chat_1" }));

    expect(response.status).toBe(400);
    expect(resolveChatProjectContext).not.toHaveBeenCalled();
    expect(resolveDomainOffer).not.toHaveBeenCalled();
  });

  it("rejects a non-string chat id before project resolution", async () => {
    const response = await POST(request({ domain: "example.com", chatId: 42 }));

    expect(response.status).toBe(400);
    expect(resolveChatProjectContext).not.toHaveBeenCalled();
    expect(resolveDomainOffer).not.toHaveBeenCalled();
  });

  it("rejects an oversized chat id before project resolution", async () => {
    const response = await POST(
      request({ domain: "example.com", chatId: "x".repeat(129) }),
    );

    expect(response.status).toBe(400);
    expect(resolveChatProjectContext).not.toHaveBeenCalled();
    expect(resolveDomainOffer).not.toHaveBeenCalled();
  });
});

describe("GET /api/domains/purchase", () => {
  it("only reads the customer's order and reports a disconnected project accurately", async () => {
    getDomainOrderById.mockResolvedValue({ id: "order1", domain: "exempel.se", project_id: "project1", status: "registered", domain_added_to_project: true, registrant_encrypted: "enc:sensitive" });
    getProjectByIdForOwner.mockResolvedValue(null);
    const response = await GET(new NextRequest("http://localhost/api/domains/purchase?orderId=order1"));
    const body = await response.json();
    expect(getDomainOrderById).toHaveBeenCalledWith("order1", "user_1");
    expect(body.order.linkedToProject).toBe(false);
    expect(JSON.stringify(body)).not.toContain("enc:sensitive");
  });
  it.each([
    [new Date(), "exempel.se", true], [new Date(), "annan.se", false], [null, "exempel.se", false],
  ])("reports whether the project is still waiting for DNS and HTTPS", async (next, selected, pending) => {
    getDomainOrderById.mockResolvedValue({ id: "order1", domain: "exempel.se", project_id: "project1",
      status: "registered", domain_added_to_project: false, reconcile_after: next });
    getProjectByIdForOwner.mockResolvedValue({ vercel_project_id: "vc", custom_domain: selected });
    const response = await GET(new NextRequest("http://localhost/api/domains/purchase?orderId=order1"));
    expect((await response.json()).order).toMatchObject({ connectionPending: pending, linkedToProject: false });
  });
  it("rejects an oversized order id before database lookup", async () => {
    const response = await GET(
      new NextRequest(`http://localhost/api/domains/purchase?orderId=${"x".repeat(129)}`),
    );

    expect(response.status).toBe(400);
    expect(getDomainOrderById).not.toHaveBeenCalled();
  });
});
