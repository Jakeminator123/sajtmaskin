import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { prepareQuickSite, renderQuickSiteHtml } from "../../quick-site";
import type { ThemedQuickSite } from "../../quick-site-themed";

function themed(profile: Parameters<typeof prepareQuickSite>[0]): ThemedQuickSite {
  const site = prepareQuickSite(profile);
  if (!site || !("look" in site)) throw new Error("Inget temat förslag");
  return site;
}

const INVENTED = /\d+\s*(?:kr|kronor|:-|år|min|minuter)\b|\b(?:19|20)\d{2}\b|omdöme|recension|dygnet runt|öppettid/iu;

const emc = themed({
  companyName: "EMC Transport AB", industry: "Transport/Åkeri", registeredOffice: "Göteborg",
  businessDescription: "Bolaget ska bedriva godstransporter, logistik, distribution samt bud- och transporttjänster.",
});

const fields = (site: ThemedQuickSite) => {
  const $ = load(renderQuickSiteHtml(site));
  return $(".f-forfragan .slip-fields dt").map((_, dt) => $(dt).text()).get();
};

describe("transporttemat", () => {
  it("visar en avgångstavla från orten med företagets tjänster och en väg", () => {
    expect(emc.template).toBe("transport");
    for (const look of [0, 1, 2, 3, 4, 5]) {
      const $ = load(renderQuickSiteHtml({ ...emc, look }));
      expect($(".hero .art .board-label").text()).toBe("Från");
      expect($(".hero .art .board-place").text()).toBe("Göteborg");
      expect($(".hero .art .board-rows .what").map((_, span) => $(span).text()).get()).toEqual(["Godstransporter", "Logistik", "Distribution"]);
      expect($(".hero .art .road .lane").length).toBe(1);
    }
  });

  it("har en tom fraktförfrågan efter tjänsterna", () => {
    const $ = load(renderQuickSiteHtml(emc));
    expect($(".offer").next().is("section.f-forfragan")).toBe(true);
    expect(fields(emc)).toEqual(["Upphämtning", "Leverans", "Gods", "Övrigt"]);
    expect($(".feature").text()).not.toMatch(INVENTED);
  });

  it("anpassar förfrågan och stegen efter taxi, verkstad och bilhandel", () => {
    const taxi = themed({ companyName: "GBN Transport AB", industry: "Taxi", businessDescription: "Taxitrafik för persontransport." });
    expect(taxi.variant).toBe("taxi");
    expect(fields(taxi)).toEqual(["Hämtas", "Till", "När", "Resenärer"]);
    const garage = themed({ companyName: "Motorhuset AB", industry: "Fordon – Verkstad", businessDescription: "Bolaget ska bedriva bilverkstad och reparationer av bilar." });
    expect(garage.variant).toBe("verkstad");
    expect(fields(garage)[0]).toBe("Bil");
    expect(load(renderQuickSiteHtml(garage))("#steg-rubrik").text()).toBe("Så bokar ni.");
    const dealer = themed({ companyName: "Bilhallen Syd AB", industry: "Fordon – Handel", businessDescription: "Bolaget ska bedriva handel med bilar." });
    expect(dealer.variant).toBe("bilhandel");
    expect(load(renderQuickSiteHtml(dealer))(".slip-title").text()).toBe("Intresseanmälan");
  });

  it("visar företagets namn på tavlan när orten saknas", () => {
    const site: ThemedQuickSite = { ...emc, place: undefined };
    const $ = load(renderQuickSiteHtml(site));
    expect($(".board-label").text()).toBe("Företag");
    expect($(".board-place").text()).toBe("EMC Transport");
  });
});
