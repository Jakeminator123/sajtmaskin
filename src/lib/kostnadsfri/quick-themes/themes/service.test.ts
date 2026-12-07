import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

const INVENTED = /\d+\s*(?:kr|kronor|:-|år|%)|\b(?:19|20)\d{2}\b|omdöme|recension|rut-avdrag|nöjd/iu;

const msm = themed({
  companyName: "MSM Städ AB", industry: "Fastighetsservice/Städ", registeredOffice: "Mjölby",
  businessDescription: "Bolaget ska bedriva hemstädning, kontorsstädning, flyttstädning och storstädning samt fönsterputsning.",
});

describe("servicetemat", () => {
  it("visar företagets egna tjänster som en checklista i hjälten", () => {
    expect(msm.template).toBe("service");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...msm, look }));
      expect($(".hero .art .clip-list li").map((_, li) => $(li).text()).get()).toEqual(msm.offerings.slice(0, 4).map((item) => item.title));
      expect($(".hero .art .clip-name").text()).toBe("MSM Städ");
      expect($(".hero .art .clip-place").text()).toBe("Mjölby");
    }
  });

  it("frågar hur ofta kunden behöver hjälp utan priser eller löften", () => {
    const $ = load(renderQuickSiteHtml(msm));
    expect($(".offer").next().is("section.f-upplagg")).toBe(true);
    expect($(".plans h3").map((_, h3) => $(h3).text()).get()).toEqual(["Enstaka uppdrag", "Återkommande", "Vid behov"]);
    expect($(".feature").text()).not.toMatch(INVENTED);
  });

  it("ger olika städtjänster olika stödrader", () => {
    const lines = load(renderQuickSiteHtml(msm))(".cards li p").map((_, p) => load(p).text()).get();
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("ger bevakning egna rubriker och steg", () => {
    const guard = themed({ companyName: "Vakt i Väst AB", industry: "Säkerhet/Bevakning", businessDescription: "Bolaget ska bedriva bevakning och larmutryckning." });
    expect(guard.variant).toBe("bevakning");
    const $ = load(renderQuickSiteHtml(guard));
    expect($("body").hasClass("v-bevakning")).toBe(true);
    expect($("section.steps h3").eq(1).text()).toBe("Genomgång");
  });
});
