import { describe, expect, it } from "vitest";
import { inferDomain } from "./domain-inference";

describe("canonical domain inference", () => {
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

  // H08: the first rule in list order used to win, so a generic word in an
  // earlier profile ("meny", "bar", "pricing", "workshop", "schedule",
  // "subscription", "platform") outranked the business the order names.
  it.each([
    ["Hemsida för rörmokare i Göteborg med tydlig meny", "trades"],
    ["Car repair workshop in Malmö", "trades"],
    ["Elektriker i Uppsala med tydlig pricing", "trades"],
    ["Plumber with an online booking schedule", "trades"],
    ["Städfirma med subscription för hemstädning varje vecka", "trades"],
    ["Snickare som håller workshop i möbelrenovering", "trades"],
    ["Boutique hotel with a rooftop bar", "hotel"],
    ["Wedding venue with a bar and a dinner menu", "event-venue"],
    ["Online course platform with pricing", "education"],
    ["Frisörsalong med meny över behandlingar och priser", "spa-salon"],
  ] as const)("H08: a specific term outranks a generic word in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  // H08 review: a business named only by a generic word ("bar", "platform",
  // "shop", "store") lost to any specific word later in the order: a course,
  // a conference or the customers of a SaaS or a shop.
  it.each([
    ["Bar och nattklubb i Stockholm med kurs i cocktails", "restaurant"],
    // A compound only matches at its end ("Thairestaurang"), and "meny" is a
    // feature word, so "Restaurangbar med meny och konferens" gives event-venue.
    ["Bar med meny och konferens", "restaurant"],
    ["Cocktail bar with event schedule and wedding venue rentals", "restaurant"],
    ["CRM platform for real estate agents", "saas"],
    ["Online shop selling plumbing parts", "ecommerce"],
    ["Store for handmade furniture by a carpenter", "ecommerce"],
    ["Hemsida med meny för en bar med kurs i cocktails", "restaurant"],
  ] as const)("H08: the order's first business word keeps its strength in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  // H08 review 2: a feature word names what the page should contain, not the
  // business, so it gets no strength even when it opens the order.
  it.each([
    ["Hemsida med tydlig meny för en rörmokare i Göteborg", "trades"],
    ["Sida med meny och bokning för elektriker", "trades"],
    ["Bygg en sida med meny, kontakt och priser för min frisörsalong", "spa-salon"],
    ["Pricing page and booking for a plumber", "trades"],
    ["Workshop-sida för bilverkstad", "trades"],
    ["Schedule and subscription page for a cleaning company", "trades"],
    ["Product page for a carpenter", "trades"],
  ] as const)("H08: an opening feature word does not name the business in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it("H08: lets the list order decide when the order has no specific term", () => {
    // Neither "meny" (restaurant) nor "företag" (agency) is specific.
    expect(inferDomain("Hemsida med tydlig meny för vårt företag")).toBe("restaurant");
  });

  // H08 review 3: a restaurant named by a food business word had only "meny"
  // left, which has no strength, so a wedding, conference, festival or course
  // won.
  it.each([
    ["Pizzeria med meny och catering till bröllop", "restaurant"],
    ["Pizzeria i Malmö med meny, öppettider och konferens", "restaurant"],
    ["Bageri med meny och kurs i surdegsbak", "restaurant"],
    ["Sushi med meny och festival-schema", "restaurant"],
    ["Food truck med meny som syns på festival", "restaurant"],
    ["Thairestaurang med meny och catering för konferens", "restaurant"],
    ["Kebab med meny, även catering till bröllop", "restaurant"],
  ] as const)("H08: a food business word names the restaurant in %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  // Catering, a menu and opening hours name no restaurant, a compound matches
  // only at its end, and "bar" never matches inside a word.
  it.each([
    ["Bröllopslokal med catering och meny", "event-venue"],
    ["Kurs i surdegsbak med schema", "education"],
    ["Webshop för restaurangutrustning", "ecommerce"],
    ["Barnkläder med meny och kurs i sömnad", "education"],
    ["Barber med meny och kurs i skäggvård", "spa-salon"],
  ] as const)("H08: food and compound words do not make a restaurant of %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });

  it("still reads a trade business that calls itself a company or lists services", () => {
    // `agency` owns "företag", "company" and "services": trades must come first.
    expect(inferDomain("Plumbing company in Austin with services and reviews")).toBe("trades");
    expect(inferDomain("Hemsida för vårt VVS-företag i Luleå")).toBe("trades");
  });

  it.each([
    ["Bygg en sajt för rörmokare Lasse. Lägg till en länk till ett nyhetsmagasin.", "trades"],
    ["Hemsida för rörmokare Lasse med länk till vårt nyhetsmagasin", "general"],
    ["Vår restaurang vill starta ett nyhetsmagasin om lokala råvaror.", "general"],
    ["Min rörfirma vill bygga ett nyhetsmagasin om hantverk.", "general"],
    ["Bygg ett nyhetsmagasin. Lägg till en länk till rörmokaren.", "publishing"],
    ["Skapa en sajt för ett boutiquehotell vid havet", "hotel"],
    ["Modern hemsida för en kreativ byrå", "agency"],
    ["Meny och bokning för ett litet café", "restaurant"],
    ["Bygg en hemsida för en frisörsalong i Malmö", "spa-salon"],
  ] as const)("uses the requested site's profile in the fallback: %s", (prompt, expected) => {
    expect(inferDomain(prompt)).toBe(expected);
  });
});
