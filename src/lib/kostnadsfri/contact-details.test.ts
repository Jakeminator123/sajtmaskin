import { describe, expect, it } from "vitest";

import { withoutContacts } from "./contact-details";

describe("withoutContacts", () => {
  it.each([
    "Ring 070-123 45 67.",
    "Tel 0701234567",
    "Tel 123 45 67",
    "Tfn 08-123 45 67",
    "Tel.nr 0701234567",
    "Tel: 070/123 45 67",
    "Tel 070.123.45.67",
    "Ring 070 - 123 45 67.",
    "Ring 070–123 45 67.",
    "Växel 0771 - 12 34 56",
    "Ring (08) 123 45 67.",
    "Växel 08-123 456 78",
    "+46 70 123 45 67",
    "+46 (0)70 123 45 67",
    "+46701234567",
    "Ring 0046 70 123 45 67.",
    // Eight digits is the shortest number that counts.
    "08-12 34 56",
    "031-12 34 56",
    "info@snickarn.se",
    "E-post: info@snickarn.se.",
    "E-post info @ snickarn.se",
    "Info(at)snickarn.se",
    "www.snickarn.se",
    "https://snickarn.se/kontakt",
    "Mer information på snickarn.se",
    "Hemsida snickarn.net",
    "Org.nr 556000-0000",
    "Org.nr 556000 0000",
    // En dash, em dash and non-breaking hyphen, as a word processor writes them.
    "Org.nr 556000–0000",
    "Org.nr 556000—0000",
    "Org.nr 556000‑0000",
    "Personnummer 19800101–1234",
    "Org.nr 16556000-0000",
    "Personnummer 19800101-1234",
    "5560000000",
    "Besöksadress Storgatan 12",
    "Vi finns på Drottninggatan 5-7.",
    "Besök oss på Storgatan 12!",
    "storgatan 12.",
    "Storgatan 12 och catering",
    "Snickeri på Storgatan 12 B, 761 30 Norrtälje",
    "café- och restaurangverksamhet på Storgatan 12 i Norrtälje samt därmed förenlig verksamhet.",
    // A company named as an address reads as one: its heading is left out of the build's context.
    "Välkommen till Storgatan 12 Fastigheter.",
    "HÖGNÄSVÄGEN 4, 196 34 KUNGSÄNGEN",
    "service från verkstaden på Industrivägen 7, Norrtälje.",
    "verkstad på Industrivägen 7 i Norrtälje",
    "Box 123, 111 22 Stockholm",
    "Ring 070.123.45.67 eller kom förbi.",
    "Kvalitet i världsklass: 08-123 45 67",
    "renovering,070-123 45 67",
    "Hemsida snickarn.no",
    // The words, the name and the rest of the sentence go with the detail.
    "Kontaktperson Anna Svensson 070-123 45 67.",
    "Kontaktperson: Anna Svensson, 070-123 45 67.",
    "Ring Anna 070-123 45 67",
    "Ring 070-123 45 67, eller mejla oss.",
    "Org.nr. 556000-0000.",
    "Kontakta oss t.ex. på 070-123 45 67.",
    "Renovering (www.snickarn.se)",
    "Bolaget ska bedriva snickeri, tel 0701234567 och info@snickarn.se, www.snickarn.se samt renovering.",
    "Bolaget ska bedriva försäljning av möbler (soffor, stolar och bord) på Storgatan 12.",
    "Försäljning via Tradera.com och Blocket.se samt egen butik.",
  ])("drops «%s» whole", (text) => {
    expect(withoutContacts(text)).toBe("");
  });

  it.each([
    ["Vi bygger kök. Ring 070-123 45 67 eller mejla info@snickarn.se.", "Vi bygger kök."],
    ["Bolaget ska bedriva snickeri. Kontakt: 070-123 45 67. Tfn 08-123 45 67.", "Bolaget ska bedriva snickeri."],
    ["Bolaget ska bedriva snickeri. Org.nr. 556000-0000.", "Bolaget ska bedriva snickeri."],
    ["Snickeri och kök. Kontaktperson: Anna Svensson, 070-123 45 67. Renovering av bad.", "Snickeri och kök. Renovering av bad."],
    ["Restaurang på Storgatan 12 samt tel 0701234567. Catering till företag.", "Catering till företag."],
  ])("drops only the sentence with the detail in «%s»", (text, expected) => {
    expect(withoutContacts(text)).toBe(expected);
    // A second pass changes nothing.
    expect(withoutContacts(expected)).toBe(expected);
  });

  it.each([
    "Verksamhet 2014-2024 inom bygg.",
    "aktiekapital 1 000 000 kronor",
    "Aktiekapital 1000000000 kronor.",
    "SNI 41200 43320",
    "SNI 01110 01120 01130",
    "varumärken i klass 03 05 09 35 42",
    "Klass 07 08 09 10 11",
    // Seven digits is not a phone number.
    "modell 07 123 45",
    "lokaler om 1 200-1 500 kvm",
    "transporter med fordon 3 500-12 000 kg",
    "storlekar 1 000 - 2 400 mm",
    "10 000 - 20 000 enheter",
    "(art.nr 1234-5678)",
    "Art.no 1234",
    "Försäljning av bostäder 1990-2020",
    "Öppet vardagar 09.00-17.00.",
    "Öppet mån-fre 07.00-16.00, lör 10.00-14.00.",
    "Öppet 08.00-12.00 13.00-17.00.",
    "frisörverksamhet med öppettider 0900-1800 samt därmed förenlig verksamhet.",
    "Öppet 0800 - 1600.",
    "Grundat 01.01.2024.",
    "öppet 24/7",
    "lag (2004:297)",
    "0,01-0,05 mm",
    "3.5 ton",
    "Utveckling i C# och .NET",
    "Utveckling i ASP.NET och Node.js",
    "t.ex. snickeri, bl.a. kök m.m.",
    "Bolaget säljer möbler.Se även inredning.",
    "Handel med kläder.de flesta säljs i butik.",
    // A range of amounts with an en dash is no identity number.
    "omsättning 100000–200000 kr",
    // The limit of the road pattern: a number that does not end the phrase stays.
    "Lager på Hamnvägen 5 med 400 kvm",
    "Kungsleden 40 mil",
    "Bohusleden 3 dagar",
    "vid Stortorget 2 dagar",
    "skidbacken 3 liftar",
    // A lower-case road is a road, also at the end of the phrase.
    "underhåll av riksvägen 40.",
    "skötsel av skidbacken 3.",
    "underhåll av riksvägen 40 och 45.",
    "underhåll av cykelleden 120 km lång",
    "hotell 2 stjärnor, mobilkranar 50 ton, faxmaskiner och telekom 5G",
    "adresserad direktreklam och webbutik 24 timmar",
    "  två  mellanslag och ett hotell  ",
  ])("leaves «%s» as it is", (text) => {
    expect(withoutContacts(text)).toBe(text);
  });

  it("stays fast on long text that only looks like contact details", () => {
    // Ten runs each: a pattern that is quadratic in the text's length takes seconds, a linear one milliseconds.
    const worst = (text: string) => {
      const started = performance.now();
      for (let run = 0; run < 10; run += 1) withoutContacts(text);
      return performance.now() - started;
    };
    for (const text of [
      "x".repeat(4000), "0".repeat(4000), `${"a".repeat(3999)}@`, "www.".repeat(1000), "0.".repeat(2000), "aa.".repeat(1300),
      "я".repeat(4000), "漢".repeat(4000), "a@".repeat(2000), "Agatan 1 ".repeat(440), "07 ".repeat(1300),
    ]) {
      expect(worst(text), text.slice(0, 12)).toBeLessThan(500);
    }
  });
});
