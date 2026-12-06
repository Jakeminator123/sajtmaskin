import { describe, expect, it } from "vitest";
import { inferDomain, inferSiteTypeHintFromDomain } from "./domain-inference";

describe("canonical domain inference", () => {
  it("uses the shared domain rules for Swedish diacritic-rich brief hints", () => {
    expect(inferDomain("Bygg en hemsida för en frisörsalong i Malmö")).toBe("spa-salon");
    expect(inferSiteTypeHintFromDomain("Bygg en hemsida för en frisörsalong i Malmö")).toBe(
      "spa or salon site",
    );
  });

  it.each([
    ["A website for a pub", "restaurant"],
    ["En sida för en tandläkare", "clinic"],
    ["Visa varukorg", "ecommerce"],
    ["A product gallery", "ecommerce"],
  ] as const)("classifies shared domain vocabulary in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it.each([
    ["Hemsida för en rörmokare i Göteborg med jour dygnet runt", "trades"],
    ["Sajt för vår elfirma med ROT-avdrag och offert", "trades"],
    ["A website for a local plumber", "trades"],
    ["Nyhetsmagasin om teknik med artiklar och kategorier", "publishing"],
    ["Ett magasin om restauranger och mat", "publishing"],
    ["An online magazine about startups and pricing", "publishing"],
  ] as const)("classifies everyday trades and publications in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it.each([
    // A trade word must name the business, and a press mention or an
    // editorial look is not a publication.
    ["Restaurang som blev omskriven i tidningen förra året", "restaurant"],
    ["En frisörsalong med magasinskänsla och redaktionell stil", "spa-salon"],
    ["Hemsida för ett företag som säljer tjänster", "agency"],
  ] as const)("keeps the existing profile in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it("gives the brief a site-type hint for trades and publications", () => {
    expect(inferSiteTypeHintFromDomain("Hemsida för en snickare i Umeå")).toContain("local trade");
    expect(inferSiteTypeHintFromDomain("Bygg en nättidning för Vaxholm")).toContain("publication");
  });

  it("keeps Deep Brief site-type hints aligned with config/domain-rules.json", () => {
    expect(inferSiteTypeHintFromDomain("Skapa en sajt för ett boutiquehotell vid havet")).toBe(
      "hotel or hospitality site",
    );
    expect(inferSiteTypeHintFromDomain("Modern hemsida för en kreativ byrå")).toBe(
      "agency or services site",
    );
    expect(inferSiteTypeHintFromDomain("Meny och bokning för ett litet café")).toBe(
      "restaurant or cafe site",
    );
  });
});
