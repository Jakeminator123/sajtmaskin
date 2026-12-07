import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { prepareThemedQuickSite, type ThemedProfile } from "../../quick-site-themed";

function page(profile: ThemedProfile) {
  const site = prepareThemedQuickSite(profile)!;
  expect(site.template).toBe("handel");
  expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
  const markup = renderQuickSiteHtml(site);
  return { site, markup, $: load(markup) };
}

const titles = ($: ReturnType<typeof load>, selector: string) => $(selector).map((_, el) => $(el).text()).get();

describe("handel: hylla, produktkort och kanaler ur registret", () => {
  it("ger webbutiken en webbutiksruta utan tomma frågor eller butikslöften", () => {
    const { site, $, markup } = page({ companyName: "Leksakslådan AB", industry: "Handel – E-handel/Mode", businessDescription: "Bolaget ska bedriva e-handel med leksaker och presentartiklar." });
    expect(site.variant).toBe("e-handel");
    expect(titles($, ".f-handla .channels h3")).toEqual(["Webbutik", "Fråga oss"]);
    expect($("section.f-fragor").length).toBe(0);
    // Länkar och villkor nämns en gång under kanalerna, inte i varje ruta.
    expect($(".f-handla").text().match(/i byggaren/g)).toHaveLength(1);
    expect(markup).not.toMatch(/kom förbi|Välkommen in/);
    expect($("section.steps").length).toBe(0);
  });

  it("visar butik och försäljning till företag bara när texten säger det", () => {
    const shop = page({ companyName: "Hörnkiosken AB", industry: "Handel – Detalj", businessDescription: "Kiosk- och detaljhandelsverksamhet med tidningar och konfektyr." });
    expect(titles(shop.$, ".channels h3")).toEqual(["Butik", "Fråga oss"]);
    expect(shop.$("section.f-fragor").length).toBe(0);
    const bulk = page({ companyName: "Delgrossen AB", industry: "Handel – Parti/Bildelar", businessDescription: "Partihandel med bildelar och tillbehör." });
    expect(titles(bulk.$, ".channels h3")).toEqual(["För företag", "Fråga oss"]);
  });

  it("fyller hyllan till fyra platser och ger varje kort en plats för produktbild", () => {
    const { site, $ } = page({ companyName: "Hörnkiosken AB", industry: "Handel – Detalj", businessDescription: "Kiosk- och detaljhandelsverksamhet." });
    expect($(".hero .shelf .item").length).toBe(4);
    expect($(".hero .shelf .item.blank .tag").length).toBe(0);
    expect($(".cards .ph").length).toBe(site.offerings.length);
    expect($(".cards .ph").first().attr("aria-hidden")).toBe("true");
  });
});
