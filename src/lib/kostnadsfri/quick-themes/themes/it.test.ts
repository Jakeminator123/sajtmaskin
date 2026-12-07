import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { quickRenderContext, type ThemedQuickSite } from "../../quick-site-themed";
import { itTechTags } from "./it";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

const ai = themed({
  companyName: "Nivora Intelligence AB", industry: "IT – AI/Data", registeredOffice: "Malmö",
  businessDescription: "Bolaget ska bedriva konsultverksamhet inom artificiell intelligens (AI), maskininlärning, datavetenskap och mjukvaruutveckling, samt utveckla AI-baserad mjukvara med fokus på automatisering, integration och beslutsstöd.",
});

describe("IT-temat", () => {
  it("visar företagets egna tjänster och ort som kod i hjälten", () => {
    expect(ai.template).toBe("it");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...ai, look }));
      const code = $(".hero .art .ide-code").text();
      expect(code).toContain(`"${ai.offerings[0].title}"`);
      expect(code).toContain('ort = "Malmö"');
      expect($(".hero .art .seal").length).toBe(0);
    }
  });

  it("taggar bara tekniker som texten nämner och upprepar inte kortens titlar", () => {
    const site: ThemedQuickSite = { ...ai, introduction: "Nivora Intelligence i Malmö.", about: "Nivora Intelligence AB.", offerings: [
      { title: "Artificiell intelligens (AI)", description: "" },
      { title: "Mjukvaruutveckling", description: "Med fokus på automatisering, integration och beslutsstöd." },
    ] };
    const tags = itTechTags(quickRenderContext(site));
    expect(tags).toEqual(["Automatisering", "Integrationer", "Beslutsstöd"]);
    const $ = load(renderQuickSiteHtml(site));
    expect($(".f-teknik .chips li").map((_, li) => $(li).text()).get()).toEqual(tags);
  });

  it("utelämnar taggraden när texten nämner för lite och ritar inga tomma case", () => {
    const thin = themed({ companyName: "Kod i Väst AB", industry: "IT – Webb/Utveckling", businessDescription: "Bolaget ska bedriva systemutveckling." });
    const $ = load(renderQuickSiteHtml(thin));
    expect($(".f-teknik").length).toBe(0);
    expect($(".f-case").length).toBe(0);
    expect($(".feature").length).toBe(0);
  });

  it("ger spelstudior spelrubriker och en projektfil i kodrutan", () => {
    const games = themed({ companyName: "Vredesmood AB", industry: "IT – Spelutveckling", businessDescription: "Bolaget ska bedriva utveckling av digitala spel riktade till PC." });
    expect(games.variant).toBe("spel");
    const $ = load(renderQuickSiteHtml(games));
    expect($("#steg-rubrik").text()).toBe("Från idé till spelbart.");
    expect($(".ide-file").text()).toBe("projekt.ts");
  });
});
