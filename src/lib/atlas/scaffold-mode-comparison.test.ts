import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScaffoldModeComparison } from "@/components/atlas/scaffold-mode-comparison";
import { describe, expect, it } from "vitest";
import { inferCapabilities } from "@/lib/gen/capability-inference";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { serializeScaffoldForPrompt } from "@/lib/gen/scaffolds/serialize";
import { buildScaffoldModeComparison } from "./scaffold-mode-comparison";

describe("scaffold mode comparison", () => {
  it("compares the real serializer with shared inputs and retains the separate engine receipt", () => {
    const scaffold = getScaffoldById("ecommerce")!;
    const routePlan: RoutePlan = {
      provenance: { primarySource: "prompt", sources: ["prompt"] },
      siteType: "brochure",
      reason: "One-page shop",
      routes: [{ path: "/", name: "Butik", intent: "Startsida", required: true }],
    };
    const common = {
      generationMode: "init",
      contextPolicy: "normal",
      routePlan,
      capabilities: inferCapabilities("En liten webbutik"),
    } as const;
    const actualContext = serializeScaffoldForPrompt(scaffold, "structural", {
      ...common,
      maxChars: 18_000,
    });
    const comparison = buildScaffoldModeComparison(scaffold, {
      ...common,
      actualMode: "structural",
      actualContext,
      comparisonBudgetChars: 6_000,
    });

    expect(comparison.actualContextChars).toBe(actualContext.length);
    expect(comparison.actualMode).toBe("structural");
    expect(comparison.plannedRoutes).toEqual(["/"]);
    expect(comparison.samples.map((sample) => sample.mode)).toEqual([
      "inspirational",
      "structural",
    ]);
    for (const sample of comparison.samples) {
      const expected = serializeScaffoldForPrompt(scaffold, sample.mode, {
        ...common,
        maxChars: 6_000,
      });
      expect(sample.chars).toBe(expected.length);
      expect(sample.directive).toBeTruthy();
      expect(expected.replace(/\*\*/g, "")).toContain(sample.directive);
      expect(sample.fileEvidence.length).toBeGreaterThan(0);
      for (const entry of sample.fileEvidence) expect(expected).toContain(entry);
    }
    const withoutReceipt = buildScaffoldModeComparison(scaffold, {
      ...common,
      actualMode: null,
      comparisonBudgetChars: 6_000,
    });
    expect(withoutReceipt.actualContextChars).toBeNull();
    expect(withoutReceipt.actualMode).toBeNull();
    expect(withoutReceipt.samples).toEqual(comparison.samples);

    const offlineHtml = renderToStaticMarkup(
      createElement(ScaffoldModeComparison, {
        comparison: withoutReceipt,
      }),
    );
    expect(offlineHtml.match(/data-scaffold-mode=/g)).toHaveLength(2);
    expect(offlineHtml).toContain('data-scaffold-mode="inspirational"');
    expect(offlineHtml).toContain('data-scaffold-mode="structural"');
    expect(offlineHtml).toContain("båda lägena som lokala prov");
    expect(offlineHtml).not.toContain("Motorn valde");
    const actualHtml = renderToStaticMarkup(createElement(ScaffoldModeComparison, { comparison }));
    expect(actualHtml).toContain("Motorn valde <strong>Behåll grundstrukturen</strong>");
  });
});
