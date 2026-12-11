import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ID, LEGACY_FALLBACK_MODEL_ID } from "@/lib/models/catalog";
import {
  CREDIT_COST_BREAKDOWN,
  DEFAULT_CREDIT_ACTION_PRICES,
  FREE_GENERATION_ACCOUNT_PROMISE,
  FREE_GENERATION_MODEL_TIERS,
  FREE_GENERATION_VERSIONS,
  getCreditCost,
  getCreditStartRequirement,
  isFreeGenerationModelTier,
  remainingFreeGenerationVersions,
  resolveCreditActionPrices,
  resolveNewBuildDefaultTier,
  toCreditCostBreakdown,
  type CreditPriceOverrides,
} from "./pricing";

describe("CREDIT_COST_BREAKDOWN (documented UI fallback)", () => {
  it("matches getCreditCost without overrides — the code constants, not a second live list", () => {
    expect(CREDIT_COST_BREAKDOWN.generatePremium).toBe(
      getCreditCost("prompt.create", { modelId: "premium" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generatePro).toBe(
      getCreditCost("prompt.create", { modelId: "pro" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generateMax).toBe(
      getCreditCost("prompt.create", { modelId: "max" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generateUltra).toBe(
      getCreditCost("prompt.create", { modelId: "ultra" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generateUltra).toBe(40);
    expect(CREDIT_COST_BREAKDOWN.refineUltra).toBe(
      getCreditCost("prompt.refine", { modelId: "ultra" }),
    );
    expect(CREDIT_COST_BREAKDOWN.refineUltra).toBe(25);
    expect(CREDIT_COST_BREAKDOWN.generateUltraOpus).toBe(
      getCreditCost("prompt.create", { modelId: "ultra-opus" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generateUltraOpus).toBe(20);
    expect(CREDIT_COST_BREAKDOWN.refineUltraOpus).toBe(15);
    expect(CREDIT_COST_BREAKDOWN.generateSuper).toBe(
      getCreditCost("prompt.create", { modelId: "super" }),
    );
    expect(CREDIT_COST_BREAKDOWN.generateSuper).toBe(50);
    expect(CREDIT_COST_BREAKDOWN.refineSuper).toBe(
      getCreditCost("prompt.refine", { modelId: "super" }),
    );
    expect(CREDIT_COST_BREAKDOWN.refineSuper).toBe(30);
    expect(CREDIT_COST_BREAKDOWN.refinePremium).toBe(
      getCreditCost("prompt.refine", { modelId: "premium" }),
    );
    expect(CREDIT_COST_BREAKDOWN.refinePro).toBe(
      getCreditCost("prompt.refine", { modelId: "pro" }),
    );
    expect(CREDIT_COST_BREAKDOWN.refineMax).toBe(
      getCreditCost("prompt.refine", { modelId: "max" }),
    );
    expect(CREDIT_COST_BREAKDOWN.wizard).toBe(getCreditCost("wizard.enrich"));
    expect(CREDIT_COST_BREAKDOWN.auditBasic).toBe(getCreditCost("audit.basic"));
    expect(CREDIT_COST_BREAKDOWN.auditAdvanced).toBe(getCreditCost("audit.advanced"));
    expect(CREDIT_COST_BREAKDOWN.deploy).toBe(getCreditCost("deploy.production"));
  });

  it("is derived from DEFAULT_CREDIT_ACTION_PRICES so the fallback cannot drift from the seed", () => {
    expect(CREDIT_COST_BREAKDOWN.generatePremium).toBe(DEFAULT_CREDIT_ACTION_PRICES.promptCreate.premium);
    expect(CREDIT_COST_BREAKDOWN.refinePremium).toBe(DEFAULT_CREDIT_ACTION_PRICES.promptRefine.premium);
    expect(CREDIT_COST_BREAKDOWN.wizard).toBe(DEFAULT_CREDIT_ACTION_PRICES.wizard);
    expect(CREDIT_COST_BREAKDOWN.deploy).toBe(DEFAULT_CREDIT_ACTION_PRICES.deployProduction);
  });

  it("locks the Premium generate/refine fallbacks", () => {
    expect(CREDIT_COST_BREAKDOWN.generatePremium).toBe(10);
    expect(CREDIT_COST_BREAKDOWN.refinePremium).toBe(6);
  });
});

describe("resolveCreditActionPrices", () => {
  it("applies stored overrides and leaves untouched actions on the constant", () => {
    const resolved = resolveCreditActionPrices({
      wizard: 20,
      promptCreate: { premium: 14 },
    });
    expect(resolved.wizard).toBe(20);
    expect(resolved.promptCreate.premium).toBe(14);
    expect(resolved.promptCreate.pro).toBe(DEFAULT_CREDIT_ACTION_PRICES.promptCreate.pro);
    expect(resolved.auditBasic).toBe(DEFAULT_CREDIT_ACTION_PRICES.auditBasic);
    expect(toCreditCostBreakdown(resolved).generatePremium).toBe(14);
    expect(toCreditCostBreakdown(resolved).wizard).toBe(20);
    expect(toCreditCostBreakdown(resolved).deploy).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.deployProduction,
    );
  });
});

describe("DEFAULT_CREDIT_ACTION_PRICES (seed for pricing_settings)", () => {
  it("reproduces getCreditCost for every action with no overrides", () => {
    expect(DEFAULT_CREDIT_ACTION_PRICES.promptCreate.premium).toBe(
      getCreditCost("prompt.create", { modelId: "premium" }),
    );
    expect(DEFAULT_CREDIT_ACTION_PRICES.promptRefine.pro).toBe(
      getCreditCost("prompt.refine", { modelId: "pro" }),
    );
    expect(DEFAULT_CREDIT_ACTION_PRICES.wizard).toBe(getCreditCost("wizard.enrich"));
    expect(DEFAULT_CREDIT_ACTION_PRICES.auditBasic).toBe(getCreditCost("audit.basic"));
    expect(DEFAULT_CREDIT_ACTION_PRICES.auditAdvanced).toBe(getCreditCost("audit.advanced"));
    expect(DEFAULT_CREDIT_ACTION_PRICES.deployPreview).toBe(getCreditCost("deploy.preview"));
    expect(DEFAULT_CREDIT_ACTION_PRICES.deployProduction).toBe(getCreditCost("deploy.production"));
    expect(DEFAULT_CREDIT_ACTION_PRICES.openclawTip).toBe(getCreditCost("openclaw.tip"));
  });
});

describe("getCreditCost overrides", () => {
  it("lets an operator-set price win over the constant", () => {
    const overrides: CreditPriceOverrides = {
      promptCreate: { premium: 14 },
      promptRefine: { pro: 2 },
      wizard: 20,
      auditBasic: 0,
      deployProduction: 30,
      openclawTip: 5,
    };
    expect(getCreditCost("prompt.create", { modelId: "premium" }, overrides)).toBe(14);
    expect(getCreditCost("prompt.refine", { modelId: "pro" }, overrides)).toBe(2);
    expect(getCreditCost("wizard.enrich", {}, overrides)).toBe(20);
    expect(getCreditCost("audit.basic", {}, overrides)).toBe(0);
    expect(getCreditCost("deploy.production", {}, overrides)).toBe(30);
    expect(getCreditCost("openclaw.tip", {}, overrides)).toBe(5);
  });

  it("falls back per field, so a partial row cannot zero out untouched actions", () => {
    const overrides: CreditPriceOverrides = { promptCreate: { premium: 14 } };
    expect(getCreditCost("prompt.create", { modelId: "pro" }, overrides)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.promptCreate.pro,
    );
    expect(getCreditCost("audit.advanced", {}, overrides)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.auditAdvanced,
    );
    expect(getCreditCost("deploy.preview", {}, overrides)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.deployPreview,
    );
  });

  it("ignores a value that is not a non-negative integer", () => {
    // A charge must never be NaN, fractional or negative because a row was
    // edited badly — the constant is the safe answer.
    const broken = {
      wizard: Number.NaN,
      auditBasic: -5,
      auditAdvanced: 12.5,
      deployProduction: "20",
      promptCreate: { premium: null },
    } as unknown as CreditPriceOverrides;
    expect(getCreditCost("wizard.enrich", {}, broken)).toBe(DEFAULT_CREDIT_ACTION_PRICES.wizard);
    expect(getCreditCost("audit.basic", {}, broken)).toBe(DEFAULT_CREDIT_ACTION_PRICES.auditBasic);
    expect(getCreditCost("audit.advanced", {}, broken)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.auditAdvanced,
    );
    expect(getCreditCost("deploy.production", {}, broken)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.deployProduction,
    );
    expect(getCreditCost("prompt.create", { modelId: "premium" }, broken)).toBe(
      DEFAULT_CREDIT_ACTION_PRICES.promptCreate.premium,
    );
  });

  it("treats null/undefined overrides as the default price list", () => {
    expect(getCreditCost("wizard.enrich", {}, null)).toBe(DEFAULT_CREDIT_ACTION_PRICES.wizard);
    expect(getCreditCost("wizard.enrich", {}, undefined)).toBe(DEFAULT_CREDIT_ACTION_PRICES.wizard);
  });
});

describe("kostnadsfri första generering (H03, H19)", () => {
  it("gäller Låg, Mellan och Hög men inte Extra hög eller Super", () => {
    expect(isFreeGenerationModelTier({ modelId: "pro" })).toBe(true);
    expect(isFreeGenerationModelTier({ modelId: "max" })).toBe(true);
    expect(isFreeGenerationModelTier({ modelId: "premium" })).toBe(true);
    expect(isFreeGenerationModelTier({ modelId: "ultra" })).toBe(false);
    expect(FREE_GENERATION_MODEL_TIERS).not.toContain("ultra");
    expect(isFreeGenerationModelTier({ modelId: "super" })).toBe(false);
    expect(isFreeGenerationModelTier({ modelId: "ultra-opus" })).toBe(false);
    expect(FREE_GENERATION_MODEL_TIERS).not.toContain("super");
  });

  it("prissätter ett okänt modell-id på reservnivån Mellan, inte på det nya byggets förval", () => {
    expect(getCreditStartRequirement("prompt.refine", { modelId: "okänd-modell" })).toBe(
      getCreditStartRequirement("prompt.refine", { modelId: "max" }),
    );
    expect(getCreditCost("prompt.create", {})).toBe(getCreditCost("prompt.create", { modelId: "max" }));
  });
});

describe("kontots tre första versioner gratis (H25)", () => {
  it("ger ett nytt konto tre kostnadsfria versioner", () => {
    expect(FREE_GENERATION_VERSIONS).toBe(3);
  });

  it("lovar samma antal, ett bygge och två ändringar, upp till Hög", () => {
    expect(FREE_GENERATION_ACCOUNT_PROMISE).toContain("tre första färdiga versioner");
    expect(FREE_GENERATION_ACCOUNT_PROMISE).toContain("ett bygge och två ändringar");
    expect(FREE_GENERATION_ACCOUNT_PROMISE).toContain("upp till nivån Hög");
  });

  it("räknar ned de kvarvarande versionerna och aldrig under noll", () => {
    expect(remainingFreeGenerationVersions({ available: true, used: 0 })).toBe(3);
    expect(remainingFreeGenerationVersions({ available: true, used: 1 })).toBe(2);
    expect(remainingFreeGenerationVersions({ available: true, used: 2 })).toBe(1);
    expect(remainingFreeGenerationVersions({ available: true, used: 5 })).toBe(0);
    expect(remainingFreeGenerationVersions({ available: true, used: Number.NaN })).toBe(3);
  });

  it("ger inga versioner till ett konto vars flagga redan är stängd", () => {
    expect(remainingFreeGenerationVersions({ available: false, used: 0 })).toBe(0);
  });
});

describe("resolveNewBuildDefaultTier (H19 D3, Hög som förval igen 2026-12-11)", () => {
  const highStart = getCreditStartRequirement("prompt.create", { modelId: "premium" });
  const midStart = getCreditStartRequirement("prompt.create", { modelId: "max" });
  const lowStart = getCreditStartRequirement("prompt.create", { modelId: "pro" });

  it("förväljer Hög när saldot når Högs startkrav", () => {
    expect(DEFAULT_MODEL_ID).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: highStart })).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: highStart + 100 })).toBe("premium");
  });

  it("förväljer Hög när den kostnadsfria genereringen finns kvar, oavsett saldo", () => {
    expect(resolveNewBuildDefaultTier({ balance: 0, freeGenerationAvailable: true })).toBe("premium");
  });

  it("förväljer Hög för en ändring direkt efter gratisbygget på nollsaldo (H25)", () => {
    expect(
      resolveNewBuildDefaultTier({ action: "prompt.refine", balance: 0, freeGenerationAvailable: true }),
    ).toBe("premium");
  });

  it("förväljer Hög för kampanjbygget och för testkonton", () => {
    expect(resolveNewBuildDefaultTier({ balance: 0, campaign: true })).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: 0, unlimited: true })).toBe("premium");
  });

  it("sänker till den högsta nivå saldot räcker till: Mellan, sedan Låg", () => {
    expect(resolveNewBuildDefaultTier({ balance: highStart - 1 })).toBe("max");
    expect(resolveNewBuildDefaultTier({ balance: midStart })).toBe("max");
    expect(resolveNewBuildDefaultTier({ balance: midStart - 1 })).toBe("pro");
    expect(resolveNewBuildDefaultTier({ balance: lowStart })).toBe("pro");
  });

  it("förväljer Hög när saldot inte räcker till någon nivå, så saldospärren visar kravet", () => {
    expect(resolveNewBuildDefaultTier({ balance: lowStart - 1 })).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: -3 })).toBe("premium");
  });

  it("förväljer Hög när saldot är okänt", () => {
    expect(resolveNewBuildDefaultTier({})).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: null })).toBe("premium");
    expect(resolveNewBuildDefaultTier({ balance: Number.NaN })).toBe("premium");
  });

  it("räknar med ändringens startkrav när första steget är en förfining", () => {
    const highRefine = getCreditStartRequirement("prompt.refine", { modelId: "premium" });
    expect(resolveNewBuildDefaultTier({ action: "prompt.refine", balance: highRefine })).toBe("premium");
    expect(resolveNewBuildDefaultTier({ action: "prompt.refine", balance: highRefine - 1 })).toBe("max");
  });

  it("följer operatörens prislista", () => {
    const overrides: CreditPriceOverrides = { promptCreate: { premium: highStart + 5 } };
    expect(resolveNewBuildDefaultTier({ balance: highStart, overrides })).toBe("max");
  });

  it("behåller gratisrätten för Hög och reservnivån Mellan för gamla chattar", () => {
    expect(isFreeGenerationModelTier({ modelId: "premium" })).toBe(true);
    expect(LEGACY_FALLBACK_MODEL_ID).toBe("max");
  });
});
