import { describe, expect, it } from "vitest";
import { isQuickSite, preparePhotoQuickSite, prepareQuickSite, renderQuickSiteHtml } from "./quick-site";
import { prepareThemedQuickSite, quickActivities, quickMonogram } from "./quick-site-themed";
import { QUICK_THEMES, QUICK_THEME_IDS, quickCategoryLabel, quickThemeForIndustry } from "./quick-site-themes";

describe("förberedda, portabla pilotsajter", () => {
  it.each([
    ["A&M Café AB", "cafe", ["Kaffe", "Bakverk", "Lättare måltider", "Drycker"]],
    ["Melvins Barbershop AB", "barber", ["Herrklippning", "Styling", "Skäggvård", "Rakning"]],
    ["Jakobs Vildmarkshotell", "wilderness", ["Skogsstugorna", "Stigarna", "Kvällen"]],
  ])("förbereder %s och listar pilotprofilens utbud", (company, template, offerings) => {
    const site = prepareQuickSite({ companyName: company as string });
    expect(site?.template).toBe(template);
    expect(site?.offerings.map((item) => item.title)).toEqual(offerings);
    expect(site?.isDemo).toBe(template === "wilderness");
    expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
    const html = renderQuickSiteHtml(site!);
    expect(html).toContain('lang="sv"');
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).not.toMatch(/(?:src|href)=["'](?:https?:|\/\/)|<script\b|<form\b|mailto:|tel:/i);
  });

  it("kräver tydligt branschstöd och verifierbara tjänster för fotomallarna", () => {
    expect(prepareQuickSite({ companyName: "Verkstaden", industry: "Övrigt" })).toBeNull();
    expect(preparePhotoQuickSite({ companyName: "Oklart", industry: "Barberare / Café", businessDescription: "Kaffe och styling" })).toBeNull();
    expect(preparePhotoQuickSite({ companyName: "Namn AB", industry: "Café" })).toBeNull();
    expect(preparePhotoQuickSite({ companyName: "Ett kafé", businessDescription: "Kaffe utan bakverk" })).toBeNull();
    const partial = prepareQuickSite({ companyName: "Ett kafé", businessDescription: "Kaffe och bakverk" });
    expect(partial?.offerings.map((item) => item.title)).toEqual(["Kaffe", "Bakverk"]);
    expect(partial?.isDemo).toBe(false);
  });

  it("bevarar svenska tecken och visar ändrade fält som vanlig text", () => {
    const site = prepareQuickSite({ companyName: "A&M Café AB" })!;
    const html = renderQuickSiteHtml({
      ...site,
      companyName: 'A & B "AB"',
      heading: "Första raden\n<script>alert(1)</script>",
      introduction: '”Kaffe” <img src=x> & måltider.',
      offerings: [{title:"<h3>Hår", description:"A & B"}],
    });
    expect(html).toContain("A &amp; B &quot;AB&quot;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("”Kaffe” &lt;img src=x&gt; &amp; måltider.");
    expect(html).toContain("&lt;h3&gt;Hår");
    expect(html).not.toContain("<script>");
  });

  it.each([
    ["ATHP AB", "Restaurang/Café", "bar med vin, andra drycker och enklare mat"],
    ["Ink AB", "Frisör/Skönhet", "Tatueringsstudio med design och styling av tatueringar."],
    ["Sängbolaget AB", "Hotell/Boende", "Leverantör av sängkläder till vildmarkshotell."],
    ["Hotellens leverantör AB", "Vildmarkshotell", ""],
    ["Textil AB", "Hotell/Boende", "Försäljning av textilier till vildmarkshotell."],
    ["A&M Café AB", "Restaurang/Café", "Driver en bar med vin och andra drycker."],
    ["A&M Café AB", "Café", "Säljer enbart kaffe till kaféer som grossist."],
    ["Melvins Barbershop AB", "Frisör/Skönhet", "Tatueringsstudio med försäljning av stylingprodukter."],
    ["Melvins Barbershop AB", "Frisör/Skönhet", "Erbjuder herrklippning men inte rakning."],
    ["Jakobs Vildmarkshotell", "Hotell/Boende", "Verkligt vildmarkshotell med enbart tältplatser."],
    ["A&M Café AB", "IT/Programvara", ""],
  ])("ger %s branschtemat i stället för en fotomall utan säkert stöd", (companyName, industry, businessDescription) => {
    expect(preparePhotoQuickSite({ companyName, industry, businessDescription })).toBeNull();
    const themed = prepareQuickSite({ companyName, industry, businessDescription });
    expect(themed && QUICK_THEME_IDS.some((id) => id === themed.template)).toBe(true);
    expect(renderQuickSiteHtml(themed!)).not.toContain("<img ");
  });

  it.each([
    ["Stjärnan AB", "Restaurang/Café", "Driver ett kafé med kaffe och bakverk.", "cafe"],
    ["Stjärnan AB", "Frisör/Skönhet", "Herrfrisering med klippning och styling.", "barber"],
    ["Stjärnan AB", "Hotell/Boende", "Erbjuder boende i svensk vildmark.", "wilderness"],
  ])("tillåter en styrkt undertyp inom %s %s", (companyName, industry, businessDescription, expected) => {
    expect(prepareQuickSite({ companyName, industry, businessDescription })?.template).toBe(expected);
  });

  it("respekterar även en begränsad tjänstelista för ett känt namn", () => {
    const site = prepareQuickSite({ companyName: "A&M Café AB", industry: "Restaurang/Café", businessDescription: "Serverar endast kaffe." });
    expect(site?.offerings.map((item) => item.title)).toEqual(["Kaffe"]);
    expect(site?.introduction).not.toMatch(/bakverk|måltider/);
  });

  it("avvisar ändrad version, ogiltig mall och trasigt JSON", () => {
    const site = prepareQuickSite({ companyName: "Melvins Barbershop AB" })!;
    for (const invalid of [null, [], { ...site, version: 2 }, { ...site, template: "__proto__" },
      { ...site, offerings: [null] }, { ...site, heading: "" }, { ...site, isDemo: 1 }]) {
      expect(isQuickSite(invalid)).toBe(false);
    }
  });
});

// Etiketterna är utskicksverktygets register (JakobScrape `schemas/branscher.json`,
// version 2, 2026-10-05). Listan finns bara här, som kontrakt för sorteringen.
const REGISTER_LABELS: Record<string, string[]> = {
  it: ["IT – Webb/Utveckling", "IT – AI/Data", "IT – Infrastruktur/Säkerhet", "IT – Spelutveckling"],
  radgivning: ["Konsult – Management", "Konsult – Teknik/Industri", "Ekonomi/Redovisning/Revision", "Juridik", "Finans/Försäkring"],
  kreativ: ["Marknadsföring/Kommunikation", "Foto/Video/Media", "Kultur/Konst", "Design/Arkitektur"],
  fastighet: ["Investering/Förvaltning", "Fastigheter – Förvaltning", "Fastigheter – Förmedling"],
  bygg: ["Bygg/Entreprenad", "Snickeri/Inredning", "El/Automation", "VVS/Energi", "Mark/Trädgård/Skog", "Bygg – Tak/Golv/Plattsättning"],
  handel: ["Handel – Detalj", "Handel – Parti/Bildelar", "Handel – E-handel/Mode"],
  transport: ["Fordon – Handel", "Fordon – Verkstad", "Transport/Åkeri", "Taxi", "Logistik", "Flyg/Drönare"],
  mat: ["Restaurang/Café", "Catering/Livsmedel", "Hotell/Boende", "Event/Turism"],
  vard: ["Frisör/Skönhet", "Vård/Omsorg", "Hälsa – Kropp", "Life science/Läkemedel"],
  utbildning: ["Utbildning/Coaching", "Bemanning/Rekrytering"],
  industri: ["Industri/Tillverkning", "Energi/Miljö", "Uthyrning – Maskiner/Utrustning"],
  service: ["Fastighetsservice/Städ", "Säkerhet/Bevakning", "Brandskydd"],
  natur: ["Sjöfart/Marin", "Lantbruk/Häst", "Sport/Fritid", "Djurvård/Veterinär"],
};

describe("branschtemade snabbförslag", () => {
  it.each(Object.entries(REGISTER_LABELS).flatMap(([theme, labels]) => labels.map((label) => [label, theme])))(
    "sorterar %s till temat %s och ger ett komplett förslag", (label, theme) => {
      expect(quickThemeForIndustry(label)).toBe(theme);
      const site = prepareQuickSite({ companyName: "Exempelbolaget AB", industry: label })!;
      expect(site.template).toBe(theme);
      expect(isQuickSite(JSON.parse(JSON.stringify(site)))).toBe(true);
      const html = renderQuickSiteHtml(site);
      expect(html).toContain("Exempelbolaget");
      expect(html).not.toMatch(/(?:src|href)=["'](?:https?:|\/\/)|<script\b|<form\b|<img\b|mailto:|tel:|\sstyle=/i);
    });

  it("lämnar Övrigt, Lagerbolag och okända etiketter utan gissat tema", () => {
    for (const label of ["Övrigt", "Lagerbolag", "", null, "Zzz"]) expect(quickThemeForIndustry(label)).toBeNull();
    expect(prepareQuickSite({ companyName: "Hyllan AB", industry: "Lagerbolag", businessDescription: "Bolaget ska vara ett lagerbolag." })).toBeNull();
    expect(prepareQuickSite({ companyName: "Okänt AB", industry: "Övrigt" })).toBeNull();
  });

  // Ägarens ja (PR #1946, 2026-12-06) gäller inbjudningar med igenkänd bransch.
  it("skapar inget nytt förslag utan igenkänd bransch men visar ett sparat neutralt förslag", () => {
    const businessDescription = "Bolaget ska bedriva hundpensionat samt därmed förenlig verksamhet.";
    for (const industry of ["Övrigt", "Zzz", null]) {
      expect(prepareQuickSite({ companyName: "Okänt AB", industry, businessDescription })).toBeNull();
    }
    // «Barberare» finns inte i registret: utan styrkt fotomall blir det inget förslag.
    expect(prepareQuickSite({ companyName: "Melvins Barbershop AB", industry: "Barberare", businessDescription: "Erbjuder herrklippning men inte rakning." })).toBeNull();
    expect(prepareQuickSite({ companyName: "Okänt AB", industry: "Djurvård/Veterinär", businessDescription })?.template).toBe("natur");
    const saved = prepareThemedQuickSite({ companyName: "Okänt AB", industry: "Övrigt", businessDescription })!;
    expect(saved.template).toBe("original");
    expect(saved.offerings.map((item) => item.title)).toEqual(["Hundpensionat"]);
    expect(isQuickSite(JSON.parse(JSON.stringify(saved)))).toBe(true);
    expect(renderQuickSiteHtml(saved)).toContain("Hundpensionat");
  });

  it("gör den registrerade verksamheten till rader utan juridisk inramning", () => {
    expect(quickActivities("Bolaget ska bedriva snickeriverksamhet, platsbyggd inredning, försäljning av byggmaterial samt därmed förenlig verksamhet."))
      .toEqual(["Snickeriverksamhet", "Platsbyggd inredning", "Försäljning av byggmaterial"]);
    expect(quickActivities("Föremålet för bolagets verksamhet är att bedriva taxitrafik och därmed förenlig verksamhet.")).toEqual(["Taxitrafik"]);
    expect(quickActivities("Ehandel med träningskläder och accessoarer samt personlig träning."))
      .toEqual(["Ehandel med träningskläder och accessoarer", "Personlig träning"]);
    expect(quickActivities("Massage och friskvård.")).toEqual(["Massage", "Friskvård"]);
    expect(quickActivities("Konsultverksamhet inom IT samt äga och förvalta värdepapper.")).toEqual(["Konsultverksamhet inom IT"]);
    expect(quickActivities("Äga och förvalta fast och lös egendom.", true)).toEqual(["Äga och förvalta fast och lös egendom"]);
    expect(quickActivities("")).toEqual([]);
  });

  it("håller ihop ordled med bindestreck och förkortningar mitt i en mening", () => {
    expect(quickActivities("Bolaget ska bedriva bygg- och anläggningsverksamhet samt därmed förenlig verksamhet."))
      .toEqual(["Bygg- och anläggningsverksamhet"]);
    expect(quickActivities("Import- och exportverksamhet, handel med bildelar.")).toEqual(["Import- och exportverksamhet", "Handel med bildelar"]);
    expect(quickActivities("Försäljning av t.ex. Kläder och Skor.")).toEqual(["Försäljning av t.ex. Kläder och Skor"]);
  });

  it("lovar inte mat åt hotell och evenemang som delar tema med restaurangerna", () => {
    for (const industry of ["Hotell/Boende", "Event/Turism"]) {
      for (const companyName of ["Fjällgården AB", "Kustens Upplevelser AB", "Nordic Stay AB", "Äventyr i Norr AB"]) {
        const site = prepareThemedQuickSite({ companyName, industry })!;
        expect(site.template).toBe("mat");
        expect(site.heading).not.toMatch(/smaker|bords/iu);
      }
    }
    const headings = ["Kvarterskrogen AB", "Söder Bistro AB", "Lilla Köket AB", "Matsalen AB"]
      .map((companyName) => prepareThemedQuickSite({ companyName, industry: "Restaurang/Café" })!.heading);
    expect(headings.some((heading) => /smaker|bords/iu.test(heading))).toBe(true);
  });

  it("bygger personlig text av namn, säte, org.nr och registreringsår", () => {
    const site = prepareThemedQuickSite({
      companyName: "Norrlands Snickeri & Inredning AB", industry: "Snickeri/Inredning",
      businessDescription: "Bolaget ska bedriva snickeriverksamhet, platsbyggd inredning samt därmed förenlig verksamhet.",
      registeredOffice: "Umeå", orgNumber: "559123-4567", registeredAt: "2026-03-14",
    })!;
    expect(site).toMatchObject({ template: "bygg", category: "Snickeri & inredning", place: "Umeå", orgNumber: "559123-4567", founded: "2026" });
    expect(site.introduction).toBe("Norrlands Snickeri & Inredning i Umeå arbetar med snickeriverksamhet och platsbyggd inredning.");
    const html = renderQuickSiteHtml(site);
    for (const text of ["Snickeri &amp; inredning · Umeå", "<dt>Ort</dt><dd>Umeå</dd>", "<dd>559123-4567</dd>", "<dd>2026</dd>", ">NS<", "Platsbyggd inredning"]) {
      expect(html).toContain(text);
    }
    // Samma företag får alltid samma utseende.
    expect(prepareThemedQuickSite({ companyName: "Norrlands Snickeri & Inredning AB", industry: "Snickeri/Inredning" })?.look).toBe(site.look);
  });

  it("visar aldrig gatuadress, ogiltigt org.nr eller ort med siffror", () => {
    const site = prepareThemedQuickSite({
      companyName: "Testbolaget AB", industry: "Taxi", registeredOffice: "Storgatan 1, 111 22 Stockholm",
      city: "c/o Revisorn 12", orgNumber: "850101-12345", registeredAt: "3026-01-01",
    })!;
    expect(site.place).toBeUndefined();
    expect(site.orgNumber).toBeUndefined();
    expect(site.founded).toBeUndefined();
    expect(renderQuickSiteHtml(site)).not.toMatch(/Storgatan|Revisorn|850101/);
  });

  it("skriver ut verbfraser som de är och hittar inte på en mening kring dem", () => {
    const site = prepareThemedQuickSite({ companyName: "Gröna Gården i Dalarna AB", industry: "Lantbruk/Häst", businessDescription: "Driver lantbruk med hästuppfödning och ridskola.", registeredOffice: "Falun" })!;
    expect(site.introduction).toBe("Gröna Gården i Dalarna är verksamt inom lantbruk & häst, med naturen som utgångspunkt.");
    expect(site.about).toBe("Driver lantbruk med hästuppfödning och ridskola.");
  });

  it("escapar företagets text och avvisar manipulerade utkast", () => {
    const site = prepareQuickSite({ companyName: 'A <b> & "C" AB', industry: "Taxi", businessDescription: "Taxi <script>alert(1)</script>." })!;
    const html = renderQuickSiteHtml(site);
    expect(html).toContain("A &lt;b&gt; &amp; &quot;C&quot;");
    expect(html).not.toContain("<script>");
    for (const invalid of [{ ...site, look: 6 }, { ...site, look: 1.5 }, { ...site, template: "barber" }, { ...site, category: "" },
      { ...site, orgNumber: "1" }, { ...site, isDemo: true }, { ...site, offerings: [] }, { ...site, about: undefined }]) {
      expect(isQuickSite(invalid)).toBe(false);
    }
  });

  it("har tretton branschteman och ett neutralt tema", () => {
    expect(QUICK_THEME_IDS.filter((id) => id !== "original")).toEqual(Object.keys(REGISTER_LABELS).sort());
    expect(Object.keys(REGISTER_LABELS)).toHaveLength(13);
  });

  it.each([
    ["Norrlands Snickeri & Inredning", "NS"],
    ["Kod i Väst", "KV"],
    ["Bygg och Montage i Uppsala", "BM"],
    ["AB Testbolaget", "T"],
    ["Testsnickeriet Bygg- och Inredningsentreprenader i Uppland Aktiebolag", "TB"],
    ["Hus & Hem HB", "HH"],
    ["Exempelbolaget", "E"],
    ["Och", "O"],
  ])("bygger monogrammet av de bärande orden i %s", (brand, mark) => {
    expect(quickMonogram(brand)).toBe(mark);
  });

  it("bryter långa namn mellan orden och ger rubrikerna med namnet plats på mobil", () => {
    const long = prepareThemedQuickSite({
      companyName: "Testsnickeriet Bygg- och Inredningsentreprenader i Uppland Aktiebolag", industry: "Snickeri/Inredning",
    })!;
    const html = renderQuickSiteHtml(long);
    expect(html).toMatch(/<body class="[^"]*\blong-name\b/);
    expect(html).toContain('<h2 id="om-rubrik" class="named">');
    expect(html).toContain('<h2 id="kontakt-rubrik" class="named">');
    expect(html).toContain(".long-name .named{font-size:");
    // Ett ord bryts bara när det ensamt är längre än raden.
    expect(html).toContain("overflow-wrap:break-word");
    expect(html).not.toMatch(/overflow-wrap:anywhere|word-break:\s*break-all/);

    const short = renderQuickSiteHtml(prepareThemedQuickSite({ companyName: "Kod i Väst AB", industry: "Taxi" })!);
    expect(short).not.toMatch(/<body class="[^"]*\blong-name\b|class="named"/);
    const photo = renderQuickSiteHtml(prepareQuickSite({ companyName: "A&M Café AB" })!);
    expect(photo).toContain("overflow-wrap:break-word");
    expect(photo).not.toMatch(/overflow-wrap:anywhere|word-break:\s*break-all/);
  });

  it("ger menyns och sidfotens länkar 44 px tryckyta på mobil", () => {
    const mobileRules = (html: string) => /@media\(max-width:740px\)\{([\s\S]*?)\n\}/.exec(html)?.[1] ?? "";
    for (const html of [
      renderQuickSiteHtml(prepareThemedQuickSite({ companyName: "Kod i Väst AB", industry: "Taxi" })!),
      renderQuickSiteHtml(prepareQuickSite({ companyName: "A&M Café AB" })!),
    ]) {
      expect(mobileRules(html)).toContain(".headrow nav a,.wordmark,.footrow>a{display:flex;align-items:center;min-height:44px}");
    }
  });

  it("har två färgställningar med läsbar text i varje tema", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    for (const id of QUICK_THEME_IDS) {
      expect(quickCategoryLabel(null, id)).toBe(QUICK_THEMES[id].label);
      for (const [paper, ink, muted, , deep, accent, soft] of QUICK_THEMES[id].palettes) {
        expect(contrast(ink, paper), `${id} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(muted, paper), `${id} dämpad text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(accent, paper), `${id} accent på papper`).toBeGreaterThanOrEqual(4.5);
        expect(contrast("#ffffff", accent), `${id} knapptext`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(soft, deep), `${id} ljus accent på djup yta`).toBeGreaterThanOrEqual(7);
      }
    }
  });
});
