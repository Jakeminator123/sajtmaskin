/**
 * Stripe webhook — the domain-purchase branch.
 *
 * Two failures this guards against, both of which cost real money:
 *
 *   1. A domain session falling through to the credits branch. The two flows
 *      share one endpoint and one event type, and the credits branch decides
 *      "is this new?" by looking for a transaction row — which a domain order
 *      never creates. Without the metadata check it would look new forever and
 *      try to grant diamonds for a domain purchase.
 *   2. A redelivered event fulfilling twice. Stripe retries for hours; the
 *      conditional `pending_payment → paid` update is what makes the second
 *      delivery a no-op instead of a second registrar order.
 */

import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  markPaidResult: { outcome: "paid", order: { id: "ord_1", domain: "x.com" } } as Record<
    string,
    unknown
  >,
  constructEventError: null as Error | null,
};

const calls = {
  fulfil: vi.fn<() => Promise<{ status: string; reason?: string }>>(async () => ({
    status: "registered",
  })),
  reconcile: vi.fn(async () => ({ status: "registering" })),
  markPaid: vi.fn(async () => state.markPaidResult),
  markExpired: vi.fn(async () => undefined),
  refundOrder: vi.fn(async () => true),
  refundCreate: vi.fn(async () => ({ id: "re_1", status: "succeeded" })),
  claimRegistration: vi.fn(async () => false),
  markRegistrationFailed: vi.fn(async () => undefined),
  register: vi.fn(async () => ({ registrarOrderId: "reg_1" })),
  createTransaction: vi.fn(async () => ({})),
  getTransactionByStripeSession: vi.fn(async () => null),
  getUserById: vi.fn(async () => ({ id: "usr_1", email: "a@b.c" })),
};

let constructedEvent: unknown = null;

vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = {
      constructEvent: () => {
        if (state.constructEventError) throw state.constructEventError;
        return constructedEvent;
      },
    };
    refunds = {
      create: (...args: unknown[]) => calls.refundCreate(...(args as [])),
    };
    static errors = { StripeError: class extends Error {} };
  },
}));

vi.mock("@/lib/config", () => ({
  SECRETS: { stripeSecretKey: "sk_test_x", stripeWebhookSecret: "whsec_x" },
}));

vi.mock("@/lib/db/services/transactions", () => ({
  createTransaction: (...args: unknown[]) => calls.createTransaction(...(args as [])),
  getTransactionByStripeSession: (...args: unknown[]) =>
    calls.getTransactionByStripeSession(...(args as [])),
}));

vi.mock("@/lib/db/services/users", () => ({
  getUserById: (...args: unknown[]) => calls.getUserById(...(args as [])),
}));

vi.mock("@/lib/domains/fulfilment", () => ({
  reconcileRegistration: () => calls.reconcile(),
  fulfilDomainOrder: (...args: unknown[]) => calls.fulfil(...(args as [])),
  refundDomainOrder: (...args: unknown[]) => calls.refundOrder(...(args as [])),
}));

vi.mock("@/lib/db/services/domain-orders", () => ({
  getDomainOrderById: async () => ({ user_id: "usr_1", domain: "x.com", currency: "SEK", price_ore: 20000 }),
  markDomainOrderPaid: (...args: unknown[]) => calls.markPaid(...(args as [])),
  markDomainOrderExpired: (...args: unknown[]) => calls.markExpired(...(args as [])),
  claimDomainOrderForRegistration: () => calls.claimRegistration(),
  markDomainOrderRegistrationFailed: () => calls.markRegistrationFailed(),
  markDomainOrderRefunded: vi.fn(),
  markDomainOrderRegistered: vi.fn(),
  setDomainAddedToProject: vi.fn(),
}));

vi.mock("@/lib/db/services/pricing-settings", () => ({
  resolvePricingSettings: async () => ({ domain: { markup: 2, usdToSek: 11 } }),
}));

vi.mock("@/lib/vercel/vercel-client", () => ({
  isVercelConfigured: () => false,
  addDomainToProject: vi.fn(),
}));

vi.mock("@/lib/domains/registrar", () => ({
  tldOf: () => "com",
  providersForTld: () => [{
    id: "vercel", canRegister: () => true,
    getQuote: async () => ({ available: null, quote: { binding: true, wholesaleSek: 100 } }),
    register: () => calls.register(),
  }],
}));

