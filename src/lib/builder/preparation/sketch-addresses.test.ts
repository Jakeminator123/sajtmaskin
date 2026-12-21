import { expect, it } from "vitest";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { omitRepeatedSketchAddresses, sketchAddresses, withoutSketchAddresses } from "./sketch-addresses";

const input = (...notes: string[]) => {
  const sketch = buildSketch(notes.map((_, i) => ({ op: "add_part" as const, kind: "section" as const, title: "Lokal " + i })), "Butik");
  sketch.parts.forEach((part, i) => { part.note = notes[i]; });
  return sketch;
};

it("preserves headings and unrelated locations when a sketch address is repeated", () => {
  const text = "Öppet Hus Storgatan 7";
  const choices = sketchAddresses(input(text));
  expect(choices.map((item) => item.street)).toEqual(["Storgatan 7"]);
  expect(withoutSketchAddresses(text)).toBe("Öppet Hus platsen");
  expect(omitRepeatedSketchAddresses("Ta med STORGATAN 7.\n- Jämför med Storgatan 72.", choices))
    .toBe("Ta med platsen.\n- Jämför med Storgatan 72.");
});

it("keeps multi-word names, removes all superseded addresses and preserves other instructions", () => {
  const text = "Besök Gustav Adolfs torg 2, 211 22 Malmö. Se även Kungsportsavenyen 1. Boka visning.";
  expect(sketchAddresses(input(text)).map((item) => item.street)).toEqual(["Gustav Adolfs torg 2", "Kungsportsavenyen 1"]);
  expect(withoutSketchAddresses(text)).toBe("Besök platsen. Se även platsen. Boka visning.");
});

it.each(["Sankt Eriksgatan 1", "Sankta Gertruds väg 9", "S:t Larsgatan 2", "S:ta Birgittas gata 4"])(
  "retains the whole prefix in %s, including when removing it from the order", (street) => {
    const text = "Vårt kontor på " + street;
    const choices = sketchAddresses(input(text));
    expect(choices.map((item) => item.street)).toEqual([street]);
    expect(withoutSketchAddresses(text)).toBe("Vårt kontor på platsen");
    expect(omitRepeatedSketchAddresses(text.toLowerCase(), choices)).toBe("vårt kontor på platsen");
  },
);

it("recognises a known multi-word street in lower case without swallowing surrounding words", () => {
  const choices = sketchAddresses(input("Gustav Adolfs torg 2"));
  const order = "gör sidan för gustav adolfs torg 2, 211 22 Malmö. Även GUSTAV ADOLFS TORG 2. Behåll gustav adolfs torg 20.";
  expect(omitRepeatedSketchAddresses(order, choices)).toBe("gör sidan för platsen. Även platsen. Behåll gustav adolfs torg 20.");
  expect(omitRepeatedSketchAddresses("Jämför med Karl Adolfs torg 2.", choices)).toBe("Jämför med Karl Adolfs torg 2.");
});

it("applies the same name rule to lower-case sketches, preserving introductory words", () => {
  const text = "skapa en sida för gustav adolfs torg 2 och drottningens väg 5";
  const choices = sketchAddresses(input(text));
  expect(choices.map((item) => item.street)).toEqual(["gustav adolfs torg 2", "drottningens väg 5"]);
  expect(withoutSketchAddresses(text)).toBe("skapa en sida för platsen och platsen");
  expect(omitRepeatedSketchAddresses("Visa Gustav Adolfs torg 2", choices)).toBe("Visa platsen");
});

it.each([["S:t", "Sankt"], ["S:ta", "Sankta"]])(
  "deduplicates %s and %s and respects omission in both directions", (short, full) => {
    const a = short + " Eriksgatan 1";
    const b = full + " Eriksgatan 1";
    expect(sketchAddresses(input(a, b)).map((item) => item.street)).toEqual([a]);
    expect(omitRepeatedSketchAddresses(b, sketchAddresses(input(a)))).toBe("platsen");
    expect(omitRepeatedSketchAddresses(a.toLowerCase(), sketchAddresses(input(b)))).toBe("platsen");
  },
);

it("matches known streets independently of the preceding verb or label", () => {
  const choices = sketchAddresses(input("Kungens väg 5"));
  for (const verb of ["använd", "markera", "Prioritera", "Föreslå"]) {
    expect(omitRepeatedSketchAddresses(verb + " kungens väg 5 och Kungens väg 50", choices))
      .toBe(verb + " platsen och Kungens väg 50");
  }
  const both = sketchAddresses(input("Adolfs torg 2", "Gustav Adolfs torg 2"));
  expect(omitRepeatedSketchAddresses("Betona Gustav Adolfs torg 2 och Adolfs torg 2.", both))
    .toBe("Betona platsen och platsen.");
});

it("keeps a visiting street in a sentence and merges a repeated complete address", () => {
  expect(sketchAddresses(input("Vi finns på Storgatan 14 i Malmö. Boka visning."))).toEqual([
    { street: "Storgatan 14", postalCode: "", city: "" },
  ]);
  expect(sketchAddresses(input("Storgatan 14.", "Hitta hit på Storgatan 14, 21122 Malmö."))).toEqual([
    { street: "Storgatan 14", postalCode: "211 22", city: "Malmö" },
  ]);
});

it("keeps separate locations apart and does not infer a street from dates, phone numbers or links", () => {
  expect(sketchAddresses(input("Östra Hamngatan 8B och Järnvägsgatan 13 A.")).map((a) => a.street))
    .toEqual(["Östra Hamngatan 8B", "Järnvägsgatan 13 A"]);
  expect(sketchAddresses(input("Rum 12. Ledigt från 1 februari. Telefon 08-123 45 67. https://test.se/storgatan 4"))).toEqual([]);
  expect(sketchAddresses(null)).toEqual([]);
  expect(sketchAddresses(input("Visa prisplan 2 och våningsplan 3."))).toEqual([]);
});
