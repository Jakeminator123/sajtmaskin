import { load } from "cheerio";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildQuickBuilderFiles } from "../../quick-builder-files";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

const INVENTED = /\d+\s*(?:kr|kronor|:-|år|kvm|m2|m²)\b|\b(?:19|20)\d{2}\b|omdöme|recension|stjärn|öppettid/iu;

const peak = themed({
  companyName: "Peak Living AB", industry: "Fastigheter – Förvaltning", registeredOffice: "Umeå",
  businessDescription: "Bolaget ska äga och förvalta fast egendom samt bedriva uthyrning av bostäder och lokaler till utomstående hyresgäster.",
});

describe("fastighetstemat", () => {
  it("ritar en fasad med en skylt som bär namn och ort", () => {
    expect(peak.template).toBe("fastighet");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...peak, look }));
      expect($(".hero .art .facade svg rect.win").length).toBeGreaterThan(10);
      expect($(".hero .art .plaque-name").text()).toBe("Peak Living");
      expect($(".hero .art .plaque-place").text()).toBe("Umeå");
    }
  });

  it("visar tomma objektkort och vanliga frågor för ett företag som hyr ut", () => {
    const $ = load(renderQuickSiteHtml(peak));
    expect($("#feature-objekt").text()).toBe("Lediga lokaler och bostäder.");
    expect($(".f-objekt .objects li").length).toBe(2);
    expect($(".f-objekt dd").map((_, dd) => $(dd).text()).get().every((value) => value === "–")).toBe(true);
    expect($(".f-hyresgaster details summary").length).toBe(3);
    expect($("details[open]").length).toBe(0);
    expect($(".feature").text()).not.toMatch(INVENTED);
  });

  it("utelämnar hyresgästfrågorna när verksamheten bara förmedlar", () => {
    const broker = themed({ companyName: "Mäklarhuset Norr AB", industry: "Fastigheter – Förmedling", businessDescription: "Bolaget ska bedriva fastighetsförmedling." });
    expect(broker.variant).toBe("formedling");
    const $ = load(renderQuickSiteHtml(broker));
    expect($("#feature-objekt").text()).toBe("Objekt till salu.");
    expect($(".f-hyresgaster").length).toBe(0);
    expect($("#steg-rubrik").text()).toBe("Så går en affär till.");
  });

  it("ger inte uthyrning av inventarier en stödrad om bostäder", () => {
    const site: ThemedQuickSite = { ...peak, offerings: [{ title: "Uthyrning av inventarier", description: "" }] };
    expect(load(renderQuickSiteHtml(site))(".cards li p").text()).not.toMatch(/bostäder/iu);
  });

  it("blir giltig JSX med frågorna som details och summary", () => {
    const page = buildQuickBuilderFiles(peak).find((file) => file.path === "app/page.tsx")!.content;
    expect(page).toContain("<details>");
    const { diagnostics } = ts.transpileModule(page, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true });
    expect(diagnostics).toHaveLength(0);
  });
});
