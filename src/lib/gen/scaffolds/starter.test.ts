import { describe, expect, it, vi } from "vitest";
import { getVariantsForScaffold } from "../scaffold-variants/registry";
import { getAllScaffolds } from "./registry";
import {
  briefStarterCacheKey,
  briefStarterPlacement,
  briefStarterSchema,
  formatStarterCatalogForBrief,
  isBriefStarterRequested,
  logStarterShadow,
  offersKeywordVariantShortlist,
  planStarter,
  readBriefStarter,
  shouldRequestBriefStarter,
  starterScaffolds,
  starterSelectionMeta,
  starterVariantForScaffold,
} from "./starter";
import { SCAFFOLD_OFF_BASELINE_ID } from "./types";

const mode = (value: "keyword" | "shadow" | "interpretation") => () => value;

function firstVariant(scaffoldId: string) {
  const variant = getVariantsForScaffold(scaffoldId as never)[0];
  if (!variant) throw new Error(`no variants for ${scaffoldId}`);
  return variant;
}

describe("starter catalog (plan 2026-12-08 §5.3, PR-7)", () => {
  it("lists every Auto scaffold and its variants from the registries, never the off baseline", () => {
    const catalog = formatStarterCatalogForBrief();
    expect(starterScaffolds().map(({ id }) => id)).not.toContain(SCAFFOLD_OFF_BASELINE_ID);
    for (const scaffold of getAllScaffolds()) {
      if (scaffold.id === SCAFFOLD_OFF_BASELINE_ID) {
        expect(catalog).not.toContain(`- ${scaffold.id}:`);
        continue;
      }
      expect(catalog).toContain(`- ${scaffold.id}: ${scaffold.label}`);
      for (const variant of getVariantsForScaffold(scaffold.id)) {
        expect(catalog).toContain(`  - ${variant.id} · ${variant.label}`);
      }
    }
  });

  it("tells the model that a subject is not a structure", () => {
    expect(formatStarterCatalogForBrief()).toMatch(/does not decide the starter on its own/);
  });

  it("keeps the provider schema loose so one invented id cannot fail the whole brief", () => {
    const schema = briefStarterSchema();
    expect(schema.safeParse({ scaffoldId: "portfolio", variantId: null, reason: "Visar verk." }).success).toBe(true);
    // Providers without strict mode would reject the brief on an enum miss;
    // readBriefStarter drops the id instead.
    expect(schema.safeParse({ scaffoldId: "webshop", variantId: null, reason: "x" }).success).toBe(true);
    expect(readBriefStarter({ starter: { scaffoldId: "webshop", variantId: null } }).scaffold).toBeNull();
    expect(schema.safeParse({ scaffoldId: "x".repeat(65), variantId: null, reason: "x" }).success).toBe(false);
  });

  it("lets only an interpreted variant pull visualDirection toward the starter", () => {
    const variantOnly = (point: string) => point === "variantSelection" ? "interpretation" as const : "keyword" as const;
    expect(formatStarterCatalogForBrief({ mode: variantOnly })).toMatch(/Keep `visualDirection` coherent/);
    expect(formatStarterCatalogForBrief({ mode: mode("interpretation") })).toMatch(/Keep `visualDirection` coherent/);
    const scaffoldOnly = (point: string) => point === "scaffoldSelection" ? "interpretation" as const : "shadow" as const;
    expect(formatStarterCatalogForBrief({ mode: scaffoldOnly })).not.toMatch(/visualDirection/);
  });

  it("puts the starter in the brief only when a point is interpreted; pure shadow uses its own call", () => {
    expect(briefStarterPlacement({ mode: mode("shadow") })).toBe("separate");
    expect(briefStarterPlacement({ mode: mode("keyword") })).toBe("separate");
    expect(briefStarterPlacement({ mode: (point) => point === "scaffoldSelection" ? "interpretation" : "shadow" })).toBe("brief");
    expect(briefStarterPlacement({ mode: (point) => point === "variantSelection" ? "interpretation" : "keyword" })).toBe("brief");
    const standalone = formatStarterCatalogForBrief({ mode: mode("interpretation"), standalone: true });
    expect(standalone).toMatch(/fill `starter` only/);
    expect(standalone).not.toMatch(/visualDirection/);
  });

  it("keys the brief cache by how the catalog may shape the brief", () => {
    const keys = new Set([
      briefStarterCacheKey({ mode: mode("shadow") }),
      briefStarterCacheKey({ mode: mode("interpretation") }),
      briefStarterCacheKey({ mode: (point) => point === "scaffoldSelection" ? "interpretation" : "shadow" }),
    ]);
    expect(keys.size).toBe(3);
    expect(briefStarterCacheKey({ mode: mode("shadow") })).toMatch(/^v2:/);
  });
});

