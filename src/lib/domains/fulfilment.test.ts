import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DomainOrder } from "@/lib/db/services/domain-orders";
import { LoopiaOrderRejected } from "@/lib/loopia/loopia-client";
import { encryptValue } from "@/lib/crypto/env-var-cipher";
import { fulfilDomainOrder, reconcileRegistration, refundDomainOrder } from "./fulfilment";

const mock = vi.hoisted(() => ({
  claim: vi.fn(),
  quote: vi.fn(),
  register: vi.fn(),
  save: vi.fn(),
  observe: vi.fn(),
  registered: vi.fn(),
  failed: vi.fn(),
  refunded: vi.fn(),
  refund: vi.fn(),
  retrieve: vi.fn(),
}));
vi.mock("@/lib/config", () => ({
  SECRETS: { envVarEncryptionKey: "fixture", stripeSecretKey: "fixture" },
}));
vi.mock("@/lib/db/services/pricing-settings", () => ({
  resolvePricingSettings: async () => ({ domain: { markup: 2, usdToSek: 11 } }),
}));
vi.mock("@/lib/db/services/domain-orders", () => ({
  claimDomainOrderForRegistration: mock.claim,
  saveRegistrarReference: mock.save,
  markDomainOrderRegistered: mock.registered,
  markDomainOrderRegistrationFailed: mock.failed,
  markDomainOrderRefunded: mock.refunded,
}));
vi.mock("@/lib/loopia/loopia-client", () => ({
  LoopiaOrderRejected: class extends Error {},
  observeLoopiaOrder: mock.observe,
}));
vi.mock("./registrar", () => ({
  tldOf: () => "se",
  providersForTld: () => [
    { id: "loopia", canRegister: () => true, register: mock.register, getQuote: mock.quote },
  ],
}));
vi.mock("stripe", () => ({
  default: class {
    refunds = { create: mock.refund, retrieve: mock.retrieve };
  },
}));

const holder = {
  firstname: "Test",
  lastname: "Test",
  company: "",
  orgno: "000000-0000",
  street: "Testgatan 1",
  zip: "12345",
  city: "Teststad",
  email: "holder@example.test",
  phone: "070-0000000",
  acceptedTerms: true,
};
const order = {
  id: "order1",
  registrar: "loopia",
  domain: "exempel.se",
  stripe_payment_intent: "pi_1",
  price_ore: 20000,
  wholesale_ore: 10000,
  renewal_price_ore: 30000,
  terms_accepted_at: new Date(),
  registrant_encrypted: encryptValue(JSON.stringify(holder)),
  status: "paid",
} as DomainOrder;
const quote = {
  binding: true,
  registrarPrice: { amount: 100, currency: "SEK" },
  periodYears: 1,
  renewalSek: 300,
};
beforeEach(() => {
  vi.resetAllMocks();
  mock.claim.mockResolvedValue(true);
  mock.quote.mockResolvedValue({ available: true, quote });
  mock.register.mockResolvedValue({ registrarOrderId: "L1", pending: true });
  mock.refund.mockResolvedValue({ id: "re1", status: "succeeded" });
});

