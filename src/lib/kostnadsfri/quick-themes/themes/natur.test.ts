import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { prepareThemedQuickSite, type ThemedProfile } from "../../quick-site-themed";

function page(profile: ThemedProfile) {
  const site = prepareThemedQuickSite(profile)!;
  expect(site.template).toBe("natur");
  expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
  return { site, $: load(renderQuickSiteHtml(site)) };
}

const features = ($: ReturnType<typeof load>) => $("section.feature").map((_, el) => $(el).attr("class")).get();

describe("natur: landskap och hitta hit", () => {
  it("ger stall och gårdar en karta med orten och de allmänna stegen", () => {
    const { site, $ } = page({ companyName: "Stall Ängen AB", industry: "Lantbruk/Häst", registeredOffice: "Tjörn", businessDescription: "Bolaget ska bedriva travsport och träning av travhästar." });
    expect(site.variant).toBeUndefined();
    expect(features($)).toEqual(["feature f-hitta-hit"]);
    expect($(".map .map-label").text()).toBe("Tjörn");
    expect($("#feature-hitta-hit").text()).toBe("Hitta till oss i Tjörn.");
    expect($(".find-place").text()).toBe("Vi finns i Tjörn.");
    expect($(".f-hitta-hit").text().match(/i byggaren/g)).toHaveLength(1);
    expect($("section.steps").length).toBe(1);
    expect($(".hero .scene .ridge").length).toBe(3);
  });

  it("väljer båtliv, djuromsorg och klinik efter företagets text", () => {
    const boat = page({ companyName: "Viksvarvet AB", industry: "Sjöfart/Marin", businessDescription: "Service av båtar, sjösättning och vinterförvaring." });
    expect(boat.site.variant).toBe("marin");
    expect(boat.$(".hero .scene").hasClass("water")).toBe(true);
    expect(features(boat.$)).toEqual(["feature f-hitta-hit"]);

    // Ett hunddagis är omsorg, inte sjukvård, även när branschen heter Djurvård/Veterinär.
    const daycare = page({ companyName: "Tassarna AB", industry: "Djurvård/Veterinär", businessDescription: "Hunddagis och djurvård." });
    expect(daycare.site.variant).toBe("djuromsorg");
    const clinic = page({ companyName: "Hästkliniken Syd AB", industry: "Djurvård/Veterinär", businessDescription: "Veterinärmedicinsk verksamhet med diagnostik och kirurgi." });
    expect(clinic.site.variant).toBe("klinik");
    for (const { $ } of [daycare, clinic]) {
      expect(features($)).toEqual(["feature f-hitta-hit"]);
      expect($("section.steps").length).toBe(1);
    }
    expect(clinic.$("#steg-rubrik").text()).toBe("Så bokar ni.");
  });

  it("ger konsulter stegen utan karta och klarar förslag utan ort", () => {
    const consult = page({ companyName: "Agrolab AB", industry: "Lantbruk/Häst", businessDescription: "Konsultverksamhet och forskning inom växtskydd." });
    expect(consult.site.variant).toBe("konsult");
    expect(features(consult.$)).toEqual([]);
    expect(consult.$("section.steps").length).toBe(1);
    const nowhere = page({ companyName: "Skogsgläntan AB", industry: "Sport/Fritid", businessDescription: "Friluftsaktiviteter och vandring." });
    expect(nowhere.site.place).toBeUndefined();
    expect(nowhere.$("#feature-hitta-hit").text()).toBe("Hitta till oss.");
    expect(nowhere.$(".map .map-label").text()).toBe("Skogsgläntan");
  });
});
