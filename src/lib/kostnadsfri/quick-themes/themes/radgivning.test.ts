import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";
import { radgivningTitle } from "./radgivning";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

describe("rådgivningstemat", () => {
  it("visar tjänsterna som ett numrerat index utan «Konsultverksamhet inom»", () => {
    expect(radgivningTitle("Konsultverksamhet inom teknisk projektledning")).toBe("Teknisk projektledning");
    expect(radgivningTitle("Rådgivning inom produktstrategi")).toBe("Produktstrategi");
    expect(radgivningTitle("Regulatoriska konsulttjänster till företag")).toBe("Regulatoriska konsulttjänster till företag");
    expect(radgivningTitle("Konsultverksamhet")).toBe("Konsultverksamhet");

    const site = themed({
      companyName: "Milan Bratt Consulting AB", industry: "Konsult – Management", registeredOffice: "Täby",
      businessDescription: "Bolaget ska bedriva konsultverksamhet inom teknisk projektledning, produktledning, systemledning och affärsutveckling.",
    });
    const $ = load(renderQuickSiteHtml(site));
    expect($(".cards li.row").length).toBe(site.offerings.length);
    expect($(".cards h3").first().text()).toBe("Teknisk projektledning");
    expect($(".hero .art .dossier-list li").length).toBeGreaterThan(0);
    // Rådgivning och projekt säger nästan alla; då visas inga uppdragsformer.
    expect($(".f-uppdrag").length).toBe(0);
    expect($(".f-forsta-samtalet .checks li").first().text()).toBe("Var ni står i dag");
  });

  it("visar uppdragsformer när texten nämner mer än rådgivning och projekt", () => {
    const site = themed({
      companyName: "Interim Partner AB", industry: "Konsult – Management",
      businessDescription: "Bolaget ska bedriva rådgivning, interimsuppdrag och utbildning inom ledarskap.",
    });
    const $ = load(renderQuickSiteHtml(site));
    expect($(".f-uppdrag .forms dt").map((_, dt) => $(dt).text()).get()).toEqual(["Rådgivning", "Interimsuppdrag", "Utbildning"]);
  });

  it("väljer undertyp och checklista för redovisning, juridik och regulatoriskt arbete", () => {
    const books = themed({ companyName: "Siffror AB", industry: "Ekonomi/Redovisning/Revision", businessDescription: "Bolaget ska bedriva redovisning och bokföring." });
    expect(books.variant).toBe("ekonomi");
    expect(load(renderQuickSiteHtml(books))(".f-forsta-samtalet .checks").text()).toContain("bokslut");
    const law = themed({ companyName: "Paragraf AB", industry: "Juridik", businessDescription: "Bolaget ska bedriva juridisk rådgivning." });
    expect(law.variant).toBe("juridik");
    const pharma = themed({ companyName: "Lena Regulatory Consulting AB", industry: "Konsult – Teknik/Industri", businessDescription: "Bolaget ska erbjuda regulatoriska konsulttjänster till företag inom läkemedel." });
    expect([pharma.template, pharma.variant]).toEqual(["radgivning", "regulatorisk"]);
    expect(load(renderQuickSiteHtml(pharma))(".f-forsta-samtalet .checks").text()).toContain("marknader");
  });

  it("ger en eller två tjänster en plats för fler", () => {
    const site = themed({ companyName: "Forest Yard Group AB", industry: "Konsult – Management", businessDescription: "Bolaget ska bedriva konsultverksamhet." });
    const $ = load(renderQuickSiteHtml(site));
    expect($(".cards li.add").length).toBe(1);
  });
});
