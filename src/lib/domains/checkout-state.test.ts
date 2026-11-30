import { beforeEach, expect, it, vi } from "vitest";
import type { DomainOrder } from "@/lib/db/services/domain-orders";
import { reconcileDomainCheckout } from "./checkout-state";

const m = vi.hoisted(() => ({ retrieve: vi.fn(), paid: vi.fn(), expired: vi.fn() }));
vi.mock("@/lib/config", () => ({ SECRETS: { stripeSecretKey: "fixture" } }));
vi.mock("@/lib/db/services/domain-orders", () => ({ markDomainOrderPaid: m.paid, markDomainOrderExpired: m.expired }));
vi.mock("stripe", () => ({ default: class { checkout = { sessions: { retrieve: m.retrieve } }; } }));

const order = { id: "o", domain: "example.se", user_id: "u", currency: "SEK", price_ore: 15000,
  stripe_session_id: "cs" } as DomainOrder;
const session = { id: "cs", mode: "payment", livemode: true, currency: "sek", amount_total: 15000,
  metadata: { kind: "domain_purchase", userId: "u", domain: "example.se", domainOrderId: "o" },
  status: "complete", payment_status: "paid", payment_intent: "pi" };
beforeEach(() => vi.resetAllMocks());

it("recovers a confirmed payment if its webhook arrives after local expiry", async () => {
  m.retrieve.mockResolvedValue(session);
  await reconcileDomainCheckout(order);
  expect(m.retrieve).toHaveBeenCalledWith("cs");
  expect(m.paid).toHaveBeenCalledWith("o", "cs", "pi");
  expect(m.expired).not.toHaveBeenCalled();
});

it("releases a holder only after Stripe confirms an expired unpaid checkout", async () => {
  m.retrieve.mockResolvedValue({ ...session, status: "expired", payment_status: "unpaid" });
  await reconcileDomainCheckout(order);
  expect(m.expired).toHaveBeenCalledWith("o", "cs");
  expect(m.paid).not.toHaveBeenCalled();
});

it.each([{ status: "open", payment_status: "unpaid" }, { status: "complete", payment_status: "unpaid" }])(
  "keeps an unresolved Checkout when Stripe has not confirmed the outcome", async (status) => {
    m.retrieve.mockResolvedValue({ ...session, ...status });
    await reconcileDomainCheckout(order);
    expect(m.paid).not.toHaveBeenCalled();
    expect(m.expired).not.toHaveBeenCalled();
  },
);

it.each([{ livemode: false }, { amount_total: 100 }, { id: "another" }, { currency: "usd" },
  { metadata: { ...session.metadata, userId: "other" } }, { metadata: { ...session.metadata, domainOrderId: "other" } }])(
  "preserves the order if the retrieved session disagrees with its terms", async (change) => {
    m.retrieve.mockResolvedValue({ ...session, ...change });
    await expect(reconcileDomainCheckout(order)).rejects.toThrow("did not match");
    expect(m.paid).not.toHaveBeenCalled();
    expect(m.expired).not.toHaveBeenCalled();
  },
);

it("preserves the holder across a provider outage", async () => {
  m.retrieve.mockRejectedValue(new Error("timeout"));
  await expect(reconcileDomainCheckout(order)).rejects.toThrow("timeout");
  expect(m.paid).not.toHaveBeenCalled();
  expect(m.expired).not.toHaveBeenCalled();
});
