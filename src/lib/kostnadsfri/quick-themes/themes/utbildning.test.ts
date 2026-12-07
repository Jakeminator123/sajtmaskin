import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

describe("utbildningstemat", () => {
  it("visar en innehållsförteckning i hjälten och målgrupper som texten nämner", () => {
    const site = themed({
      companyName: "Kunskapsverket AB", industry: "Utbildning/Coaching", registeredOffice: "Umeå",
      businessDescription: "Bolaget ska bedriva utbildning och föreläsningar för företag, föreningar och kommuner.",
    });
    expect(site.variant).toBeUndefined();
    const $ = load(renderQuickSiteHtml(site));
    expect($(".hero .art .note-head").text()).toBe("Innehåll");
    expect($(".hero .art .note-list li").length).toBeGreaterThan(0);
    expect($(".f-for-vem .chips li").map((_, li) => $(li).text()).get()).toEqual(["Föreningar", "Företag", "Kommuner"]);
    // Ingen kalender utan datum: en lista över vad en förfrågan brukar behöva i stället.
    expect($(".f-tillfallen").length).toBe(0);
    expect($(".f-forfragan .checks li").length).toBe(4);
    expect($("body").text()).not.toContain("Inga datum");
  });

  it("väljer coach bara när verksamhetstexten säger det, inte för etiketten", () => {
    const label = themed({ companyName: "Fimmel AB", industry: "Utbildning/Coaching", businessDescription: "Bolaget ska bedriva utveckling av egna programvaror." });
    expect(label.variant).toBeUndefined();
    expect(load(renderQuickSiteHtml(label))(".f-forfragan").length).toBe(1);
    const coach = themed({ companyName: "CLAIM Studio AB", industry: "Utbildning/Coaching", businessDescription: "Verksamheten bedriver coachning och föreläsningar." });
    expect(coach.variant).toBe("coach");
  });

  it("ger bemanning två vägar in utan platshållare", () => {
    const site = themed({ companyName: "Rätt Folk AB", industry: "Bemanning/Rekrytering", businessDescription: "Bolaget ska bedriva rekrytering och uthyrning av personal samt utbildning." });
    expect(site.variant).toBe("bemanning");
    const $ = load(renderQuickSiteHtml(site));
    expect($(".f-tva-vagar .way h3").map((_, h3) => $(h3).text()).get()).toEqual(["För arbetsgivare", "För kandidater"]);
    expect($(".f-forfragan").length).toBe(0);
    expect($(".f-tva-vagar").text()).not.toContain("byggaren");
    expect($(".hero .art .note-head").text()).toBe("Det här gör vi");
  });
});