describe("readBriefStarter", () => {
  it("returns the validated scaffold and a variant of that scaffold", () => {
    const variant = firstVariant("portfolio");
    const choice = readBriefStarter({ starter: { scaffoldId: "portfolio", variantId: variant.id, reason: "r" } });
    expect(choice.scaffold?.id).toBe("portfolio");
    expect(choice.variant?.id).toBe(variant.id);
    expect(choice.dropped).toEqual([]);
  });

  it("drops a variant that belongs to another scaffold, but keeps the scaffold", () => {
    const other = firstVariant("ecommerce");
    const choice = readBriefStarter({ starter: { scaffoldId: "portfolio", variantId: other.id, reason: "r" } });
    expect(choice.scaffold?.id).toBe("portfolio");
    expect(choice.variant).toBeNull();
    expect(choice.dropped).toEqual(["unknown:variant_not_in_scaffold"]);
  });

  it("never echoes a model string outside the catalog", () => {
    const choice = readBriefStarter({ starter: { scaffoldId: "Kunden Anna Svensson", variantId: "hemlig text", reason: "r" } });
    expect(choice.scaffold).toBeNull();
    expect(choice.dropped).toEqual(["unknown:unknown_scaffold", "unknown:no_scaffold"]);
    expect(JSON.stringify(choice.dropped)).not.toMatch(/Anna|hemlig/);
  });

  it("drops the off baseline and a scaffold the explicit build intent does not allow", () => {
    expect(readBriefStarter({ starter: { scaffoldId: SCAFFOLD_OFF_BASELINE_ID, variantId: null } }).scaffold).toBeNull();
    const appOnly = getAllScaffolds().find((scaffold) =>
      scaffold.id !== SCAFFOLD_OFF_BASELINE_ID && !scaffold.allowedBuildIntents.includes("website"));
    expect(appOnly).toBeDefined();
    const choice = readBriefStarter({ starter: { scaffoldId: appOnly!.id, variantId: null } }, { buildIntent: "website" });
    expect(choice.scaffold).toBeNull();
    expect(choice.dropped).toEqual([`${appOnly!.id}:intent_mismatch`]);
    expect(readBriefStarter({ starter: { scaffoldId: appOnly!.id, variantId: null } }).scaffold?.id).toBe(appOnly!.id);
  });

  it("reports nothing when the brief has no starter, and a parse failure for a malformed one", () => {
    expect(readBriefStarter({})).toEqual({ scaffold: null, variant: null, dropped: [] });
    expect(readBriefStarter(null).dropped).toEqual([]);
    expect(readBriefStarter({ starter: "portfolio" }).dropped).toEqual(["*:unparsed"]);
  });

  it("keeps the starter variant only for the scaffold the build actually uses", () => {
    const variant = firstVariant("portfolio");
    const choice = readBriefStarter({ starter: { scaffoldId: "portfolio", variantId: variant.id } });
    expect(starterVariantForScaffold(choice, "portfolio")?.id).toBe(variant.id);
    expect(starterVariantForScaffold(choice, "landing-page")).toBeNull();
  });
});