const { POST } = await import("./route");

function webhookRequest(): Request {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": "t=1,v1=deadbeef" },
  });
}

function unsignedWebhookRequest(): Request {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    body: "{}",
  });
}

function domainSessionEvent(type: string, sessionId = "cs_domain_1") {
  return {
    id: "evt_1",
    type,
    data: {
      object: {
        id: sessionId,
        mode: "payment", livemode: true, payment_status: type === "checkout.session.expired" ? "unpaid" : "paid", currency: "sek", amount_total: 20000,
        payment_intent: "pi_1",
        metadata: { kind: "domain_purchase", domainOrderId: "ord_1", userId: "usr_1", domain: "x.com" },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.constructEventError = null;
  state.markPaidResult = { outcome: "paid", order: { id: "ord_1", domain: "x.com" } };
  calls.markPaid.mockImplementation(async () => state.markPaidResult);
  calls.fulfil.mockImplementation(async () => ({ status: "registered" }));
  calls.refundOrder.mockImplementation(async () => true);
  calls.refundCreate.mockImplementation(async () => ({ id: "re_1", status: "succeeded" }));
});

function expectNoCheckoutDispatch(): void {
  expect(calls.getTransactionByStripeSession).not.toHaveBeenCalled();
  expect(calls.createTransaction).not.toHaveBeenCalled();
  expect(calls.getUserById).not.toHaveBeenCalled();
  expect(calls.markPaid).not.toHaveBeenCalled();
  expect(calls.fulfil).not.toHaveBeenCalled();
  expect(calls.refundOrder).not.toHaveBeenCalled();
  expect(calls.refundCreate).not.toHaveBeenCalled();
  expect(calls.markExpired).not.toHaveBeenCalled();
}

describe("stripe webhook — checkout dispatch boundary", () => {
  it.each([
    ["subscription without kind", "subscription", null],
    ["subscription domain purchase", "subscription", { kind: "domain_purchase" }],
    ["subscription site subscription", "subscription", { kind: "site_subscription" }],
    ["subscription unknown kind", "subscription", { kind: "future_kind" }],
    ["payment site subscription", "payment", { kind: "site_subscription" }],
    ["setup domain purchase", "setup", { kind: "domain_purchase" }],
    ["setup site subscription", "setup", { kind: "site_subscription" }],
    ["payment unknown kind", "payment", { kind: "other_purchase" }],
    ["payment empty kind", "payment", { kind: "" }],
    ["payment whitespace kind", "payment", { kind: "   " }],
    ["missing mode", undefined, null],
    ["unknown mode", "future_mode", null],
    ["payment null kind", "payment", { kind: null }],
    ["payment numeric kind", "payment", { kind: 42 }],
    ["payment object kind", "payment", { kind: { nested: true } }],
    ["payment array metadata", "payment", ["kind", "domain_purchase"]],
    ["payment string metadata", "payment", "domain_purchase"],
  ])("fails closed for %s before any mutation lane", async (_label, mode, metadata) => {
    constructedEvent = {
      id: "evt_fenced",
      type: "checkout.session.completed",
      data: { object: { id: "cs_fenced", mode, metadata } },
    };

    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toEqual({ error: "checkout_contract_not_activated" });
    expectNoCheckoutDispatch();
  });

  it.each([
    ["null metadata", null],
    ["missing kind", {}],
    ["unknown kind", { kind: "future_kind" }],
    ["empty kind", { kind: "" }],
    ["whitespace kind", { kind: "   " }],
  ])("ignores setup mode with %s", async (_label, metadata) => {
    constructedEvent = {
      id: "evt_setup",
      type: "checkout.session.completed",
      data: { object: { id: "cs_setup", mode: "setup", metadata } },
    };

    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ received: true, ignored: "unsupported_mode" });
    expectNoCheckoutDispatch();
  });

  it("verifies the signature before dispatching", async () => {
    constructedEvent = {
      id: "evt_unsigned",
      type: "checkout.session.completed",
      data: { object: { id: "cs_unsigned", mode: "payment", metadata: null } },
    };

    const missingSignature = await POST(unsignedWebhookRequest() as never);
    expect(missingSignature.status).toBe(400);
    expectNoCheckoutDispatch();

    state.constructEventError = new Error("bad signature");
    const invalidSignature = await POST(webhookRequest() as never);
    expect(invalidSignature.status).toBe(400);
    expectNoCheckoutDispatch();
  });

  it("rejects an oversized body before signature verification", async () => {
    const res = await POST(
      new Request("http://localhost/api/stripe/webhook", {
        method: "POST",
        body: "x",
        headers: {
          "content-length": "1048577",
          "stripe-signature": "t=1,v1=deadbeef",
        },
      }) as never,
    );

    expect(res.status).toBe(413);
    expectNoCheckoutDispatch();
  });
});

