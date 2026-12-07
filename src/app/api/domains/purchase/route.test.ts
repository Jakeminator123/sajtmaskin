import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getCurrentUser = vi.hoisted(() => vi.fn());
const resolveDomainOffer = vi.hoisted(() => vi.fn());
const resolveChatProjectContext = vi.hoisted(() => vi.fn());
const getDomainOrderById = vi.hoisted(() => vi.fn());
const createPendingDomainOrder = vi.hoisted(() => vi.fn());
const getLiveDomainOrderForUser = vi.hoisted(() => vi.fn());
const replaceClosedPendingDomainOrder = vi.hoisted(() => vi.fn());
const AlreadyOrdered = vi.hoisted(() => class DomainAlreadyOrderedError extends Error {});
const attachStripeSession = vi.hoisted(() => vi.fn());
const releaseUnissuedDomainOrder = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
const retrieveSession = vi.hoisted(() => vi.fn());
const expireSession = vi.hoisted(() => vi.fn());
const stripeConstructorArgs = vi.hoisted((): unknown[][] => []);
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
  DomainAlreadyOrderedError: AlreadyOrdered,
  attachStripeSession,
  createPendingDomainOrder,
  getDomainOrderById,
  getLiveDomainOrderForUser,
  releaseUnissuedDomainOrder,
  replaceClosedPendingDomainOrder,
  PENDING_ORDER_TTL_MS: 60_000,
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    checkout = { sessions: { create: createSession, retrieve: retrieveSession, expire: expireSession } };
    constructor(...args: unknown[]) { stripeConstructorArgs.push(args); }
  },
}));

const { GET, POST, maxDuration } = await import("./route");
const { PURCHASE_STRIPE_MAX_CALLS, PURCHASE_STRIPE_TIMEOUT_MS } = await import("@/lib/domains/open-checkout");
const { encryptValue } = await import("@/lib/crypto/env-var-cipher");

/** The caller's own unpaid order, with the Checkout it was given. */
function startedOrder(change: Record<string, unknown> = {}) {
  return { id: "order0", user_id: "user_1", project_id: "project1", chat_id: "chat_1", domain: "exempel.se",
    registrar: "loopia", status: "pending_payment", price_ore: 20000, renewal_price_ore: 30000, currency: "SEK",
    registrant_encrypted: encryptValue(JSON.stringify(holder)), stripe_session_id: "cs_0",
    expires_at: new Date(Date.now() + 600_000), ...change };
}
const openSession = { id: "cs_0", mode: "payment", status: "open", payment_status: "unpaid",
  url: "https://checkout.stripe.test/cs_0", amount_total: 20000, currency: "sek",
  metadata: { kind: "domain_purchase", domainOrderId: "order0", userId: "user_1", domain: "exempel.se" } };
const closedSession = { ...openSession, status: "expired", url: null };
const paidSession = { ...openSession, status: "complete", payment_status: "paid", url: null, payment_intent: "pi_0" };

/** The insert lost to a live order; `order` is what the caller's own lookup finds. */
function nameHeldBy(order: Record<string, unknown> | null) {
  createPendingDomainOrder.mockRejectedValue(new AlreadyOrdered("exempel.se"));
  getLiveDomainOrderForUser.mockResolvedValue(order);
}

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/domains/purchase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  vi.resetAllMocks();
  getCurrentUser.mockResolvedValue({ id: "user_1", provider: "email" });
  resolveChatProjectContext.mockResolvedValue({ ok: true, appProjectId: "project1", vercelProjectId: null });
  resolveDomainOffer.mockResolvedValue({ purchasable: true, fulfilmentRegistrar: "loopia", quote: { binding: true, customerSek: 200, wholesaleSek: 100, renewalSek: 300 } });
  createPendingDomainOrder.mockResolvedValue({ id: "order1", expires_at: new Date(Date.now() + 2700000) });
  createSession.mockResolvedValue({ id: "cs_1", url: "https://checkout.stripe.test/fixture" });
  getProjectByIdForOwner.mockResolvedValue({ id: "project1" });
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

