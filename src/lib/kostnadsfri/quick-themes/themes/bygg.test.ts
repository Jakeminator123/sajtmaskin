import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isQuickSite, prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

// Priser, år, omdömen och öppettider får aldrig stå i temats egna delar.
const INVENTED = /\d+\s*(?:kr|kronor|:-|år)\b|\b(?:19|20)\d{2}\b|omdöme|recension|stjärn|öppettid|certifierad|garanti/iu;

const td = themed({
  companyName: "TD Byggservice AB", industry: "Bygg/Entreprenad", registeredOffice: "Ånge", orgNumber: "559603-7944",
  businessDescription: "Bolaget ska bedriva byggverksamhet, nybyggnation, ombyggnation och renovering samt därmed förenlig verksamhet.",
});

describe("byggtemat", () => {
  it("ritar en ritning med monogram, egna tjänster och ort i hjälten i alla utseenden", () => {
    expect(td.template).toBe("bygg");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...td, look }));
      expect($(".hero .art .drawing svg").length).toBe(1);
      expect($(".hero .art .stamp .seal").text()).toBe("TD");
      expect($(".hero .art .stamp").text()).toContain("Byggverksamhet · Nybyggnation · Ombyggnation");
      expect($(".hero .art .stamp").text()).toContain("Ånge");
    }
  });

  it("har en checklista inför offerten efter tjänsterna och inga tomma bildramar", () => {
    const $ = load(renderQuickSiteHtml(td));
    expect($(".offer").next().is("section.f-offert")).toBe(true);
    expect($(".f-offert .checks li").length).toBe(5);
    expect($(".f-projekt").length).toBe(0);
    expect($("figure").length).toBe(0);
    expect($(".feature").text()).not.toMatch(INVENTED);
    expect($("section.steps h3").map((_, h3) => $(h3).text()).get()).toEqual(["Hör av er", "Offert", "Utförande"]);
  });

  it("väljer undertyp för VVS, el och måleri utan att rubriken hittar på något", () => {
    expect(themed({ companyName: "Rörfusion Syd AB", industry: "VVS/Energi", businessDescription: "VVS- /VVS Industriverksamhet." }).variant).toBe("vvs");
    expect(themed({ companyName: "Norra El AB", industry: "El/Automation", businessDescription: "Bolaget ska bedriva elinstallationer." }).variant).toBe("el");
    expect(themed({ companyName: "Färg & Form AB", industry: "Bygg – Tak/Golv/Plattsättning", businessDescription: "Golvläggning och plattsättning." }).variant).toBe("maleri");
    // Måleri i verksamhetstexten gör inte ett allmänt byggföretag till målare.
    expect(themed({ companyName: "Din bygg AB", industry: "Bygg/Entreprenad", businessDescription: "Bygg- och renoveringsarbeten, snickerier och målning." }).variant).toBeUndefined();
  });

  it("visar ett sparat byggförslag utan undertyp och med okänd undertyp", () => {
    const { variant: _variant, ...stored } = themed({ companyName: "Rörfusion Syd AB", industry: "VVS/Energi", businessDescription: "VVS-arbeten." });
    for (const site of [stored, { ...stored, variant: "finns-inte" }]) {
      expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
      expect(load(renderQuickSiteHtml(site))(".f-offert").length).toBe(1);
    }
  });
});
