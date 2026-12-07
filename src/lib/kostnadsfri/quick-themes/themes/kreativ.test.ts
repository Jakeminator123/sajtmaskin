import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isQuickSite, renderQuickSiteHtml } from "../../quick-site";
import { prepareThemedQuickSite, type ThemedProfile } from "../../quick-site-themed";

function page(profile: ThemedProfile) {
  const site = prepareThemedQuickSite(profile)!;
  expect(site.template).toBe("kreativ");
  expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
  return { site, $: load(renderQuickSiteHtml(site)) };
}

describe("kreativ: register, arbetsyta och musik", () => {
  it("ger musikföretag skiva och omslag med de egna tjänsterna som bildtext", () => {
    const { site, $ } = page({ companyName: "Ljudvarvet AB", industry: "Kultur/Konst", businessDescription: "Bolaget ska bedriva musikproduktion, ljudinspelning och mixning." });
    expect(site.variant).toBe("musik");
    expect($(".hero .art .record .label").text()).toBe("L");
    expect($(".hero .tracks li").length).toBe(3);
    expect($("section.f-lyssna").length).toBe(0);
    expect($("section.f-arbeten .gallery").hasClass("covers")).toBe(true);
    expect($("section.f-arbeten figcaption strong").map((_, el) => $(el).text()).get()).toEqual(site.offerings.map((item) => item.title).slice(0, 3));
    expect($("section.f-arbeten").text().match(/i byggaren/g)).toHaveLength(1);
  });

  it("ritar tomma omslag utan bildtext och behåller stegen för byråer", () => {
    const { $ } = page({ companyName: "Formverket AB", industry: "Design/Arkitektur", businessDescription: "Bolaget ska bedriva grafisk design." });
    const captions = $("section.f-arbeten figcaption strong").map((_, el) => $(el).text()).get();
    expect(captions).toEqual(["Grafisk design"]);
    expect($("section.f-arbeten figure").length).toBe(3);
    expect($(".hero .frames .frame").length).toBe(3);
    expect($("section.steps").length).toBe(1);
  });

  it("visar sex verk när utbudet räcker och ritar sparade förslag utan variant", () => {
    const { site, $ } = page({ companyName: "Bildbyrån AB", industry: "Foto/Video/Media", businessDescription: "Fotografering, filmproduktion, grafisk design, illustration, animation och reklam." });
    expect(site.offerings.length).toBeGreaterThanOrEqual(5);
    expect($("section.f-arbeten figure").length).toBe(6);
    const music = prepareThemedQuickSite({ companyName: "Ljudvarvet AB", industry: "Kultur/Konst", businessDescription: "Musikproduktion." })!;
    const { variant: _dropped, ...stored } = music;
    const plain = load(renderQuickSiteHtml(stored));
    expect(plain(".hero .frames").length).toBe(1);
    expect(plain("section.f-lyssna").length).toBe(0);
  });
});
