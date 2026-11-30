import { describe, expect, it } from "vitest";
import { isQuickSite, prepareQuickSite, renderQuickSiteHtml } from "./quick-site";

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

  it("kräver tydligt branschstöd och verifierbara tjänster", () => {
    expect(prepareQuickSite({ companyName: "Verkstaden", industry: "Övrigt" })).toBeNull();
    expect(prepareQuickSite({ companyName: "Oklart", industry: "Barberare / Café", businessDescription: "Kaffe och styling" })).toBeNull();
    expect(prepareQuickSite({ companyName: "Namn AB", industry: "Café" })).toBeNull();
    expect(prepareQuickSite({ companyName: "Ett kafé", businessDescription: "Kaffe utan bakverk" })).toBeNull();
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
    ["Melvins Barbershop AB", "Barberare", "Erbjuder herrklippning men inte rakning."],
    ["Jakobs Vildmarkshotell", "Hotell/Boende", "Verkligt vildmarkshotell med enbart tältplatser."],
    ["A&M Café AB", "IT/Programvara", ""],
  ])("avstår när %s saknar säkert stöd i verksamhetsuppgifterna", (companyName, industry, businessDescription) => {
    expect(prepareQuickSite({ companyName, industry, businessDescription })).toBeNull();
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
