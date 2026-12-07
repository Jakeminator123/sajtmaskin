import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { quickRenderContext, type ThemedQuickSite } from "../../quick-site-themed";
import { industriAreas } from "./industri";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

const INVENTED = /\d+\s*(?:kr|kronor|:-|år|ton|mm)\b|\b(?:19|20)\d{2}\b|omdöme|recension|ISO\s*\d/iu;

const jlb = themed({
  companyName: "JLB Industriteknik AB", industry: "Industri/Tillverkning", registeredOffice: "Skövde",
  businessDescription: "Bolaget ska bedriva konsultverksamhet och service, reparation och underhåll inom industri och automation samt snickeri- och byggverksamhet.",
});

describe("industritemat", () => {
  it("ritar en detalj och en typskylt med namn, inriktning och ort", () => {
    expect(jlb.template).toBe("industri");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...jlb, look }));
      expect($(".hero .art .part svg circle.hole").length).toBe(6);
      const plate = $(".hero .art .plate dd").map((_, dd) => $(dd).text()).get();
      expect(plate).toEqual(["JLB Industriteknik", jlb.offerings[0].title, "Skövde"]);
      expect($("body").hasClass("upper")).toBe(false);
    }
  });

  it("fyller specifikationen bara med registrets uppgifter och nämner resten en gång", () => {
    const $ = load(renderQuickSiteHtml(jlb));
    expect($(".offer").next().is("section.f-specifikation")).toBe(true);
    const values = $(".spec dd").map((_, dd) => $(dd).text()).get();
    expect(values[0]).toBe(jlb.offerings[0].title);
    expect(values.at(-1)).toBe("Skövde");
    expect($(".spec").text()).not.toContain("byggaren");
    expect($(".f-specifikation").text().match(/i byggaren/g)).toHaveLength(1);
    expect($(".feature").text()).not.toMatch(INVENTED);
  });

  it("räknar bara upp områden som registertexten nämner, och bara när de är minst två", () => {
    expect(industriAreas(quickRenderContext(jlb))).toEqual(["Bygg", "Automation", "Konsulttjänster"]);
    expect(load(renderQuickSiteHtml(jlb))(".f-omraden .chips li").length).toBe(3);
    const plain = themed({ companyName: "Plåt i Norr AB", industry: "Industri/Tillverkning", businessDescription: "Bolaget ska bedriva tillverkning av plåtdetaljer." });
    expect(load(renderQuickSiteHtml(plain))(".f-omraden").length).toBe(0);
  });

  it("ger produktbolag och maskinuthyrning egna rubriker, steg och specifikation", () => {
    const puzzles = themed({ companyName: "Svenska Pusselförlaget AB", industry: "Industri/Tillverkning", businessDescription: "Utveckling, tillverkning och försäljning av pussel och spel." });
    expect(puzzles.variant).toBe("produkt");
    let $ = load(renderQuickSiteHtml(puzzles));
    expect($("#feature-specifikation").text()).toBe("Om produkterna.");
    expect($("#steg-rubrik").text()).toBe("Från fråga till leverans.");
    const rental = themed({ companyName: "Hyr Maskin AB", industry: "Uthyrning – Maskiner/Utrustning", businessDescription: "Bolaget ska bedriva uthyrning av maskiner och utrustning." });
    expect(rental.variant).toBe("uthyrning");
    $ = load(renderQuickSiteHtml(rental));
    expect($(".spec dt").first().text()).toBe("Utrustning");
  });
});