describe("stripe webhook — domain purchase", () => {
  it("does not acknowledge a concurrent delivery that loses the registration claim", async () => {
    const { fulfilDomainOrder } = await vi.importActual<typeof import("@/lib/domains/fulfilment")>("@/lib/domains/fulfilment");
    calls.claimRegistration.mockResolvedValueOnce(false);
    calls.fulfil.mockImplementationOnce(() => fulfilDomainOrder({ id: "ord_1", domain: "x.com" } as Parameters<typeof fulfilDomainOrder>[0]));
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const response = await POST(webhookRequest() as never);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "domain_order_unresolved" });
    expect(calls.claimRegistration).toHaveBeenCalledTimes(1);
    expect(calls.register).not.toHaveBeenCalled();
    expect(calls.refundCreate).not.toHaveBeenCalled();
  });

  it("polls an existing registration on redelivery without submitting or refunding it", async () => {
    state.markPaidResult = { outcome: "already_handled", order: { id: "ord_1", status: "registering" } };
    constructedEvent = domainSessionEvent("checkout.session.completed");
    expect((await POST(webhookRequest() as never)).status).toBe(503);
    expect(calls.reconcile).toHaveBeenCalledOnce();
    expect(calls.fulfil).not.toHaveBeenCalled();
    expect(calls.refundCreate).not.toHaveBeenCalled();
    state.markPaidResult = { outcome: "already_handled", order: { id: "ord_1", status: "registered" } };
    expect((await POST(webhookRequest() as never)).status).toBe(200);
  });

  it.each([{ livemode: false }, { payment_status: "unpaid" }, { amount_total: 1 }, { currency: "usd" }])(
    "does not dispatch a mismatched domain payment %j", async (change) => {
      const event = domainSessionEvent("checkout.session.completed");
      Object.assign(event.data.object, change);
      constructedEvent = event;
      await POST(webhookRequest() as never);
      expect(calls.fulfil).not.toHaveBeenCalled();
      expect(calls.markPaid).not.toHaveBeenCalled();
    });
  it.each([false, "throw"])("retries a late-payment refund on %s", async (failure) => {
    state.markPaidResult = { outcome: "domain_taken" };
    calls.refundOrder.mockImplementationOnce(async () => {
      if (failure === "throw") throw new Error("Stripe unavailable");
      return false;
    });
    constructedEvent = domainSessionEvent("checkout.session.completed");
    const response = await POST(webhookRequest() as never);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "domain_refund_pending" });
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("resumes a failed refund on redelivery without registering again", async () => {
    state.markPaidResult = { outcome: "already_handled", order: { id: "ord_1", status: "registration_failed",
      failure_reason: "refund_pending: domain_taken_before_late_payment", stripe_payment_intent: null } };
    constructedEvent = domainSessionEvent("checkout.session.completed");
    calls.refundOrder.mockResolvedValueOnce(false);
    expect((await POST(webhookRequest() as never)).status).toBe(500);
    const response = await POST(webhookRequest() as never);
    expect(response.status).toBe(200);
    expect((await response.json()).outcome).toBe("refunded");
    expect(calls.refundOrder).toHaveBeenLastCalledWith(
      { id: "ord_1", stripe_payment_intent: "pi_1" }, "retry_pending_refund");
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("never retries a post-registration manual case as a refund", async () => {
    state.markPaidResult = { outcome: "already_handled", order: { id: "ord_1", status: "registration_failed",
      failure_reason: "post_registration_failure: DB unavailable (refund failed: embedded error)" } };
    constructedEvent = domainSessionEvent("checkout.session.completed");
    expect((await POST(webhookRequest() as never)).status).toBe(200);
    expect(calls.refundOrder).not.toHaveBeenCalled();
  });

  it("retries an unmatched payment with the same Stripe idempotency key", async () => {
    state.markPaidResult = { outcome: "not_found" };
    constructedEvent = domainSessionEvent("checkout.session.completed");
    calls.refundCreate.mockRejectedValueOnce(new Error("network timeout"));
    expect((await POST(webhookRequest() as never)).status).toBe(500);
    expect((await POST(webhookRequest() as never)).status).toBe(200);
    expect(calls.refundCreate.mock.calls).toEqual([
      [{ payment_intent: "pi_1", reason: "requested_by_customer" }, { idempotencyKey: "domain-refund:pi_1" }],
      [{ payment_intent: "pi_1", reason: "requested_by_customer" }, { idempotencyKey: "domain-refund:pi_1" }],
    ]);
  });

  it("keeps a fulfilment compensation failure retryable", async () => {
    calls.fulfil.mockResolvedValueOnce({ status: "refund_pending" });
    constructedEvent = domainSessionEvent("checkout.session.completed");
    expect((await POST(webhookRequest() as never)).status).toBe(500);
  });
  it("fulfils a paid domain order and never touches the credits ledger", async () => {
    constructedEvent = domainSessionEvent("checkout.session.completed");
    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.outcome).toBe("registered");
    expect(calls.fulfil).toHaveBeenCalledTimes(1);
    expect(calls.createTransaction).not.toHaveBeenCalled();
    // Must branch BEFORE the credits idempotency lookup, which knows nothing
    // about domain orders.
    expect(calls.getTransactionByStripeSession).not.toHaveBeenCalled();
  });

  it("treats a redelivered event as already handled and does not fulfil twice", async () => {
    // Second delivery of a run that FINISHED: the conditional update matches
    // nothing and the row has moved past `paid`.
    state.markPaidResult = {
      outcome: "already_handled",
      order: { id: "ord_1", domain: "x.com", status: "registered" },
    };
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.alreadyHandled).toBe(true);
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("resumes fulfilment when the first delivery died after marking the order paid", async () => {
    // The dangerous shape: `already_handled` because the row is `paid`, but
    // nothing was ever registered. Answering 200 here would burn Stripe's
    // retry and leave the customer charged with no domain and no refund.
    // Safe to resume — `fulfilDomainOrder` claims `paid` → `registering`
    // atomically, so a true duplicate loses the claim before the registrar.
    state.markPaidResult = {
      outcome: "already_handled",
      order: { id: "ord_1", domain: "x.com", status: "paid" },
    };
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.outcome).toBe("registered");
    expect(calls.fulfil).toHaveBeenCalledTimes(1);
    expect(calls.fulfil).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ord_1", status: "paid" }),
    );
  });

  it("refunds instead of pocketing a payment for an order it cannot find", async () => {
    state.markPaidResult = { outcome: "not_found" };
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    const body = await res.json();

    // Retrying cannot conjure the order, but the customer WAS charged — the
    // money has to go back rather than sit unreconciled.
    expect(res.status).toBe(200);
    expect(body.outcome).toBe("refunded");
    expect(calls.refundCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_1" }),
      { idempotencyKey: "domain-refund:pi_1" },
    );
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("refunds a late payment whose name someone else already took", async () => {
    // The order lapsed, another customer bought the name, and the database
    // refused to revive it. Selling it twice is impossible; keeping the money
    // must be too.
    state.markPaidResult = { outcome: "domain_taken" };
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    const body = await res.json();
    expect(body.outcome).toBe("refunded");
    expect(calls.refundOrder).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ord_1", stripe_payment_intent: "pi_1" }),
      "domain_taken_before_late_payment",
    );
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("refunds a domain session that carries no order id", async () => {
    constructedEvent = {
      id: "evt_x",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_domain_x",
          mode: "payment", livemode: true, payment_status: "paid",
          payment_intent: "pi_x",
          metadata: { kind: "domain_purchase" },
        },
      },
    };
    const res = await POST(webhookRequest() as never);
    const body = await res.json();
    expect(body.outcome).toBe("refunded");
    expect(calls.refundCreate).toHaveBeenCalled();
  });

  it("marks the order paid keyed on the order id, not the session id", async () => {
    // Keying on the session id would miss an order whose session id never got
    // persisted — a payable session no lookup could match.
    constructedEvent = domainSessionEvent("checkout.session.completed");
    await POST(webhookRequest() as never);
    expect(calls.markPaid).toHaveBeenCalledWith("ord_1", "cs_domain_1", "pi_1");
  });

  it("asks Stripe to retry when the paid-marking itself failed", async () => {
    calls.markPaid.mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(500);
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("releases the reservation when the checkout window expires", async () => {
    constructedEvent = domainSessionEvent("checkout.session.expired", "cs_domain_2");
    const res = await POST(webhookRequest() as never);

    expect(res.status).toBe(200);
    expect(calls.markExpired).toHaveBeenCalledWith("ord_1", "cs_domain_2");
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  it("keeps an ambiguous dispatch retryable without refunding it", async () => {
    // The webhook must NOT try to refund on its own: only `fulfilDomainOrder`
    // knows whether the registrar was already called, and refunding after a
    // successful purchase would hand the domain over for free.
    calls.fulfil.mockImplementationOnce(async () => ({
      status: "needs_manual_handling",
      reason: "post_registration_failure",
    }));
    constructedEvent = domainSessionEvent("checkout.session.completed");

    const res = await POST(webhookRequest() as never);
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).toBe("domain_order_unresolved");
    expect(calls.refundCreate).not.toHaveBeenCalled();
  });

  it("still credits diamonds for an ordinary credits session", async () => {
    constructedEvent = creditSessionEvent();

    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(calls.createTransaction).toHaveBeenCalledExactlyOnceWith(
      "usr_1", "purchase", 400, "Köp: popular", "pi_2", "cs_credits_1",
    );
    expect(calls.fulfil).not.toHaveBeenCalled();
  });

  // En checkout som skapades före en prisändring betalades med det gamla
  // beloppet. Webhooken ger då de credits som stod i sessionen, aldrig
  // dagens paketstorlek för samma id.
  it("grants the credits frozen in the session, not today's package size", async () => {
    constructedEvent = creditSessionEvent({
      id: "cs_before_price_change", payment_intent: "pi_3", amount_total: 9900,
      metadata: { userId: "usr_1", packageId: "popular", diamonds: "99" },
    });

    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(calls.createTransaction).toHaveBeenCalledExactlyOnceWith(
      "usr_1",
      "purchase",
      99,
      "Köp: popular",
      "pi_3",
      "cs_before_price_change",
    );
  });
});

/** A credits checkout exactly as `/api/stripe/checkout` creates it (Mellanpaket). */
function creditSessionEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_2",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_credits_1",
        mode: "payment",
        livemode: true,
        payment_status: "paid",
        currency: "sek",
        amount_total: 36000,
        currency_conversion: null,
        payment_intent: "pi_2",
        metadata: { userId: "usr_1", packageId: "popular", diamonds: "400" },
        ...overrides,
      },
    },
  };
}