describe("the switch", () => {
  it("asks the brief for a starter only when a starter point leaves today's path", () => {
    expect(isBriefStarterRequested({ mode: mode("keyword") })).toBe(false);
    expect(isBriefStarterRequested({ mode: mode("shadow") })).toBe(true);
    expect(isBriefStarterRequested({ mode: (point) => point === "variantSelection" ? "interpretation" : "keyword" })).toBe(true);
  });

  it("asks only a first build in Scaffold: Auto, never for a click, Scaffold: Av or a template", () => {
    const on = { mode: mode("shadow") };
    expect(shouldRequestBriefStarter({}, on)).toBe(true);
    expect(shouldRequestBriefStarter({ scaffoldMode: "auto", buildIntent: "website" }, on)).toBe(true);
    expect(shouldRequestBriefStarter({ scaffoldMode: "off" }, on)).toBe(false);
    expect(shouldRequestBriefStarter({ scaffoldMode: "manual" }, on)).toBe(false);
    expect(shouldRequestBriefStarter({ scaffoldId: "portfolio" }, on)).toBe(false);
    expect(shouldRequestBriefStarter({ buildIntent: "template" }, on)).toBe(false);
    expect(shouldRequestBriefStarter({}, { mode: mode("keyword") })).toBe(false);
  });

  it("offers the keyword shortlist except when the variant point is interpreted", () => {
    expect(offersKeywordVariantShortlist({ mode: mode("keyword") })).toBe(true);
    expect(offersKeywordVariantShortlist({ mode: mode("shadow") })).toBe(true);
    expect(offersKeywordVariantShortlist({ mode: mode("interpretation") })).toBe(false);
  });

  it("does not read a starter on follow-ups or on today's path", () => {
    const brief = { starter: { scaffoldId: "portfolio", variantId: null } };
    expect(planStarter("scaffoldSelection", { brief, firstBuild: false }, { mode: mode("interpretation") }).mode).toBe("keyword");
    expect(planStarter("scaffoldSelection", { brief, firstBuild: true }, { mode: mode("keyword") }).choice.scaffold).toBeNull();
    const plan = planStarter("scaffoldSelection", { brief, firstBuild: true }, { mode: mode("interpretation") });
    expect(plan).toMatchObject({ mode: "interpretation", briefHasStarter: true });
    expect(plan.choice.scaffold?.id).toBe("portfolio");
  });

  it("marks a starter selection so receipts can tell it from the matchers", () => {
    const portfolio = getAllScaffolds().find(({ id }) => id === "portfolio")!;
    expect(starterSelectionMeta(portfolio)).toMatchObject({
      selectedScaffold: "portfolio", selectionMethod: "interpretation", selectionConfidence: "high",
    });
  });
});

describe("logStarterShadow", () => {
  it("logs ids only, with the brief or the fallback as source", () => {
    const log = vi.fn();
    const diff = logStarterShadow(
      { point: "scaffoldSelection", today: "landing-page", interpretation: "portfolio", briefHasStarter: true, dropped: [] },
      { mode: () => "shadow", log },
    );
    expect(diff).toMatchObject({
      point: "scaffoldSelection", source: "brief", keywordOnly: ["landing-page"], interpretationOnly: ["portfolio"], same: false,
    });
    expect(log).toHaveBeenCalledWith("[interpretation] diff", diff);

    const fallback = logStarterShadow(
      { point: "variantSelection", today: "a", interpretation: null, briefHasStarter: false, dropped: [] },
      { mode: () => "shadow", log },
    );
    expect(fallback).toMatchObject({ source: "fallback", keywordOnly: ["a"], interpretationOnly: [] });
  });

  it("stays silent outside shadow", () => {
    const log = vi.fn();
    expect(logStarterShadow(
      { point: "scaffoldSelection", today: "a", interpretation: "b", briefHasStarter: true, dropped: [] },
      { mode: () => "interpretation", log },
    )).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });
});
