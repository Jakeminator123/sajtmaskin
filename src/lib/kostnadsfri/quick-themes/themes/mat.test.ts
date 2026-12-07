import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { prepareThemedQuickSite, type ThemedProfile } from "../../quick-site-themed";

function page(profile: ThemedProfile) {
  const site = prepareThemedQuickSite(profile)!;
  expect(site.template).toBe("mat");
  expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
  return { site, $: load(renderQuickSiteHtml(site)) };
}

const PUB: ThemedProfile = {
  companyName: "Kajens Pub AB", industry: "Restaurang/Café", registeredOffice: "Örebro",
  businessDescription: "Bolaget ska bedriva restaurangverksamhet, servering av mat och drycker samt evenemang som quiz och livemusik.",
};

describe("mat: menykort, evenemang och besök", () => {
  it("ritar utbudet som ett menykort och ersätter stegen med besöksblocket", () => {
    const { $ } = page(PUB);
    expect($(".hero .art .menu .menu-kicker").text()).toBe("Meny");
    expect($(".hero .art .menu-place").text()).toBe("Örebro");
    expect($(".cards li.dish").length).toBeGreaterThan(0);
    expect($(".cards .menu-note").text()).toContain("i byggaren");
    expect($("section.steps").length).toBe(0);
    const visit = $("section.f-besok");
    expect(visit.find("h3").map((_, el) => $(el).text()).get()).toEqual(["Hitta hit", "Hör av er"]);
    expect(visit.find(".visit").text()).toContain("Örebro");
    // Inga öppettider hittas på: de nämns en gång som något att lägga till.
    expect(visit.text().match(/i byggaren/g)).toHaveLength(1);
    expect(visit.text()).not.toMatch(/\d{1,2}[:.]\d{2}/);
    // Utan ort finns inget att säga om besöket, och stegen visas i stället.
    const nowhere = page({ ...PUB, registeredOffice: null });
    expect(nowhere.$("section.f-besok").length).toBe(0);
    expect(nowhere.$("section.steps").length).toBe(1);
  });

  it("visar bara evenemang som företagets egen text nämner, med dess ord", () => {
    const { $ } = page(PUB);
    expect($("section.f-evenemang .tickets h3").map((_, el) => $(el).text()).get()).toEqual(["Quiz", "Livemusik"]);
    const quiet = page({ ...PUB, businessDescription: "Bolaget ska bedriva restaurangverksamhet och servering av mat." });
    expect(quiet.$("section.f-evenemang").length).toBe(0);
    expect(quiet.$("section.f-besok").length).toBe(1);
  });

  it("ger ren catering beställningsytan men låter ett café med catering behålla bordsbokningen", () => {
    const catering = page({ companyName: "Smakfullt AB", industry: "Catering/Livsmedel", businessDescription: "Bolaget ska bedriva catering och matlagning för företag." });
    expect(catering.site.variant).toBe("catering");
    expect(catering.$("#feature-besok").text()).toBe("Så beställer ni.");
    expect(catering.$(".hero .menu-kicker").text()).toBe("Catering");
    // Temats stödrad («Mat till möten, fester …») är inte företagets ord och ger inga evenemang.
    expect(catering.$(".cards").text()).toContain("Mat till möten, fester och sällskap.");
    expect(catering.$("section.f-evenemang").length).toBe(0);
    const cafe = page({ companyName: "Hörnans Kafé AB", industry: "Restaurang/Café", registeredOffice: "Lund", businessDescription: "Bolaget ska bedriva caféverksamhet och catering." });
    expect(cafe.site.variant).toBeUndefined();
    expect(cafe.$(".f-besok").text()).toContain("bordsbokning");
  });

  it("lovar inte bordsbokning åt evenemangsgårdar och ritar sparade förslag utan variant", () => {
    const venue = page({ companyName: "Gårdens Fest AB", industry: "Event/Turism", businessDescription: "Uthyrning av lokaler för bröllop, fester och konferenser." });
    expect(venue.site.variant).toBe("upplevelse");
    expect(venue.$("#feature-besok").text()).toBe("Planera ert besök.");
    expect(venue.$(".f-besok").text()).not.toContain("bord");
    expect(venue.$(".tickets h3").map((_, el) => venue.$(el).text()).get()).toEqual(["Bröllop", "Fester", "Konferenser"]);
    const { variant: _dropped, ...stored } = venue.site;
    expect(load(renderQuickSiteHtml(stored))(".hero .menu-kicker").text()).toBe("Meny");
  });
});

