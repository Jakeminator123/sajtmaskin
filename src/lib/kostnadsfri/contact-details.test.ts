import { describe, expect, it } from "vitest";

import { publicText, withoutContacts } from "./contact-details";

describe("withoutContacts", () => {
  it.each([
    ["Ring 070-123 45 67.", "Ring."],
    ["Tel 0701234567", ""],
    ["Tel 123 45 67", ""],
    ["Tel: 070/123 45 67", ""],
    ["Tel 070.123.45.67 och renovering", "och renovering"],
    ["Ring 070 - 123 45 67.", "Ring."],
    ["Växel 0771 - 12 34 56", ""],
    ["Ring (08) 123 45 67.", "Ring."],
    ["Växel 08-123 456 78", ""],
    ["+46 70 123 45 67", ""],
    ["+46 (0)70 123 45 67", ""],
    ["+46701234567", ""],
    ["Ring 0046 70 123 45 67.", "Ring."],
    ["snickeri, tel 0046 70 123 45 67 och renovering", "snickeri, och renovering"],
    ["info@snickarn.se", ""],
    ["E-post: info@snickarn.se.", ""],
    ["Info(at)snickarn.se och renovering", "och renovering"],
    ["www.snickarn.se", ""],
    ["Renovering (www.snickarn.se)", "Renovering"],
    ["https://snickarn.se/kontakt", ""],
    ["Mer information på snickarn.se", "Mer information på"],
    ["Hemsida snickarn.se", ""],
    ["Org.nr 556000-0000", ""],
    ["Org.nr 556000 0000", ""],
    ["Org.nr 16556000-0000", ""],
    ["Personnummer 19800101-1234", ""],
    ["5560000000", ""],
    ["Besöksadress Storgatan 12", ""],
    ["Snickeri på Storgatan 12 B, 761 30 Norrtälje", "Snickeri på Norrtälje"],
  ])("removes the contact detail in «%s»", (text, expected) => {
    expect(withoutContacts(text)).toBe(expected);
  });

  it.each([
    "Verksamhet 2014-2024 inom bygg.",
    "aktiekapital 1 000 000 kronor",
    "SNI 41200 43320",
    "Klass 07 08 09",
    "lokaler om 1 200-1 500 kvm",
    "transporter med fordon 3 500-12 000 kg",
    "storlekar 1 000 - 2 400 mm",
    "10 000 - 20 000 enheter",
    "(art.nr 1234-5678)",
    "Försäljning av bostäder 1990-2020",
    "öppet 24/7",
    "lag (2004:297)",
    "0,01-0,05 mm",
    "Utveckling i C# och .NET",
    "Bolaget säljer möbler.Se även inredning.",
    "  två  mellanslag och ett hotell  ",
  ])("leaves «%s» as it is", (text) => {
    expect(withoutContacts(text)).toBe(text);
  });

  it("stays fast on long text that only looks like contact details", () => {
    const started = performance.now();
    for (const text of ["x".repeat(4000), "0".repeat(4000), `${"a".repeat(3999)}@`, "www.".repeat(1000), "0.".repeat(2000), "aa.".repeat(1300)]) {
      withoutContacts(text);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("publicText", () => {
  it("is empty when only the words around a removed detail are left", () => {
    expect(publicText("Tel 0701234567 och info@snickarn.se")).toBe("");
    expect(publicText("Ring 070-123 45 67.")).toBe("");
    expect(publicText("Www.snickarn.se")).toBe("");
  });

  it("keeps what the text says besides the detail, and short words in a text without one", () => {
    expect(publicText("Renovering (www.snickarn.se)")).toBe("Renovering");
    expect(publicText("IT")).toBe("IT");
    expect(publicText("El")).toBe("El");
    expect(publicText("Webb")).toBe("Webb");
  });
});
