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
