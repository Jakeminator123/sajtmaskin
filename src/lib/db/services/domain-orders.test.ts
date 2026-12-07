import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  return { db: drizzle({ client: { query } as never }), dbConfigured: true };
});
vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));

import { createPendingDomainOrder, DomainAlreadyOrderedError, markDomainOrderPaid, releaseExpiredPendingOrders, attachStripeSession, withSelectedDomainWrite, deferDomainConnection, stopPurchasedDomainConnections, getLiveDomainOrderForUser, replaceClosedPendingDomainOrder, listDomainOrdersForUser, releaseUnissuedDomainOrder } from "./domain-orders";
import { hasPostgresErrorCode } from "../postgres-errors";

const input = { userId: "u", chatId: "c", projectId: "p", vercelProjectId: null,
  domain: "example.com", registrar: "vercel", priceOre: 28600, wholesaleOre: 14300, currency: "SEK" };

beforeEach(() => { query.mockReset(); });

describe("domain order PostgreSQL conflict handling through the installed Drizzle adapter", () => {
  it("maps a wrapped reservation conflict to DomainAlreadyOrderedError", async () => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] }) // expiry sweep
      .mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: "23505" }));
    await expect(createPendingDomainOrder(input)).rejects.toBeInstanceOf(DomainAlreadyOrderedError);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("routes a wrapped late-payment conflict to compensation", async () => {
    query.mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: "23505" }))
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    await expect(markDomainOrderPaid("order", "cs", "pi")).resolves.toEqual({ outcome: "domain_taken" });
    expect(query.mock.calls[1][1]).toContain("refund_pending: domain_taken_before_late_payment");
    expect(query.mock.calls[1][1]).toContain("pi");
  });

  it("rechecks state if another worker won the decision after the uniqueness conflict", async () => {
    query.mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: "23505" }))
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [[]] });
    const outcome = await markDomainOrderPaid("order", "cs", "pi");
    expect(outcome.outcome).toBe("already_handled");
  });

  it("limits the local expiry sweep to unissued sessions or legacy orders without holder data", async () => {
    query.mockResolvedValueOnce({ rowCount: 1 });
    await releaseExpiredPendingOrders("example.se");
    const statement = query.mock.calls[0][0].text;
    expect(statement).toMatch(/"stripe_session_id" is null or .*"registrant_encrypted" is null/);
    expect(query.mock.calls[0][1]).toContain("pending_payment");
  });

  it("withholds a checkout link after the reservation has expired", async () => {
    query.mockResolvedValueOnce({ rowCount: 0 });
    await expect(attachStripeSession("o", "cs")).rejects.toThrow("no longer available");
  });

  it("locks the selected project and owner before a DNS write and cancels on unlink", async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    const apply = vi.fn();
    await expect(withSelectedDomainWrite({ projectId: "project", userId: "owner" }, "example.se", apply))
      .rejects.toThrow("no longer selected");
    const [selection, args] = query.mock.calls[1];
    expect(selection.text).toContain("for update");
    expect(args).toEqual(["project", "owner", "example.se"]);
    expect(apply).not.toHaveBeenCalled();
  });

  it("locks the active order before a worker writes and preserves an explicit unlink on retry", async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    const apply = vi.fn();
    const scope = { projectId: "p", userId: "u", orderId: "o" };
    await expect(withSelectedDomainWrite(scope, "example.se", apply)).rejects.toThrow("no longer scheduled");
    const [selection, args] = query.mock.calls[1];
    expect(selection.text).toMatch(/"reconcile_after" is not null.*for update/);
    expect(args).toEqual(["o", "p", "u", "example.se", "registered"]);
    expect(apply).not.toHaveBeenCalled();

    await stopPurchasedDomainConnections("p", ["example.se", "www.example.se"]);
    expect(query.mock.lastCall?.[1]).toEqual(expect.arrayContaining(["p", "example.se", "loopia", "registered"]));
    await deferDomainConnection("o", new Date());
    expect(query.mock.lastCall?.[0].text).toMatch(/where .*"reconcile_after" is not null/);
  });

  it("reads a held name only for the customer who placed the order", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await expect(getLiveDomainOrderForUser("Example.SE", "u")).resolves.toBeNull();
    const [statement, args] = query.mock.calls[0];
    expect(statement.text).toMatch(/lower\("domain_orders"\."domain"\) = \$1 and "domain_orders"\."status" in \(.*\) and "domain_orders"\."user_id" = \$\d/);
    expect(args).toEqual(["example.se", "pending_payment", "paid", "registering", "registered", "u", 1]);
  });

  it("replaces a closed checkout in one transaction, scoped to its owner and session", async () => {
    query.mockResolvedValue({ rows: [], rowCount: 1 });
    await replaceClosedPendingDomainOrder({ orderId: "old", userId: "u", sessionId: "cs_old" }, input);
    const statements = query.mock.calls.map(([statement]) => (typeof statement === "string" ? statement : statement.text));
    expect(statements[0]).toBe("begin");
    expect(statements[1]).toMatch(/^update "domain_orders" set .* where \("domain_orders"\."id" = \$\d+ and "domain_orders"\."user_id" = \$\d+ and "domain_orders"\."status" = \$\d+ and "domain_orders"\."stripe_session_id" = \$\d+\)$/);
    expect(query.mock.calls[1][1]).toEqual(expect.arrayContaining(["canceled", "checkout_replaced", "old", "u", "pending_payment", "cs_old"]));
    // The replaced order loses its holder, so a late payment on it can only be refunded, never registered.
    const holderParam = Number(/"registrant_encrypted" = \$(\d+)/.exec(statements[1])?.[1]);
    expect(query.mock.calls[1][1][holderParam - 1]).toBeNull();
    expect(statements[2]).toMatch(/^insert into "domain_orders"/);
    expect(statements[3]).toBe("commit");
  });

  it("releases only the caller's unpaid order that never got a payment page", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await expect(releaseUnissuedDomainOrder("o", "u")).resolves.toBe(true);
    const [statement, args] = query.mock.calls[0];
    expect(statement.text).toMatch(/^update "domain_orders" set .* where \("domain_orders"\."id" = \$\d+ and "domain_orders"\."user_id" = \$\d+ and "domain_orders"\."status" = \$\d+ and "domain_orders"\."stripe_session_id" is null\)$/);
    expect(args).toEqual(expect.arrayContaining(["canceled", "checkout_failed", "o", "u", "pending_payment"]));
    // Like a replaced order it loses its holder: a late payment can only be refunded.
    const holderParam = Number(/"registrant_encrypted" = \$(\d+)/.exec(statement.text)?.[1]);
    expect(args[holderParam - 1]).toBeNull();
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(releaseUnissuedDomainOrder("o", "u")).resolves.toBe(false);
  });

  it("rolls the replacement back when another order won the name", async () => {
    query.mockResolvedValueOnce({ rows: [] }) // begin
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // old row already released
      .mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: "23505" }))
      .mockResolvedValueOnce({ rows: [] }); // rollback
    await expect(replaceClosedPendingDomainOrder({ orderId: "old", userId: "u", sessionId: "cs_old" }, input))
      .rejects.toBeInstanceOf(DomainAlreadyOrderedError);
    const last = query.mock.lastCall?.[0];
    expect(typeof last === "string" ? last : last.text).toBe("rollback");
  });

  it("does not disguise other database failures as a domain conflict", async () => {
    query.mockRejectedValueOnce(Object.assign(new Error("idx_domain_orders_ query failed"), { code: "08006" }));
    await expect(markDomainOrderPaid("order", "cs", "pi")).rejects.toMatchObject({ cause: { code: "08006" } });
  });

  it("handles raw errors and nested causes, including cycles", () => {
    expect(hasPostgresErrorCode({ code: "23505" }, "23505")).toBe(true);
    expect(hasPostgresErrorCode(new Error("query", { cause: new Error("wrapper", { cause: { code: "23505" } }) }), "23505")).toBe(true);
    const cyclic: { cause?: unknown } = {}; cyclic.cause = cyclic;
    expect(hasPostgresErrorCode(cyclic, "23505")).toBe(false);
    expect(hasPostgresErrorCode(null, "23505")).toBe(false);
  });
});

describe("listDomainOrdersForUser", () => {
  it("reads the current domain only from the caller's own project", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await listDomainOrdersForUser("u");
    const text = String(query.mock.calls[0][0]?.text ?? query.mock.calls[0][0]);
    expect(text).toMatch(/left join "app_projects" on \("app_projects"\."id" = "domain_orders"\."project_id" and "app_projects"\."user_id" = \$1\)/);
    expect(text).toContain('"app_projects"."custom_domain_verified_at"');
    expect(text).toMatch(/where \("domain_orders"\."user_id" = \$2/);
  });
});
