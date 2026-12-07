/**
 * Låser att PriserSection skickar partiella patchar — inte hela prislistan.
 * Assertions använder vanliga DOM-egenskaper; repo saknar jest-dom.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CREDIT_ACTION_PRICES } from "@/lib/credits/pricing";
import {
  applyMarkupSek,
  DEFAULT_DOMAIN_PRICING,
  referenceWholesaleSek,
} from "@/lib/domains/pricing";
import { useAdminResource } from "../../lib/use-admin-resource";
import type { PricingSettingsAdminPayload } from "../types";
import { PriserSection } from "./priser-section";

vi.mock("../../lib/use-admin-resource", () => ({
  useAdminResource: vi.fn(),
}));

const reload = vi.fn().mockResolvedValue(undefined);

function pricingPayload(): PricingSettingsAdminPayload {
  return {
    success: true,
    settings: {
      domainMarkupBasisPoints: 50_000,
      domainUsdToSekOre: 1_100,
      domain: { ...DEFAULT_DOMAIN_PRICING },
      creditActionPrices: {},
      updatedAt: "2026-09-11T00:00:00.000Z",
      updatedBy: "admin_1",
    },
    defaults: {
      domain: { ...DEFAULT_DOMAIN_PRICING },
      creditActionPrices: DEFAULT_CREDIT_ACTION_PRICES,
    },
    effective: {
      domain: { ...DEFAULT_DOMAIN_PRICING },
      creditActionPrices: DEFAULT_CREDIT_ACTION_PRICES,
    },
  };
}

function readinessPayload(probed: boolean) {
  return {
    checks: [
      { id: "loopia_credentials", stage: "search", label: "Loopia-användare och lösenord", state: "ok", detail: "Finns i miljön." },
      {
        id: "loopia_login",
        stage: "search",
        label: "Inloggning mot Loopia",
        state: probed ? "ok" : "unknown",
        detail: probed ? "Loopia svarade på en sökning. Inget köptes." : "Inte provad.",
      },
      { id: "loopia_tariff", stage: "purchase", label: "Avtalat pris", state: "missing", detail: "Saknas." },
      { id: "dns_writes", stage: "connect", label: "Automatisk koppling", state: "missing", detail: "Avstängt." },
    ],
    stages: { search: true, purchase: false, connect: false },
    loopiaMethods: {
      search: ["domainIsFree"],
      purchase: ["createNewAccount", "getOrderStatus", "getDomain"],
      connect: ["getSubdomains", "addSubdomain", "getZoneRecords", "addZoneRecord"],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const payload = pricingPayload();
  vi.mocked(useAdminResource).mockImplementation((url) => {
    if (String(url).includes("generation-billing")) {
      return { data: null, loading: false, error: null, status: 200, reload };
    }
    if (String(url).includes("domains/readiness")) {
      return { data: readinessPayload(String(url).includes("probe=1")), loading: false, error: null, status: 200, reload };
    }
    return { data: payload, loading: false, error: null, status: 200, reload };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PriserSection", () => {
  it("saves one credit field as a partial patch", async () => {
    render(<PriserSection />);

    const wizard = screen.getByLabelText("Wizard");
    fireEvent.change(wizard, { target: { value: "14" } });

    const row = wizard.closest(".border-border");
    expect(row).toBeTruthy();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Spara" }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/admin/pricing-settings",
        expect.objectContaining({ method: "PATCH" }),
      );
    });

    const [, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      creditActionPrices: { wizard: 14 },
    });
  });

  it("shows what domain purchase is waiting for and probes Loopia only on request", () => {
    render(<PriserSection />);

    const card = screen.getByText("Domänköp: vad saknas?").closest("[data-slot='card']") as HTMLElement;
    expect(card).toBeTruthy();
    expect(within(card).getAllByText("Stängt")).toHaveLength(2);
    expect(within(card).getAllByText("Öppet")).toHaveLength(1);
    expect(within(card).getByText("createNewAccount, getOrderStatus, getDomain")).toBeTruthy();
    // The writes gate closes every link, own domains included (linkCustomerDomain).
    expect(within(card).getByText("Ingen domän kan kopplas i appen, varken köpt eller egen.")).toBeTruthy();
    expect(within(card).getByText("Inte provad.")).toBeTruthy();
    expect(vi.mocked(useAdminResource).mock.calls.some(([url]) => String(url).includes("probe=1"))).toBe(false);

    fireEvent.click(within(card).getByRole("button", { name: "Prova inloggningen hos Loopia" }));
    expect(within(card).getByText("Loopia svarade på en sökning. Inget köptes.")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the domain card's probe button and long setting names inside the card on a phone", () => {
    render(<PriserSection />);

    const card = screen.getByText("Domänköp: vad saknas?").closest("[data-slot='card']") as HTMLElement;
    // On mobile the header is one column and the action gets its own row below the description.
    expect(card.className).toContain("max-sm:[&_[data-slot=card-header]>*]:[grid-column:1/-1]");
    expect(card.className).toContain("max-sm:[&_[data-slot=card-action]]:[grid-row:3]");
    expect(within(card).getByRole("button", { name: "Prova inloggningen hos Loopia" }).className).toMatch(
      /(?:^|\s)max-sm:h-11(?:\s|$)/,
    );
    // A stage box may shrink below its longest word, and the check text breaks instead.
    const label = within(card).getByText("Avtalat pris");
    expect(label.parentElement?.className).toMatch(/min-w-0 break-words/);
    expect(label.closest("ul")?.parentElement?.className).toContain("min-w-0");
  });

  it("says the credit value is the list price and that the margin does not deduct the package discount", () => {
    render(<PriserSection />);

    expect(screen.getByText(/Listpriset för en credit är 1,00 kr \(Startpaketet/)).toBeTruthy();
    expect(
      screen.getByText(
        /Debiterat och Marginal under Genereringar räknas på listpris\. Paketrabatten \(upp till 15 %\) är inte avdragen/,
      ),
    ).toBeTruthy();
  });

  it("labels domain reset as a stored default, never as code takeover", () => {
    render(<PriserSection />);

    expect(screen.getAllByRole("button", { name: "Återställ till standardvärde" })).toHaveLength(2);
    expect(screen.queryByText("Återställ till kod")).toBeNull();

    const markup = document.getElementById("domain-markup");
    const field = markup?.closest(".space-y-2");
    expect(field).toBeTruthy();
    expect(within(field as HTMLElement).getByText("Databas")).toBeTruthy();
    expect(within(field as HTMLElement).queryByText("Kod")).toBeNull();
    expect(
      within(field as HTMLElement).getByText(
        new RegExp(`Standardvärde: X${DEFAULT_DOMAIN_PRICING.markup}`),
      ),
    ).toBeTruthy();
    const seCustomer = applyMarkupSek(referenceWholesaleSek("se"), DEFAULT_DOMAIN_PRICING);
    expect(screen.getByText(/Uppskattat \.se/)).toBeTruthy();
    expect(screen.getByText(`${seCustomer.toLocaleString("sv-SE")} kr`)).toBeTruthy();
  });
});
