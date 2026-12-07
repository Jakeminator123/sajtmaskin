import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getCurrentUser = vi.hoisted(() => vi.fn());
const getUserTransactions = vi.hoisted(() => vi.fn());
const listDomainOrdersForUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/db/services/transactions", () => ({ getUserTransactions }));
vi.mock("@/lib/db/services/domain-orders", () => ({ listDomainOrdersForUser }));

const { GET } = await import("./route");

function request(search = ""): NextRequest {
  return new NextRequest(`http://localhost/api/konto${search}`);
}

function ledgerRow(id: string) {
  return {
    id,
    user_id: "user_1",
    type: "purchase",
    amount: 100,
    balance_after: 42,
    description: "Köp: starter",
    created_at: new Date("2026-09-10T08:00:00.000Z"),
  };
}

describe("GET /api/konto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({
      id: "user_1",
      email: "anna@example.com",
      name: "Anna",
      provider: "google",
      diamonds: 42,
    });
    getUserTransactions.mockResolvedValue([ledgerRow("tx_own")]);
    listDomainOrdersForUser.mockResolvedValue([]);
  });

  it("lists the session user's own domains without holder or payment details", async () => {
    const order = {
      id: "order_1",
      domain: "exempel.se",
      status: "registered",
      project_id: "proj_1",
      price_ore: 14900,
      renewal_price_ore: 19900,
      domain_added_to_project: true,
      registered_at: new Date("2026-12-01T10:00:00.000Z"),
      failure_reason: null,
      created_at: new Date("2026-12-01T09:00:00.000Z"),
      project_custom_domain: "exempel.se",
      project_custom_domain_verified_at: new Date("2026-12-01T10:05:00.000Z"),
    };
    listDomainOrdersForUser.mockResolvedValue([
      order,
      { ...order, id: "order_2", domain: "vantar.se", status: "pending_payment" },
      { ...order, id: "order_3", domain: "fastnade.se", status: "registration_failed", registered_at: null },
    ]);

    const body = await (await GET(request("?userId=user_other"))).json();

    expect(listDomainOrdersForUser).toHaveBeenCalledWith("user_1");
    expect(body.domains).toEqual([
      {
        id: "order_1",
        domain: "exempel.se",
        statusLabel: "Aktiv",
        tone: "ok",
        detail: "Kopplad till din sajt.",
        projectId: "proj_1",
        priceSek: 149,
        renewalSek: 199,
        registeredAt: "2026-12-01T10:00:00.000Z",
      },
      expect.objectContaining({ id: "order_3", statusLabel: "Behöver hjälp", tone: "problem" }),
    ]);
  });

  it("shows a purchased domain as Registrerad again after it is disconnected", async () => {
    const purchased = {
      id: "order_1",
      domain: "exempel.se",
      status: "registered",
      project_id: "proj_1",
      price_ore: 14900,
      renewal_price_ore: 19900,
      domain_added_to_project: true,
      registered_at: new Date("2026-12-01T10:00:00.000Z"),
      failure_reason: null,
      created_at: new Date("2026-12-01T09:00:00.000Z"),
      project_custom_domain: "exempel.se",
      project_custom_domain_verified_at: new Date("2026-12-01T10:05:00.000Z"),
    };
    listDomainOrdersForUser.mockResolvedValueOnce([purchased]);
    const before = await (await GET(request())).json();
    expect(before.domains[0]).toMatchObject({ statusLabel: "Aktiv", detail: "Kopplad till din sajt." });

    // Disconnect clears the project's domain; the order keeps domain_added_to_project.
    listDomainOrdersForUser.mockResolvedValueOnce([
      { ...purchased, project_custom_domain: null, project_custom_domain_verified_at: null },
    ]);
    const after = await (await GET(request())).json();
    expect(after.domains[0]).toMatchObject({ statusLabel: "Registrerad", detail: "Inte kopplad till en sajt ännu." });
  });

  it("still answers with account and ledger when the domain list cannot be read", async () => {
    listDomainOrdersForUser.mockRejectedValue(new Error("db down"));

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.domains).toBeNull();
    expect(body.transactions).toHaveLength(1);
  });

  it("returns 401 without a signed-in user and does not read the ledger", async () => {
    getCurrentUser.mockResolvedValue(null);

    const response = await GET(request("?userId=user_1"));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      success: false,
      error: "Du måste vara inloggad.",
    });
    expect(getUserTransactions).not.toHaveBeenCalled();
  });

  it("ignores a foreign userId query and scopes history to the session user", async () => {
    const response = await GET(request("?userId=user_other"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(getUserTransactions).toHaveBeenCalledWith("user_1", 51, 0);
    expect(getUserTransactions).not.toHaveBeenCalledWith("user_other", expect.anything());
    expect(body.account).toEqual({
      name: "Anna",
      email: "anna@example.com",
      loginMethod: "Google",
    });
    expect(body.credits).toEqual({ balance: 42 });
    expect(body.transactions).toEqual([
      {
        id: "tx_own",
        type: "purchase",
        amount: 100,
        balanceAfter: 42,
        description: "Köp: starter",
        createdAt: "2026-09-10T08:00:00.000Z",
      },
    ]);
    expect(body.hasMore).toBe(false);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
    expect(body).not.toHaveProperty("subscription");
    expect(body).not.toHaveProperty("plan");
  });

  it("returns hasMore when the ledger has more than one page", async () => {
    getUserTransactions.mockResolvedValue(
      Array.from({ length: 51 }, (_, index) => ledgerRow(`tx_${index}`)),
    );

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(getUserTransactions).toHaveBeenCalledWith("user_1", 51, 0);
    expect(body.transactions).toHaveLength(50);
    expect(body.transactions[0].id).toBe("tx_0");
    expect(body.transactions[49].id).toBe("tx_49");
    expect(body.hasMore).toBe(true);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
  });

  it("passes offset to the session user's ledger and keeps userId ignored", async () => {
    getUserTransactions.mockResolvedValue(
      Array.from({ length: 11 }, (_, index) => ledgerRow(`older_${index}`)),
    );

    const response = await GET(request("?userId=user_other&offset=50&limit=10"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(getUserTransactions).toHaveBeenCalledWith("user_1", 11, 50);
    expect(getUserTransactions).not.toHaveBeenCalledWith(
      "user_other",
      expect.anything(),
      expect.anything(),
    );
    expect(body.transactions).toHaveLength(10);
    expect(body.hasMore).toBe(true);
    expect(body.limit).toBe(10);
    expect(body.offset).toBe(50);
  });

  it("caps a client limit at 50", async () => {
    await GET(request("?limit=999"));
    expect(getUserTransactions).toHaveBeenCalledWith("user_1", 51, 0);
  });
});
