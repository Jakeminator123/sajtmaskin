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
    // The order itself still names the publication beside a link or a missing space.
    ["Vi är ett nyhetsmagasin om teknik, se https://tekniknytt.se", "publishing"],
    ["Kolla https://webbtidning.se och bygg en liknande nyhetssajt åt oss", "publishing"],
    ["Vi driver ett nyhetsmagasin.Se bilden för stilen", "publishing"],
    ["An online magazine about startups and pricing", "publishing"],
  ] as const)("classifies everyday trades and publications in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it.each([
    // A press mention or an editorial look is not a publication.
    ["Restaurang som blev omskriven i tidningen förra året", "restaurant"],
    ["Our café was featured in a magazine about food, add a quote", "restaurant"],
    ["Hemsida för restaurang Bryggan som blivit omskriven i en tidning om mat", "restaurant"],
    ["Portfolio for a photographer who works for a newspaper", "portfolio"],
    ["En frisörsalong med magasinskänsla och redaktionell stil", "spa-salon"],
    ["Hyr magasin för förvaring av möbler", "general"],
    // A link to a publication says where the business was seen.
    ["Hemsida för min byggfirma. Vi är omnämnda här: https://www.nyhetssajten.se/artikel/123", "trades"],
    ["Bygg en sajt åt rörmokare Lasse. Läs om oss på nättidning.se/lasse", "trades"],
    ["Restaurang Bryggan, se artikel: https://example.com/nyhetsmagasin/bryggan", "restaurant"],
    ["Hemsida för vår frisörsalong. Länk: [Nyhetsmagasin om hår](https://x.se/a)", "spa-salon"],
    ["Vi är en byggfirma. Pressfrågor: redaktionen@nyhetsmagasin.se", "trades"],
    ["Hemsida för ett företag som säljer tjänster", "agency"],
    // A trade word that names the customers of a shop, product or portfolio
    // is not the business itself: the earlier profiles keep the order.
    ["Webshop för VVS-produkter och badrumsinredning", "ecommerce"],
    ["An online store selling plumbing supplies with cart and checkout", "ecommerce"],
    ["SaaS för hantverkare: offertverktyg", "saas"],
    ["Bygg en B2B-plattform för elektriker med dashboard", "saas"],
    ["I am an independent contractor, build my portfolio", "portfolio"],
  ] as const)("keeps the existing profile in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it("still reads a trade business that calls itself a company or lists services", () => {
    // `agency` owns "företag", "company" and "services": trades must come first.
    expect(inferDomain("Plumbing company in Austin with services and reviews")).toBe("trades");
    expect(inferDomain("Hemsida för vårt VVS-företag i Luleå")).toBe("trades");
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
