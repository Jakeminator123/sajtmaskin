import { describe, expect, it } from "vitest";
import { assessPromptStrength, WEAK_PROMPT_MAX_WORDS } from "./prompt-strength";

describe("assessPromptStrength", () => {
  it.each([
    "Rörmokare Lasse",
    "frisör i Malmö",
    "bageri",
    "En hemsida för min snickerifirma i Västerås",
    "Nyhetsmagasin om lokal politik i Norrbotten",
    "A website for my plumbing company",
    // Kontaktuppgifter är fakta, inte en innehållsplan.
    "Rörmokare Lasse, 070-123 45 67, lasse@example.se",
    // Ett bortval begränsar inte resten av sidan.
    "En studio som gör ljud till film och spel. Skapa inget formulär.",
    // En enda namngiven del är ett önskemål, inte en hel plan.
    "Frisör i Malmö med bokning",
    // "en sida" är sidantal, inte sektionsantal.
    "En sida för rörmokare Lasse",
    // Antal av något annat än sektioner begränsar inte sidan.
    "En podcast med tio avsnitt om trädgård",
  ])("treats the open short order %j as weak", (order) => {
    expect(assessPromptStrength(order)).toMatchObject({ strength: "weak", reason: "short_open_order" });
  });

  it.each([
    ["Rörmokare Lasse, bara namn och telefonnummer", "scope_limited"],
    ["Endast en rubrik och en mejladress för Lasse rör", "scope_limited"],
    ["Ett digitalt visitkort för Lasse", "scope_limited"],
    ["Just a name and a phone number for Lasse", "scope_limited"],
    ["Coming soon page for our bakery", "scope_limited"],
    ["Rörmokare Lasse, två sektioner", "scope_limited"],
    ["Rörmokare Lasse med exakt två korta sektioner", "scope_limited"],
    ["Plumber Lasse, 2 sections", "scope_limited"],
    ["En sektion med namn och nummer för Lasse rör", "scope_limited"],
    // Två namngivna delar är redan kundens plan och får inte bli fyra till sex.
    ["Rörmokare Lasse med tjänster och kontakt", "structure_named"],
    ["Plumber Lasse with services and contact", "structure_named"],
    ["Rörmokare Lasse med tjänster, priser och kontakt", "structure_named"],
    ["Frisör med galleri, prislista, bokning och öppettider", "structure_named"],
    ["Bakery site with menu, about and contact sections", "structure_named"],
  ] as const)("leaves %j as written (%s)", (order, reason) => {
    expect(assessPromptStrength(order)).toMatchObject({ strength: "ok", reason });
  });

  it("matches Swedish words on Unicode boundaries", () => {
    // "barack" och "justera" innehåller begränsningsorden men är andra ord.
    expect(assessPromptStrength("Barackuthyrning i Gävle").strength).toBe("weak");
    expect(assessPromptStrength("Vi justerar bromsar i Örebro").strength).toBe("weak");
    // Tre sektionsnamn med å/ä/ö räknas.
    expect(assessPromptStrength("Salong med öppettider, omdömen och tjänster").reason).toBe("structure_named");
  });

  it("stops at the word limit and ignores an empty order", () => {
    const atLimit = Array.from({ length: WEAK_PROMPT_MAX_WORDS }, (_, i) => `ord${i}`).join(" ");
    expect(assessPromptStrength(atLimit)).toMatchObject({ strength: "weak", words: WEAK_PROMPT_MAX_WORDS });
    expect(assessPromptStrength(`${atLimit} till`)).toMatchObject({ strength: "ok", reason: "long_enough" });
    expect(assessPromptStrength("  \n ")).toEqual({ strength: "ok", words: 0, reason: "empty" });
  });
});
