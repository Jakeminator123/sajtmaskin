import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

describe("vårdtemat", () => {
  it("visar en salongsmeny där priserna nämns en gång, aldrig som siffror", () => {
    const site = themed({
      companyName: "Joline Estetik AB", industry: "Frisör/Skönhet", registeredOffice: "Helsingborg",
      businessDescription: "Bolaget ska bedriva ansiktsbehandlingar, hårklippning och hårfärgning.",
    });
    const $ = load(renderQuickSiteHtml(site));
    expect($(".hero .art .arch-label").text()).toBe("Behandlingar");
    expect($(".cards li.item").length).toBe(site.offerings.length);
    expect($(".cards .price").length).toBe(0);
    expect($(".cards").text().match(/i byggaren/g)).toHaveLength(1);
    expect($(".cards").text()).not.toMatch(/\d+\s*(?:kr|:-|sek)/iu);
    const rows = $(".f-besok .visit-rows div").map((_, row) => $(row).text()).get();
    expect(rows).toEqual(["OrtHelsingborg"]);
    expect($(".f-besok").text().match(/i byggaren/g)).toHaveLength(1);
  });

  it("ger kurser målgrupper ur texten och praktisk information", () => {
    const site = themed({
      companyName: "Griseklimpen AB", industry: "Hälsa – Kropp",
      businessDescription: "Bolaget ska bedriva simskoleverksamhet för allmänhet, föreningar, skolor och företag samt danskurser.",
    });
    expect(site.variant).toBe("kurs");
    const $ = load(renderQuickSiteHtml(site));
    expect($(".hero .art .arch-label").text()).toBe("Kurser");
    expect($(".cards").text()).toContain("Fler rader och tider lägger ni till i byggaren.");
    expect($(".f-for-vem .chips li").map((_, li) => $(li).text()).get()).toEqual(["Allmänheten", "Föreningar", "Skolor", "Företag"]);
    // Utan ort finns inget att visa i besöksrutan, och den utelämnas.
    expect($(".f-besok").length).toBe(0);
    const placed = load(renderQuickSiteHtml({ ...site, place: "Varberg" }));
    expect(placed("#feature-besok").text()).toBe("Bra att veta innan första gången.");
  });

  it("väljer omsorg bara när verksamhetstexten säger det, och då utan priser", () => {
    const therapy = themed({ companyName: "Essais AB", industry: "Vård/Omsorg", businessDescription: "Bolaget ska bedriva psykoterapi och samtalsstöd." });
    expect(therapy.variant).toBeUndefined();
    const care = themed({ companyName: "Trygga Händer AB", industry: "Vård/Omsorg", businessDescription: "Bolaget ska bedriva hemtjänst och personlig assistans." });
    expect(care.variant).toBe("omsorg");
    const $ = load(renderQuickSiteHtml(care));
    expect($(".cards .price").length).toBe(0);
    expect($(".hero .art .arch-label").text()).toBe("Tjänster");
    expect($("section.steps h2").text()).toBe("Så kommer ni igång.");
  });
});
