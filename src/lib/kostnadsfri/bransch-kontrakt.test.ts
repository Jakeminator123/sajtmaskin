import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import contract from "./__fixtures__/bransch-kontrakt.json";
import { prepareQuickSite, prepareRecognizedQuickSite } from "./quick-site";
import { quickThemeForIndustry } from "./quick-site-themes";

// Gemensamt kontraktsprov med JakobScrape (kriterium B6, ägarbeslut 2026-12-12):
// samma fixtur ligger i JakobScrape `dashboard/lib/mail/fixtures/bransch-kontrakt.json`
// och körs där mot producentens filter `directThemeFor`. Kontrollsumman är
// densamma i båda testerna, så en ändring på ena sidan syns som ett fel.
const CONTRACT_SHA256 = "ac03a4340d7b3ff03d1ba720bae47edc6ac17c567c545cd4d320b280ccacc728";

type Case = (typeof contract.cases)[number];
// Ett neutralt namn som aldrig väljer någon av de tre fotomallarna.
const profile = (c: Case) => ({ companyName: "Exempelbolaget AB", industry: c.industry, businessDescription: c.businessDescription });

describe("branschkontraktet med JakobScrape", () => {
  it("har samma kontrollsumma som JakobScrapes kopia", () => {
    expect(createHash("sha256").update(JSON.stringify(contract)).digest("hex")).toBe(CONTRACT_SHA256);
  });

  it("täcker känd, okänd, saknad, Övrigt och lagerbolag", () => {
    expect([...new Set(contract.cases.map((c) => c.kind))].sort()).toEqual(["kand", "lagerbolag", "okand", "ovrigt", "saknad"]);
  });

  it.each(contract.cases.map((c) => [c.id, c] as const))("%s: mejlvägens skiss får kontraktets tema", (_id, c) => {
    const site = prepareQuickSite(profile(c));
    expect(site?.template ?? null).toBe(c.theme);
  });

  it.each(contract.cases.map((c) => [c.id, c] as const))("%s: branschtemat och den klassiska vägen följer kontraktet", (_id, c) => {
    const known = c.theme && c.theme !== "original" ? c.theme : null;
    // Etiketten ensam avgör branschtemat; lagerbolag i verksamheten stoppas först i förberedelsen.
    if (c.kind !== "lagerbolag") expect(quickThemeForIndustry(c.industry)).toBe(known);
    // Den klassiska vägen (länk och kod) ger förslag bara vid igenkänd bransch (D7 ändrade den inte).
    expect(prepareRecognizedQuickSite(profile(c))?.template ?? null).toBe(known);
  });
});