describe("POST /api/domains/purchase when the name is already held", () => {
  it("hands the same customer with the same terms the same open payment page", async () => {
    nameHeldBy(startedOrder());
    retrieveSession.mockResolvedValue(openSession);
    const response = await POST(request(checkout));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resumed: true, orderId: "order0", url: openSession.url });
    expect(retrieveSession).toHaveBeenCalledWith("cs_0");
    expect(createSession).not.toHaveBeenCalled();
    expect(expireSession).not.toHaveBeenCalled();
    expect(replaceClosedPendingDomainOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["changed holder details", { registrant: { ...holder, street: "Nyvägen 2" } }, "project1"],
    ["another project of the same account", {}, "project2"],
  ])("closes the old Checkout with Stripe before replacing the order (%s)", async (_label, change, projectId) => {
    resolveChatProjectContext.mockResolvedValue({ ok: true, appProjectId: projectId, vercelProjectId: null });
    nameHeldBy(startedOrder());
    retrieveSession.mockResolvedValue(openSession);
    expireSession.mockResolvedValue(closedSession);
    replaceClosedPendingDomainOrder.mockResolvedValue({ id: "order2", expires_at: new Date(Date.now() + 2700000) });
    createSession.mockResolvedValue({ id: "cs_2", url: "https://checkout.stripe.test/cs_2" });
    const response = await POST(request({ ...checkout, ...change }));
    expect(response.status).toBe(200);
    expect((await response.json()).url).toBe("https://checkout.stripe.test/cs_2");
    expect(expireSession).toHaveBeenCalledWith("cs_0");
    expect(replaceClosedPendingDomainOrder).toHaveBeenCalledWith(
      { orderId: "order0", userId: "user_1", sessionId: "cs_0" },
      expect.objectContaining({ domain: "exempel.se", projectId, priceOre: 20000 }),
    );
    // The reservation is replaced only after Stripe answered that the page is closed.
    expect(expireSession.mock.invocationCallOrder[0]).toBeLessThan(replaceClosedPendingDomainOrder.mock.invocationCallOrder[0]);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.mock.calls[0][0].metadata.domainOrderId).toBe("order2");
  });

  it("replaces an order whose payment page Stripe already closed, without expiring it again", async () => {
    nameHeldBy(startedOrder({ expires_at: new Date(Date.now() - 1000) }));
    retrieveSession.mockResolvedValue(closedSession);
    replaceClosedPendingDomainOrder.mockResolvedValue({ id: "order2", expires_at: new Date(Date.now() + 2700000) });
    const response = await POST(request(checkout));
    expect(response.status).toBe(200);
    expect(expireSession).not.toHaveBeenCalled();
    expect(replaceClosedPendingDomainOrder).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it("starts a new purchase as before when an expired reservation has been released", async () => {
    const response = await POST(request(checkout));
    expect(response.status).toBe(200);
    expect(getLiveDomainOrderForUser).not.toHaveBeenCalled();
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the same terms", checkout, () => retrieveSession.mockResolvedValue(paidSession)],
    ["changed details paid a moment before the expire", { ...checkout, registrant: { ...holder, city: "Annanstad" } }, () => {
      retrieveSession.mockResolvedValueOnce(openSession).mockResolvedValueOnce(paidSession);
      expireSession.mockRejectedValue(new Error("This Checkout Session is not in an expireable state"));
    }],
  ])("reports a payment that went through and creates nothing new (%s)", async (_label, body, arrange) => {
    nameHeldBy(startedOrder());
    arrange();
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "already_paid", orderId: "order0" });
    expect(replaceClosedPendingDomainOrder).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("reports a paid order that the webhook already moved on", async () => {
    nameHeldBy(startedOrder({ status: "registering" }));
    const response = await POST(request(checkout));
    expect(await response.json()).toMatchObject({ outcome: "already_paid", orderId: "order0" });
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["Stripe cannot be read", { ...checkout, registrant: { ...holder, city: "Annanstad" } }, () => retrieveSession.mockRejectedValue(new Error("timeout"))],
    ["the expire fails and the page is still open", { ...checkout, registrant: { ...holder, city: "Annanstad" } }, () => {
      retrieveSession.mockResolvedValue(openSession);
      expireSession.mockRejectedValue(new Error("timeout"));
    }],
    ["the expire fails and Stripe cannot be read again", { ...checkout, registrant: { ...holder, city: "Annanstad" } }, () => {
      retrieveSession.mockResolvedValueOnce(openSession).mockRejectedValueOnce(new Error("timeout"));
      expireSession.mockRejectedValue(new Error("timeout"));
    }],
    ["Stripe answers for another order", checkout, () => retrieveSession.mockResolvedValue({ ...openSession, metadata: { ...openSession.metadata, domainOrderId: "other" } })],
  ])("leaves the old order untouched when %s", async (_label, body, arrange) => {
    nameHeldBy(startedOrder());
    arrange();
    const response = await POST(request(body));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: "checkout_unavailable" });
    expect(replaceClosedPendingDomainOrder).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["the name is held by another customer", null, null],
    ["the order's project is no longer the caller's", startedOrder(), null],
  ])("says only that the name is taken when %s", async (_label, order, project) => {
    nameHeldBy(order);
    getProjectByIdForOwner.mockResolvedValue(project);
    const response = await POST(request(checkout));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Domänen håller redan på att köpas. Försök igen om en stund.", reason: "already_ordered" });
    // The lookup is scoped to the caller, so another customer's order is never read.
    expect(getLiveDomainOrderForUser).toHaveBeenCalledWith("exempel.se", "user_1");
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("does not open a second payment page while the first is still being created", async () => {
    nameHeldBy(startedOrder({ stripe_session_id: null }));
    const response = await POST(request({ ...checkout, registrant: { ...holder, city: "Annanstad" } }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "checkout_pending" });
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(expireSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("creates no Checkout when a concurrent replacement already took the name", async () => {
    nameHeldBy(startedOrder());
    retrieveSession.mockResolvedValue(closedSession);
    replaceClosedPendingDomainOrder.mockRejectedValue(new AlreadyOrdered("exempel.se"));
    const response = await POST(request(checkout));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "checkout_pending" });
    expect(createSession).not.toHaveBeenCalled();
  });

  it("gives two simultaneous requests with the same terms the same payment page", async () => {
    nameHeldBy(startedOrder());
    retrieveSession.mockResolvedValue(openSession);
    const answers = await Promise.all([POST(request(checkout)), POST(request(checkout))]);
    const urls = await Promise.all(answers.map(async (answer) => (await answer.json()).url));
    expect(urls).toEqual([openSession.url, openSession.url]);
    expect(createSession).not.toHaveBeenCalled();
    expect(expireSession).not.toHaveBeenCalled();
  });
});

describe("POST /api/domains/purchase when Stripe is slow or failing", () => {
  it("gives every Stripe call a deadline and no retries, so the longest path fits the route", () => {
    expect(stripeConstructorArgs[0]).toEqual(["sk_live_fixture", { timeout: 4_000, maxNetworkRetries: 0 }]);
    expect(PURCHASE_STRIPE_TIMEOUT_MS).toBe(4_000);
    // Read, close, read again, create: four calls, with at least 4 s left for
    // the database and the route's own answer.
    expect(PURCHASE_STRIPE_MAX_CALLS).toBe(4);
    expect(PURCHASE_STRIPE_MAX_CALLS * PURCHASE_STRIPE_TIMEOUT_MS + 4_000).toBeLessThanOrEqual(maxDuration * 1000);
  });

  it("releases a reservation whose payment page failed, so the same customer can retry at once", async () => {
    // A small stand-in for the live-domain index: one live order per name.
    let live: { id: string; session: string | null } | null = null;
    let reserved = 0;
    createPendingDomainOrder.mockImplementation(async () => {
      if (live) throw new AlreadyOrdered("exempel.se");
      live = { id: `order${++reserved}`, session: null };
      return { id: live.id, expires_at: new Date(Date.now() + 2700000) };
    });
    getLiveDomainOrderForUser.mockImplementation(async () =>
      live && startedOrder({ id: live.id, stripe_session_id: live.session }));
    releaseUnissuedDomainOrder.mockImplementation(async (id: string, userId: string) => {
      if (!live || live.id !== id || live.session || userId !== "user_1") return false;
      live = null;
      return true;
    });
    attachStripeSession.mockImplementation(async (id: string, session: string) => {
      if (live?.id === id) live.session = session;
    });
    createSession.mockRejectedValueOnce(new Error("Request timed out"))
      .mockResolvedValueOnce({ id: "cs_2", url: "https://checkout.stripe.test/cs_2" });

    const failed = await POST(request(checkout));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "Kunde inte starta betalningen. Försök igen." });
    expect(releaseUnissuedDomainOrder).toHaveBeenCalledWith("order1", "user_1");

    const retried = await POST(request(checkout));
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ orderId: "order2", url: "https://checkout.stripe.test/cs_2" });
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(createSession.mock.calls[1][0].metadata.domainOrderId).toBe("order2");
  });

  it.each([
    ["the session cannot be attached", () => attachStripeSession.mockRejectedValue(new Error("Checkout reservation is no longer available"))],
    ["Stripe does not answer", () => createSession.mockRejectedValue(new Error("Request timed out"))],
  ])("releases only the order this request reserved when %s", async (_label, arrange) => {
    arrange();
    const response = await POST(request(checkout));
    expect(response.status).toBe(502);
    expect(releaseUnissuedDomainOrder).toHaveBeenCalledExactlyOnceWith("order1", "user_1");
  });

  it("releases the replacement order when its payment page fails", async () => {
    nameHeldBy(startedOrder());
    retrieveSession.mockResolvedValue(closedSession);
    replaceClosedPendingDomainOrder.mockResolvedValue({ id: "order2", expires_at: new Date(Date.now() + 2700000) });
    createSession.mockRejectedValue(new Error("Request timed out"));
    const response = await POST(request(checkout));
    expect(response.status).toBe(502);
    expect(releaseUnissuedDomainOrder).toHaveBeenCalledExactlyOnceWith("order2", "user_1");
  });

  it("answers as before and logs the order when the release itself fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      createSession.mockRejectedValue(new Error("Request timed out"));
      releaseUnissuedDomainOrder.mockRejectedValue(new Error("connection terminated"));
      const response = await POST(request(checkout));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "Kunde inte starta betalningen. Försök igen." });
      expect(log).toHaveBeenCalledWith("[domains/purchase] Could not release order", "order1");
    } finally {
      log.mockRestore();
    }
  });
});

