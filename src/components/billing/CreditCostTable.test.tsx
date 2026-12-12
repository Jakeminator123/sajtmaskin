/**
 * H03: prissidan visar startkrav och typisk kostnad för byggen, inte ett fast
 * slutpris eller ett exakt paketexempel. Assertions använder vanliga
 * DOM-egenskaper; repo saknar jest-dom.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CREDIT_ACTION_PRICES,
  GENERATION_OVERDRAFT_CREDITS,
  GENERATION_START_CREDITS,
  TYPICAL_GENERATION_CREDITS,
} from "@/lib/credits/pricing";
import { CreditCostTable, generationPriceRows, lowestFixedPromptPrice } from "./CreditCostTable";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("H03: prissidan visar startkrav och typisk kostnad", () => {
  it("lists start requirement and typical range for every selectable tier", () => {
    const rows = generationPriceRows(DEFAULT_CREDIT_ACTION_PRICES);
    expect(rows.map((row) => row.label)).toEqual([
      "Generering (Låg)",
      "Generering (Mellan)",
      "Generering (Hög)",
      "Generering (Extra hög · Opus)",
      "Generering (Extra hög · Astra)",
      "Generering (Super)",
      "Förfining (Låg)",
      "Förfining (Mellan)",
      "Förfining (Hög)",
      "Förfining (Extra hög · Opus)",
      "Förfining (Extra hög · Astra)",
      "Förfining (Super)",
    ]);
    const superCreate = rows.find((row) => row.label === "Generering (Super)");
    expect(superCreate?.start).toBe(GENERATION_START_CREDITS.promptCreate.super);
    expect(superCreate?.typical).toEqual(TYPICAL_GENERATION_CREDITS.promptCreate.super);
    const premiumCreate = rows.find((row) => row.label === "Generering (Hög)");
    expect(premiumCreate?.start).toBe(GENERATION_START_CREDITS.promptCreate.premium);
    expect(premiumCreate?.typical).toEqual(TYPICAL_GENERATION_CREDITS.promptCreate.premium);
    const proRefine = rows.find((row) => row.label === "Förfining (Låg)");
    expect(proRefine?.start).toBe(GENERATION_START_CREDITS.promptRefine.pro);
    expect(proRefine?.typical).toEqual(TYPICAL_GENERATION_CREDITS.promptRefine.pro);
  });

  it("follows an admin price that is higher than the start table", () => {
    const rows = generationPriceRows({
      ...DEFAULT_CREDIT_ACTION_PRICES,
      promptCreate: { ...DEFAULT_CREDIT_ACTION_PRICES.promptCreate, ultra: 200 },
    });
    expect(GENERATION_START_CREDITS.promptCreate.ultra).toBeLessThan(200);
    expect(rows.find((row) => row.label === "Generering (Extra hög · Astra)")?.start).toBe(200);
  });

  it("names the lowest fixed price for plan mode and clarifying questions", () => {
    expect(lowestFixedPromptPrice(DEFAULT_CREDIT_ACTION_PRICES)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.promptRefine.pro,
    );
  });

  it("renders start requirement, typical cost and the overdraft rule without a package promise", () => {
    render(<CreditCostTable />);

    expect(
      screen.getAllByText(`Minst ${GENERATION_START_CREDITS.promptCreate.pro} i saldo`).length,
    ).toBeGreaterThan(0);
    const typical = TYPICAL_GENERATION_CREDITS.promptCreate.max;
    expect(screen.getAllByText(`typiskt ${typical.low}–${typical.high} credits`).length).toBeGreaterThan(0);
    expect(
      screen.getByText(new RegExp(`upp till ${GENERATION_OVERDRAFT_CREDITS} credits mer än saldot`)),
    ).toBeTruthy();
    expect(screen.getByText(/Nedladdning fungerar alltid/)).toBeTruthy();
    // H25: tre gratis versioner, ett bygge och två ändringar, upp till Hög.
    expect(
      screen.getByText(
        /De tre första färdiga versionerna på Låg, Mellan eller Hög är kostnadsfria .*ett bygge och två ändringar/,
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/räcker till/);
  });
});