// F-04/6A-09 (bugglistan 2026-12-14): kreditgrenen krediterade
// `metadata.diamonds` utan att läsa betalstatus, läge eller belopp.
describe("stripe webhook — credits payment checks", () => {
  const previousVercelEnv = process.env.VERCEL_ENV;
  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
    calls.getUserById.mockImplementation(async () => ({ id: "usr_1", email: "a@b.c" }));
    // `mockReset`, inte bara `clearAllMocks`: ett oförbrukat svar från ett
    // tidigare test (mockImplementationOnce) får inte läcka in i nästa.
    calls.getTransactionByStripeSession.mockReset().mockImplementation(async () => null);
  });
  afterEach(() => {
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  });

  it.each([
    ["an unpaid session", { payment_status: "unpaid" }, "not_paid"],
    ["a session that required no payment", { payment_status: "no_payment_required", amount_total: 0 }, "not_paid"],
    ["a test-mode session in production", { livemode: false }, "not_live"],
  ])("acknowledges %s without crediting", async (_label, overrides, ignored) => {
    constructedEvent = creditSessionEvent(overrides);
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, ignored });
    expect(calls.createTransaction).not.toHaveBeenCalled();
  });

  it("credits a test-mode session outside production (test keys in development and preview)", async () => {
    process.env.VERCEL_ENV = "preview";
    constructedEvent = creditSessionEvent({ livemode: false });
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(calls.createTransaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["less than the package costs", { amount_total: 100 }, "amount_mismatch"],
    ["another currency without conversion", { currency: "eur", amount_total: 36000 }, "amount_mismatch"],
    ["today's credits at the old price", { amount_total: 9900 }, "amount_mismatch"],
    ["credits the package never had", { metadata: { userId: "usr_1", packageId: "popular", diamonds: "5000" } }, "unknown_package"],
    ["an unknown package", { metadata: { userId: "usr_1", packageId: "pkg_10", diamonds: "10" } }, "unknown_package"],
  ])("refuses %s with a retryable error and credits nothing", async (_label, overrides, error) => {
    const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
    constructedEvent = creditSessionEvent(overrides);
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error });
    expect(calls.createTransaction).not.toHaveBeenCalled();
    expect(alarm).toHaveBeenCalledWith(
      "[Stripe/webhook] credit_payment_rejected", error, "cs_credits_1", "(event:", "evt_2)",
    );
    alarm.mockRestore();
  });

  it("accepts the catalog amount in the creation currency when Stripe localised the price", async () => {
    constructedEvent = creditSessionEvent({
      currency: "eur", amount_total: 3150,
      currency_conversion: { source_currency: "sek", amount_total: 36000, amount_subtotal: 36000, fx_rate: "0.0875" },
    });
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(calls.createTransaction).toHaveBeenCalledTimes(1);
  });

  it("asks Stripe to retry a paid session whose user is not found, and alarms", async () => {
    const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
    calls.getUserById.mockImplementation(async () => null as never);
    constructedEvent = creditSessionEvent();
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "unknown_user" });
    expect(calls.createTransaction).not.toHaveBeenCalled();
    expect(alarm).toHaveBeenCalledWith(
      "[Stripe/webhook] credit_payment_unknown_user", "cs_credits_1", "(event:", "evt_2)",
    );
    alarm.mockRestore();
  });

  it("stays idempotent: a session already credited is acknowledged without a second credit", async () => {
    calls.getTransactionByStripeSession.mockImplementation(async () => ({ id: "tx_1" }) as never);
    constructedEvent = creditSessionEvent();
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(calls.createTransaction).not.toHaveBeenCalled();
  });

  // Two deliveries of one event both pass the read above; the other one's row
  // is there when this one's insert hits the unique session index.
  function concurrentDeliveryCredited() {
    calls.getTransactionByStripeSession
      .mockImplementationOnce(async () => null)
      .mockImplementationOnce(async () => ({ id: "tx_other_delivery" }) as never);
  }
  const uniqueViolation = () =>
    Object.assign(
      new Error('duplicate key value violates unique constraint "transactions_stripe_session_idx"'),
      { code: "23505", constraint: "transactions_stripe_session_idx" },
    );

  it("stays idempotent under a concurrent delivery (unique session index)", async () => {
    concurrentDeliveryCredited();
    calls.createTransaction.mockImplementationOnce(async () => {
      throw uniqueViolation();
    });
    constructedEvent = creditSessionEvent();
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
  });

  // Drizzle wraps every failed query (`DrizzleQueryError`, Postgres error on
  // `cause`). Before the fix only the outer error was read, so the duplicate
  // from a concurrent delivery became a 500 and a Stripe retry. Proven against
  // real Postgres in `scripts/db/stripe-credit-price-change.postgres.test.ts`.
  it("stays idempotent when the unique violation arrives wrapped by the query builder", async () => {
    const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
    concurrentDeliveryCredited();
    calls.createTransaction.mockImplementationOnce(async () => {
      throw new DrizzleQueryError('insert into "transactions" ...', [], uniqueViolation());
    });
    constructedEvent = creditSessionEvent();
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(alarm).not.toHaveBeenCalled();
    alarm.mockRestore();
  });

  it("asks Stripe to retry a unique violation that did not credit this session", async () => {
    const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
    calls.createTransaction.mockImplementationOnce(async () => {
      throw new DrizzleQueryError('insert into "transactions" ...', [], uniqueViolation());
    });
    constructedEvent = creditSessionEvent();
    const res = await POST(webhookRequest() as never);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to add diamonds" });
    alarm.mockRestore();
  });
});
