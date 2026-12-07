import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  kontoDomain,
  kontoDomainPrices,
  kontoOlderHistoryNotice,
  loginMethodLabel,
  mergeKontoTransactions,
  parseKontoHistoryQuery,
  shouldApplyKontoResponse,
  sliceKontoHistory,
  transactionLabel,
} from "./account";

describe("loginMethodLabel", () => {
  it("maps users.provider without inventing a third method", () => {
    expect(loginMethodLabel("google")).toBe("Google");
    expect(loginMethodLabel("email")).toBe("E-post och lösenord");
    expect(loginMethodLabel(null)).toBe("E-post och lösenord");
  });
});

describe("transactionLabel", () => {
  it("prefers the stored description over a hardcoded invoice", () => {
    expect(transactionLabel({ type: "purchase", description: "Köp: starter" })).toBe(
      "Köp: starter",
    );
    expect(transactionLabel({ type: "purchase", description: null })).toBe("Köp av credits");
    expect(transactionLabel({ type: "wizard_enrich", description: "  " })).toBe("wizard_enrich");
  });
});

describe("konto page copy — no invented subscription", () => {
  it("does not render a plan, invoice or subscription section", () => {
    const src = readFileSync(join(__dirname, "../../app/konto/page.tsx"), "utf8");

    expect(src).not.toMatch(/abonnemang/i);
    expect(src).not.toMatch(/Ingen plan/);
    expect(src).not.toMatch(/faktur/i);
    expect(src).not.toMatch(/10 credits\/månad/);
  });
});

describe("shouldApplyKontoResponse", () => {
  it("keeps a response only for the same signed-in user", () => {
    expect(shouldApplyKontoResponse("user_a", "user_a")).toBe(true);
    expect(shouldApplyKontoResponse("user_a", "user_b")).toBe(false);
    expect(shouldApplyKontoResponse("user_a", null)).toBe(false);
    expect(shouldApplyKontoResponse(null, "user_a")).toBe(false);
    expect(shouldApplyKontoResponse(undefined, undefined)).toBe(false);
  });
});

describe("parseKontoHistoryQuery", () => {
  it("defaults, caps limit at 50 and treats invalid offset as 0", () => {
    expect(parseKontoHistoryQuery(new URLSearchParams())).toEqual({
      limit: 50,
      offset: 0,
    });
    expect(parseKontoHistoryQuery(new URLSearchParams("limit=999&offset=25"))).toEqual({
      limit: 50,
      offset: 25,
    });
    expect(parseKontoHistoryQuery(new URLSearchParams("limit=10&offset=-4"))).toEqual({
      limit: 10,
      offset: 0,
    });
    expect(parseKontoHistoryQuery(new URLSearchParams("userId=user_other"))).toEqual({
      limit: 50,
      offset: 0,
    });
  });
});

describe("sliceKontoHistory", () => {
  it("uses the extra row as a hasMore signal", () => {
    expect(sliceKontoHistory(["a", "b", "c"], 2)).toEqual({
      rows: ["a", "b"],
      hasMore: true,
    });
    expect(sliceKontoHistory(["a", "b"], 2)).toEqual({
      rows: ["a", "b"],
      hasMore: false,
    });
  });
});

describe("mergeKontoTransactions", () => {
  it("appends unseen ids and skips duplicates", () => {
    expect(
      mergeKontoTransactions([{ id: "tx_1" }, { id: "tx_2" }], [{ id: "tx_2" }, { id: "tx_3" }]),
    ).toEqual([{ id: "tx_1" }, { id: "tx_2" }, { id: "tx_3" }]);
  });
});

describe("kontoDomainPrices", () => {
  it("shows the first-year price the order already holds, and renewal only for an active domain", () => {
    expect(kontoDomainPrices({ priceSek: 189, renewalSek: 229, tone: "ok" })).toEqual([
      "Första året 189 kr.",
      "Förnyelse 229 kr per år.",
    ]);
    expect(kontoDomainPrices({ priceSek: 189, renewalSek: 229, tone: "pending" })).toEqual(["Första året 189 kr."]);
    expect(kontoDomainPrices({ priceSek: 189, renewalSek: 229, tone: "problem" })).toEqual(["Första året 189 kr."]);
    // A refunded order says the money is back; a price would read as paid.
    expect(kontoDomainPrices({ priceSek: 189, renewalSek: 229, tone: "muted" })).toEqual([]);
    expect(kontoDomainPrices({ priceSek: null, renewalSek: null, tone: "ok" })).toEqual([]);
  });
});

describe("kontoDomain", () => {
  const order = {
    id: "order_1",
    domain: "exempel.se",
    status: "registered",
    project_id: "proj_1",
    price_ore: 18900,
    renewal_price_ore: 22900,
    domain_added_to_project: true,
    registered_at: new Date("2026-12-01T10:00:00.000Z"),
    failure_reason: null,
    project_custom_domain: "exempel.se",
    project_custom_domain_verified_at: new Date("2026-12-01T10:05:00.000Z"),
  };

  it("says Aktiv only while the project still serves the domain", () => {
    expect(kontoDomain(order)).toMatchObject({ statusLabel: "Aktiv", tone: "ok", detail: "Kopplad till din sajt." });
  });

  it("says Registrerad after a disconnect even though the order once connected it", () => {
    // Disconnect clears the project's domain but leaves the order flag set.
    const disconnected = { ...order, project_custom_domain: null, project_custom_domain_verified_at: null };
    expect(kontoDomain(disconnected)).toMatchObject({
      statusLabel: "Registrerad",
      tone: "ok",
      detail: "Inte kopplad till en sajt ännu.",
    });
    expect(kontoDomain({ ...order, project_custom_domain: "annan.se" })).toMatchObject({ statusLabel: "Registrerad" });
    expect(kontoDomain({ ...order, project_custom_domain_verified_at: null })).toMatchObject({ statusLabel: "Registrerad" });
  });

  it("hides the first-year price while the purchase is being refunded", () => {
    const refunding = kontoDomain({
      ...order,
      status: "registration_failed",
      registered_at: null,
      failure_reason: "refund_pending: registrar_rejected",
    });
    expect(refunding).toMatchObject({ statusLabel: "Återbetalas" });
    expect(kontoDomainPrices(refunding!)).toEqual([]);
    const stuck = kontoDomain({ ...order, status: "registration_failed", registered_at: null, failure_reason: "boom" });
    expect(kontoDomainPrices(stuck!)).toEqual(["Första året 189 kr."]);
  });
});

describe("kontoOlderHistoryNotice", () => {
  it("names the visible window instead of hiding older purchases", () => {
    expect(kontoOlderHistoryNotice(50)).toBe("Visar de 50 senaste. Äldre poster finns.");
  });
});
