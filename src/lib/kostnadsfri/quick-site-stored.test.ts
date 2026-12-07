import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildQuickBuilderFiles } from "./quick-builder-files";
import { isQuickSite, renderQuickSiteHtml } from "./quick-site";

// Förslag som de sparades i databasen före de nya temadelarna: skapade med
// prepareQuickSite på a972a8259 och inklistrade som JSON. De saknar `variant`
// och har den tidens rubriker och texter, och måste fortsätta valideras och visas.
const STORED_BEFORE_THEMES: readonly unknown[] = [
  {
    version: 1, template: "bygg", companyName: "Norrlands Snickeri & Inredning AB", heading: "Hantverk från\ngrunden.",
    introduction: "Norrlands Snickeri & Inredning i Umeå arbetar med snickeriverksamhet, platsbyggd inredning och försäljning av byggmaterial.",
    offerings: [{ title: "Snickeriverksamhet", description: "" }, { title: "Platsbyggd inredning", description: "" }, { title: "Försäljning av byggmaterial", description: "" }],
    isDemo: false, category: "Snickeri & inredning", look: 1,
    about: "Norrlands Snickeri & Inredning AB arbetar med snickeriverksamhet, platsbyggd inredning och försäljning av byggmaterial.",
    place: "Umeå", orgNumber: "559123-4567", founded: "2019",
  },
  {
    version: 1, template: "transport", companyName: "Zax 2.0 AB", heading: "Välkommen till\nZax 2.0.",
    introduction: "Zax 2.0 i Kista arbetar med taxitrafik.", offerings: [{ title: "Taxitrafik", description: "" }],
    isDemo: false, category: "Taxi", look: 5, about: "Zax 2.0 AB arbetar med taxitrafik.", place: "Kista",
  },
  {
    version: 1, template: "radgivning", companyName: "Fjellman Group AB", heading: "Klarhet inför\nvarje beslut.",
    introduction: "Fjellman Group i Stockholm arbetar med konsultverksamhet inom ledarskap, strategi och organisationsutveckling.",
    offerings: [{ title: "Konsultverksamhet inom ledarskap", description: "" }, { title: "Strategi", description: "" }, { title: "Organisationsutveckling", description: "" }],
    isDemo: false, category: "Konsult · Management", look: 4,
    about: "Fjellman Group AB arbetar med konsultverksamhet inom ledarskap, strategi och organisationsutveckling.", place: "Stockholm",
  },
  {
    version: 1, template: "vard", companyName: "Lugna Händer AB", heading: "Tid för\ndig.",
    introduction: "Lugna Händer i Lund arbetar med massage och friskvård.",
    offerings: [{ title: "Massage", description: "" }, { title: "Friskvård", description: "" }],
    isDemo: false, category: "Hälsa · Kropp", look: 4, about: "Lugna Händer AB arbetar med massage och friskvård.", place: "Lund",
  },
  {
    version: 1, template: "industri", companyName: "Svenska Pusselförlaget AB", heading: "Teknik som\nlevererar.",
    introduction: "Svenska Pusselförlaget i Borås arbetar med utveckling samt tillverkning och försäljning av pussel.",
    offerings: [{ title: "Utveckling", description: "" }, { title: "Tillverkning och försäljning av pussel", description: "" }],
    isDemo: false, category: "Industri & tillverkning", look: 4,
    about: "Svenska Pusselförlaget AB arbetar med utveckling samt tillverkning och försäljning av pussel.", place: "Borås",
  },
  {
    version: 1, template: "barber", companyName: "Melvins Barbershop AB",
    offerings: [{ title: "Herrklippning", description: "Längd, form och linjer efter dina önskemål." }, { title: "Rakning", description: "För ett renrakat resultat och tydliga linjer." }],
    isDemo: false, heading: "Välkommen\ntill barberaren.", introduction: "Läs om tjänsterna hos Melvins Barbershop AB.",
  },
];

const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

describe("förslag sparade före temauppgraderingen", () => {
  it.each(STORED_BEFORE_THEMES.map((site) => [(site as { template: string }).template, site]))(
    "%s valideras, visas i alla utseenden och blir JSX i byggaren", (_template, stored) => {
      const site = JSON.parse(JSON.stringify(stored));
      expect(isQuickSite(site)).toBe(true);
      const looks = "look" in site ? [0, 1, 2, 3, 4, 5] : [undefined];
      for (const look of looks) {
        const html = renderQuickSiteHtml(look === undefined ? site : { ...site, look });
        expect(html).toContain('id="rubrik"');
        expect(html).toContain(escapeText(site.introduction));
        expect(html).not.toMatch(/<script\b|\sstyle=|(?:src|href)=["'](?:https?:|\/\/)/i);
      }
      const page = buildQuickBuilderFiles(site).find((file) => file.path === "app/page.tsx")!.content;
      expect(ts.transpileModule(page, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true }).diagnostics).toHaveLength(0);
    });
});