describe("domain registration and financial recovery", () => {
  it("persists an accepted reference and waits for independent registry confirmation", async () => {
    expect((await fulfilDomainOrder(order)).status).toBe("registering");
    expect(mock.register).toHaveBeenCalledWith(order.domain, quote, expect.anything(), holder);
    expect(mock.save).toHaveBeenCalledWith("order1", "L1");
    expect(mock.registered).not.toHaveBeenCalled();
    mock.observe
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({ status: "registered", customer: "customer-1" });
    const submitted = { ...order, order_id: "L1" };
    expect((await reconcileRegistration(submitted)).status).toBe("registering");
    expect((await reconcileRegistration(submitted)).status).toBe("registered");
    expect(mock.registered).toHaveBeenCalledWith("order1", "L1", "customer-1");
    expect(mock.register).toHaveBeenCalledTimes(1);
  });

  it("only the worker winning the paid-to-registering transition can submit", async () => {
    mock.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const outcomes = await Promise.all([fulfilDomainOrder(order), fulfilDomainOrder(order)]);
    expect(outcomes.map((r) => r.status).sort()).toEqual(["already_handled", "registering"]);
    expect(mock.register).toHaveBeenCalledOnce();
    expect(mock.refund).not.toHaveBeenCalled();
  });

  it.each([
    { available: null, quote },
    { available: false, quote },
    { available: true, quote: { ...quote, binding: false } },
    { available: true, quote: { ...quote, registrarPrice: { amount: 201, currency: "SEK" } } },
    { available: true, quote: { ...quote, renewalSek: 301 } },
  ])("returns the payment if fresh terms cannot be honoured", async (result) => {
    mock.quote.mockResolvedValue(result);
    expect((await fulfilDomainOrder(order)).status).toBe("refunded");
    expect(mock.register).not.toHaveBeenCalled();
    expect(mock.refund).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: "pi_1" }), {
      idempotencyKey: "domain-refund:pi_1",
    });
    expect(mock.refunded).toHaveBeenCalledOnce();
  });

  it("refunds a paid legacy order with no available registrar or holder", async () => {
    expect(
      (await fulfilDomainOrder({ ...order, registrar: "vercel", registrant_encrypted: null }))
        .status,
    ).toBe("refunded");
    expect(mock.register).not.toHaveBeenCalled();
  });

  it("refunds a late payment on a replaced order instead of registering it without its holder", async () => {
    // A replaced order has its holder cleared. If Stripe still reports a payment
    // for it and the name is free again, the revived order must not be registered.
    expect((await fulfilDomainOrder({ ...order, registrant_encrypted: null })).status).toBe("refunded");
    expect(mock.claim).toHaveBeenCalledWith("order1", "refund_pending: missing_holder");
    expect(mock.register).not.toHaveBeenCalled();
  });

  it("returns a captured payment if the encrypted holder cannot be recovered before dispatch", async () => {
    expect((await fulfilDomainOrder({ ...order, registrant_encrypted: "enc:corrupt" })).status).toBe("refunded");
    expect(mock.register).not.toHaveBeenCalled();
  });

  it("refunds an explicit registrar rejection", async () => {
    mock.register.mockRejectedValueOnce(new LoopiaOrderRejected("DOMAIN_OCCUPIED"));
    expect((await fulfilDomainOrder(order)).status).toBe("refunded");
  });
  it.each(["submit", "save"])(
    "reserves an uncertain order for investigation after %s",
    async (step) => {
      (step === "submit" ? mock.register : mock.save).mockRejectedValueOnce(
        new Error("connection lost"),
      );
      expect((await fulfilDomainOrder(order)).status).toBe("needs_manual_handling");
      expect((await reconcileRegistration({ ...order, status: "registering" })).status).toBe(
        "needs_manual_handling",
      );
      expect(mock.register).toHaveBeenCalledTimes(1);
      expect(mock.refund).not.toHaveBeenCalled();
    },
  );
  it("can safely retry a temporary lookup failure before dispatch", async () => {
    mock.quote.mockRejectedValueOnce(new Error("timeout"));
    await expect(fulfilDomainOrder(order)).rejects.toThrow("timeout");
    expect(mock.claim).not.toHaveBeenCalled();
    expect((await fulfilDomainOrder(order)).status).toBe("registering");
  });
  it("retries an incomplete Stripe refund by reference and only reports confirmed money back", async () => {
    mock.observe.mockResolvedValue({ status: "deleted" });
    mock.refund.mockResolvedValueOnce({ id: "re1", status: "pending" });
    expect((await reconcileRegistration({ ...order, order_id: "L1" })).status).toBe(
      "refund_pending",
    );
    expect(mock.refunded).not.toHaveBeenCalled();
    mock.retrieve.mockResolvedValue({ id: "re1", status: "succeeded" });
    expect(await refundDomainOrder({ ...order, stripe_refund_id: "re1" }, "retry")).toBe(true);
    expect(mock.refund).toHaveBeenCalledTimes(1);
    expect(mock.refunded).toHaveBeenCalledWith("order1", "re1", "retry");
  });
});