describe("POST /api/domains/purchase { resumeOrderId }", () => {
  it("returns the open payment page of the caller's own order without touching it", async () => {
    getDomainOrderById.mockResolvedValue(startedOrder());
    retrieveSession.mockResolvedValue(openSession);
    const response = await POST(request({ resumeOrderId: "order0" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resumed: true, url: openSession.url });
    expect(getDomainOrderById).toHaveBeenCalledWith("order0", "user_1");
    expect(getProjectByIdForOwner).toHaveBeenCalledWith("project1", { userId: "user_1" });
    expect(createPendingDomainOrder).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(expireSession).not.toHaveBeenCalled();
  });

  it.each([
    [closedSession, 409, { reason: "checkout_closed" }],
    [paidSession, 200, { outcome: "already_paid", orderId: "order0" }],
  ])("explains a payment page that cannot be continued", async (session, status, body) => {
    getDomainOrderById.mockResolvedValue(startedOrder());
    retrieveSession.mockResolvedValue(session);
    const response = await POST(request({ resumeOrderId: "order0" }));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject(body);
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["another customer's order", null, { id: "project1" }],
    ["an order in a project the caller no longer owns", startedOrder(), null],
  ])("reveals nothing about %s", async (_label, order, project) => {
    getDomainOrderById.mockResolvedValue(order);
    getProjectByIdForOwner.mockResolvedValue(project);
    const response = await POST(request({ resumeOrderId: "order0" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Ordern hittades inte." });
    expect(retrieveSession).not.toHaveBeenCalled();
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
