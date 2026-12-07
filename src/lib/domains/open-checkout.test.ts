import { beforeEach, expect, it, vi } from "vitest";
import type { DomainOrder } from "@/lib/db/services/domain-orders";
import { closeDomainCheckout, readDomainCheckout } from "./open-checkout";

vi.mock("@/lib/config", () => ({ SECRETS: { stripeSecretKey: "fixture" } }));
vi.mock("@/lib/db/services/domain-orders", () => ({}));

const retrieve = vi.fn();
const expire = vi.fn();
const sessions = { retrieve, expire } as never;
const order = { id: "o", domain: "exempel.se", user_id: "u", currency: "SEK", price_ore: 20000,
  stripe_session_id: "cs" } as DomainOrder;
const open = { id: "cs", mode: "payment", status: "open", payment_status: "unpaid", url: "https://checkout.stripe.test/cs",
  amount_total: 20000, currency: "sek", metadata: { kind: "domain_purchase", domainOrderId: "o", userId: "u", domain: "exempel.se" } };
beforeEach(() => vi.resetAllMocks());

it.each([
  [open, { state: "open", url: open.url }],
  [{ ...open, status: "expired", url: null }, { state: "closed" }],
  [{ ...open, status: "complete", payment_status: "paid", url: null }, { state: "paid" }],
  [{ ...open, status: "complete", url: null }, { state: "processing" }],
  // A session for another order, amount or customer is never handed out or acted on.
  [{ ...open, metadata: { ...open.metadata, domainOrderId: "other" } }, { state: "unavailable" }],
  [{ ...open, amount_total: 100 }, { state: "unavailable" }],
  [{ ...open, metadata: { ...open.metadata, userId: "other" } }, { state: "unavailable" }],
])("reads only what Stripe confirms for this order (%#)", async (session, state) => {
  retrieve.mockResolvedValue(session);
  await expect(readDomainCheckout(sessions, order)).resolves.toEqual(state);
});

it("treats an unreachable Stripe as unknown, never as closed", async () => {
  retrieve.mockRejectedValue(new Error("timeout"));
  await expect(readDomainCheckout(sessions, order)).resolves.toEqual({ state: "unavailable" });
});

it("reports closed when Stripe confirms the expired, unpaid session", async () => {
  expire.mockResolvedValue({ ...open, status: "expired", url: null });
  await expect(closeDomainCheckout(sessions, order)).resolves.toEqual({ state: "closed" });
  expect(expire).toHaveBeenCalledWith("cs");
  expect(retrieve).not.toHaveBeenCalled();
});

it.each([
  [{ ...open, status: "complete", payment_status: "paid", url: null }, { state: "paid" }],
  [{ ...open, status: "expired", url: null }, { state: "closed" }],
  [open, { state: "unavailable" }],
])("lets a fresh read decide when Stripe refuses the expire (%#)", async (session, state) => {
  expire.mockRejectedValue(new Error("not in an expireable state"));
  retrieve.mockResolvedValue(session);
  await expect(closeDomainCheckout(sessions, order)).resolves.toEqual(state);
});
