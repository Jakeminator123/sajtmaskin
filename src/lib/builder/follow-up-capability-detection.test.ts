import { describe, expect, it } from "vitest";
import { detectFollowUpCapabilities } from "./follow-up-capability-detection";
import { ordersHostedBooking } from "./follow-up-capability-vocabulary";

describe("detectFollowUpCapabilities — empty / unrelated", () => {
  it("returns no capabilities for an empty message", () => {
    const result = detectFollowUpCapabilities("");
    expect(result.capabilities).toEqual([]);
    expect(result.capabilityIds).toEqual([]);
    expect(result.tierByCapability).toEqual({});
    expect(result.wordCount).toBe(0);
  });

  it("returns no capabilities for a generic color tweak", () => {
    const result = detectFollowUpCapabilities("ändra färgen på knappen");
    expect(result.capabilities).toEqual([]);
    expect(result.capabilityIds).toEqual([]);
  });

  it("returns no capabilities for a layout edit", () => {
    const result = detectFollowUpCapabilities("Flytta CTA-knappen under rubriken");
    expect(result.capabilities).toEqual([]);
  });
});

describe("detectFollowUpCapabilities — init mode", () => {
  it("accepts first-turn noun phrases without an add verb", () => {
    expect(
      detectFollowUpCapabilities("En enkel sajt med sökfunktion", {
        mode: "init",
      }).capabilityIds,
    ).toContain("site-search");
    expect(
      detectFollowUpCapabilities(
        "En hemsida för café med en karta",
        { mode: "init" },
      ).capabilityIds,
    ).toContain("map-display");
  });
});

describe("detectFollowUpCapabilities — visual-3d", () => {
  it("detects a generic 3D add-on (smoke run 2 prompt)", () => {
    const result = detectFollowUpCapabilities(
      "Skapa en 3d-kaffekopp som hoovrar och flyger ovanför",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    // 9 words → just over the generic word budget but no behaviour markers,
    // so still escalates to `specific` (the prompt has noun-rich detail).
    // What matters most here: it MUST not be `beyond-dossier` — `three-fiber-canvas`
    // alone can host a hovering coffee cup mesh.
    expect(result.tierByCapability["visual-3d"]).not.toBe("beyond-dossier");
  });

  it("detects a short generic 3D add-on as `generic`", () => {
    const result = detectFollowUpCapabilities("lägg till en 3D-grej");
    expect(result.capabilityIds).toEqual(["visual-3d"]);
    expect(result.tierByCapability["visual-3d"]).toBe("generic");
  });

  it("escalates to `specific` when the prompt describes interaction behaviour", () => {
    const result = detectFollowUpCapabilities(
      "Bygg en 3d-canvas där man målar och animation skiftar nyanser medan man målar",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.tierByCapability["visual-3d"]).toBe("specific");
  });

  it("escalates to `beyond-dossier` for physics-simulation language", () => {
    const result = detectFollowUpCapabilities(
      "lägg till physics-simulation av studsande tomater",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.tierByCapability["visual-3d"]).toBe("beyond-dossier");
  });

  it("escalates to `beyond-dossier` when @react-three/rapier is named", () => {
    const result = detectFollowUpCapabilities(
      "vill ha en scen med @react-three/rapier rigidbodies",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.tierByCapability["visual-3d"]).toBe("beyond-dossier");
  });
});

describe("detectFollowUpCapabilities — contact-form", () => {
  it("detects 'kontaktform' as `contact-form`", () => {
    const result = detectFollowUpCapabilities("lägg till en kontaktform");
    expect(result.capabilityIds).toEqual(["contact-form"]);
    expect(result.tierByCapability["contact-form"]).toBe("generic");
  });

  it("detects 'kontaktformulär'", () => {
    const result = detectFollowUpCapabilities(
      "Vi behöver ett kontaktformulär längst ner på sidan",
    );
    expect(result.capabilityIds).toContain("contact-form");
  });

  it("detects English 'contact form'", () => {
    const result = detectFollowUpCapabilities("add a contact form at the bottom");
    expect(result.capabilityIds).toContain("contact-form");
  });
});

describe("detectFollowUpCapabilities — booking", () => {
  it("detects a Cal.com booking-system follow-up", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett bokningssystem med Cal.com för konsultationer",
    );
    expect(result.capabilityIds).toContain("booking");
  });

  it("detects appointment scheduling in English", () => {
    const result = detectFollowUpCapabilities("add appointment scheduling for our services");
    expect(result.capabilityIds).toContain("booking");
  });

  it("detects an initial appointment-booking brief without an add verb", () => {
    const result = detectFollowUpCapabilities(
      "En frisörsajt där kunder kan boka tid online",
      { mode: "init" },
    );
    expect(result.capabilityIds).toContain("booking");
  });

  it("detects plural appointment actions and subject/modal forms", () => {
    for (const prompt of [
      "customers can schedule appointments online",
      "customers can book appointments",
      "kunder kan boka tider",
      "boka tid",
      "schedule an appointment",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).toContain("booking");
    }
  });

  it("detects possessive appointment objects and Swedish service nouns", () => {
    for (const prompt of [
      "customers can schedule their appointments online",
      "customers can book a consultation online",
      "customers can book a meeting online",
      "kunder ska kunna boka sina tider online",
      "kunder ska kunna boka konsultationer online",
      "boka en ledig tid",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).toContain("booking");
      expect(
        detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds,
      ).toContain("booking");
    }
  });

  it("vetoes inventory-first booking phrases", () => {
    for (const prompt of [
      "add a hotel booking system",
      "add a room booking calendar",
      "table booking for our restaurant",
      "hotellbokningssystem",
      "rumsbokning",
      "boka bord",
      "lägg till Cal.com-hotellbokningssystem",
      "lägg till Cal.com för rumsbokning",
      "lägg till Cal.com så kunder kan boka bord",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("booking");
    }
  });

  it("vetoes modified and compound inventory resources", () => {
    for (const prompt of [
      "add a booking system for rental cars",
      "add a booking system for football fields",
      "add a booking system for event spaces",
      "lägg till ett bokningssystem för konferensrum",
      "add appointment scheduling for rental cars",
      "lägg till ett bokningssystem för padel",
      "lägg till onlinebokning för golf",
      "add a booking system for tennis",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("booking");
    }
  });

  it("vetoes direct inventory-booking verbs across the shared resource set", () => {
    for (const prompt of [
      "lägg till ett bokningssystem för att boka padelbana",
      "boka tennisbana",
      "boka golfbana",
      "boka lokal",
      "boka bil",
      "boka utrustning",
      "book a padel court",
      "book equipment",
      // Pair the direct verbs with another positive booking cue so these cases
      // prove the veto, rather than passing only because no pattern matched.
      "lägg till Cal.com så kunder kan boka tennisbana",
      "lägg till Cal.com så kunder kan boka golfbana",
      "lägg till Cal.com så kunder kan boka lokal",
      "lägg till Cal.com så kunder kan boka bil",
      "lägg till Cal.com så kunder kan boka utrustning",
      "add Cal.com so customers can book a padel court",
      "add Cal.com so customers can book equipment",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("booking");
    }
  });

  it("keeps an independent appointment clause when another clause books inventory", () => {
    const result = detectFollowUpCapabilities(
      "add Cal.com appointment scheduling for consultations and let customers book equipment",
    );

    expect(result.capabilityIds).toContain("booking");
  });

  it("does not route inventory reservations to Cal.com", () => {
    for (const prompt of [
      "lägg till ett bokningssystem för hotellrum",
      "lägg till onlinebokning för restaurangbord",
      "lägg till ett bokningssystem för padelbanor",
      "add a booking system for rental equipment",
      "lägg till ett bokningssystem för utrustning",
      "lägg till ett bokningssystem för fordon",
      "lägg till ett bokningssystem för sportbanor",
      "lägg till ett bokningssystem för lokaler",
      "lägg till onlinebokning för bord",
      "lägg till ett bokningssystem för rum",
      "lägg till en bokningskalender för rum",
      "lägg till tidsbokning för bord",
      "lägg till en bokningskalender för lokaler",
      "add a booking system for rooms",
      "add a booking system for tables",
      "add a booking system for courts",
      "add a booking system for restaurant tables",
      "add a booking system for tennis courts",
      "add a booking system for sports fields",
      "add a booking system for a restaurant",
      "add a booking system for our hotel",
      "add Cal.com booking for hotel rooms",
      "lägg till ett bokningssystem för en restaurang",
      "lägg till ett bokningssystem för vårt hotell",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("booking");
    }
  });

  it("does not let incidental inventory nouns suppress real appointments", () => {
    for (const prompt of [
      "lägg till ett bokningssystem för konsultationer i våra lokaler",
      "add appointment scheduling for interviews in hotel rooms",
      "lägg till Cal.com-bokning för restaurangens personalmöten",
      "lägg till Cal.com-bokning för konsultationer på hotellrum",
      "lägg till tidsbokning för personalmöten vid restaurangbord",
      "add online booking for a clinic",
      "add appointment scheduling for restaurant staff meetings",
      "add Cal.com booking for consultations in hotel rooms",
      "boka tid i vårt behandlingsrum",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).toContain("booking");
    }
  });

  // The kube's own «Boka»-buttons (`kostnadsfri/alina-questions.ts`) are
  // appointment phrases, also with the neuter article (2026-12-10, #2177). The
  // hit no longer decides the provider in the campaign's first build: there the
  // button is a booking request and the hosted scheduler needs an explicit
  // order (dokument 05 §3B, `campaign-first-build-booking.test.ts`).
  it("reads the kube's appointment buttons as appointment phrases, with the neuter article", () => {
    for (const prompt of [
      "Boka ett möte",
      "Anmäla sig eller boka ett möte",
      "Boka ett första samtal",
      "Boka en tid",
      "Boka en tid eller transport",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).toContain("booking");
      expect(
        detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds,
      ).toContain("booking");
      expect(ordersHostedBooking(prompt)).toBe(false);
    }
  });

  it("tells an explicit order for the hosted scheduler from a bare appointment phrase", () => {
    for (const prompt of [
      "Boka ett möte via Cal.com",
      "Vi vill ha ett bokningssystem",
      "En riktig bokningskalender med lediga tider",
      "Kunderna ska kunna boka med kalenderbokning",
      "add online booking for a clinic",
      "Vi har inte Cal.com än, men vill ha Cal.com-bokning",
      "Vi använder Timma i dag men vill ha ett nytt bokningssystem",
    ]) {
      expect(ordersHostedBooking(prompt)).toBe(true);
    }
    for (const prompt of [
      "Boka en tid",
      "Inte Cal.com, bara ett formulär",
      "tidsbokning",
      "",
      // A negated provider decides alone, and a system the customer already has is no order.
      "Inte Cal.com, men ett riktigt bokningssystem",
      "Vi använder Timma som bokningssystem",
      "Kunderna bokar i Bokadirekt, som är vårt bokningssystem",
      "We use Timma as our booking system",
    ]) {
      expect(ordersHostedBooking(prompt)).toBe(false);
    }
  });

  // SM-185: a booking system the customer already has is no order, in any form,
  // while an explicit order for one still is.
  it.each([
    "Lägg till ett bokningssystem",
    "Jag vill ha onlinebokning",
    "Vi behöver en bokningskalender på startsidan",
    "Bygg ett bokningssystem med lediga tider",
    "Skapa onlinebokning för behandlingarna",
    "Sajten ska ha ett bokningssystem",
    "Vi har Bokadirekt i dag men vill byta till ett nytt bokningssystem",
    "Vi har redan Timma, men lägg till ett bokningssystem på sajten",
    "Add a booking system",
    "I want online booking",
    "We need a booking calendar",
    "We use Timma today but want a new booking system",
    "We have to add a booking system",
    "Set up online booking with available times",
  ])("an explicit order for a booking system orders the hosted scheduler: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(true);
  });

  it.each([
    "Vi använder bokningssystemet Timma",
    "Vi har redan ett bokningssystem",
    "Vi har ett bokningssystem",
    "Vi har redan onlinebokning via Bokadirekt",
    "Länka till vårt bokningssystem",
    "Lägg till en länk till vårt bokningssystem",
    "Vårt nuvarande bokningssystem är Timma",
    "Det befintliga bokningssystemet ska vara kvar",
    "Kunderna använder bokningskalendern i Timma",
    "Vi kör med bokningssystemet Timma sedan länge",
    "We already have a booking system",
    "We already use online booking through Timma",
    "Link to our booking system",
    "Add a button that opens our booking system",
    "Our current booking system is Timma",
    "Keep the existing booking system",
  ])("a booking system the customer already has is no order: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(false);
  });

  // The review of #2239 (head 47c94d635): orders the first rule dropped, and
  // the phrases it got right. Both directions are locked (B7: an explicit order
  // is never dropped silently).
  it.each([
    // A swap word orders, also before an owner word.
    "Byt ut vårt bokningssystem mot ett nytt",
    "Byt ut vårt gamla bokningssystem",
    "Ersätt vårt bokningssystem",
    "Vi vill byta ut vårt bokningssystem",
    "Vi vill ersätta vårt nuvarande bokningssystem med något bättre",
    "Replace our booking system with a new one",
    // A later order points back across «men»/«but» and the next sentence.
    "Vi har redan ett bokningssystem, men vill ha ett nytt",
    "Vi har redan ett bokningssystem men vill ha ett nytt bokningssystem",
    "Vi har ett bokningssystem som inte fungerar, bygg ett nytt",
    "Vi har ett bokningssystem men det är dåligt. Vi vill ha ett nytt.",
    "We have a booking system but want a new one",
    "Vi har inget bokningssystem idag, lägg till ett",
    // A use word after the noun belongs to the visitors, not to the customer's system.
    "Ett enkelt bokningssystem som kunderna använder från mobilen",
    "Ett bokningssystem som alla redan kan använda",
    "Bokningssystem som kunderna använder själva",
    "Bokningssystem, kunderna använder mest mobilen",
    "Onlinebokning eftersom vi redan har fullt i telefonen",
    "Ett bokningssystem så att kunderna slipper ringa som de gör nu",
    "A booking system that customers already know how to use",
    "We need a booking system that our clients already use on their phones",
    "Online booking because we are already overloaded with calls",
    // Rule 4: an order word before the noun wins over a use word before it.
    "Vi kör med Timma och vill ha ett nytt bokningssystem",
    // «men»/«but» end the clause, so the use word before them does not count.
    "Vi använder Timma men onlinebokning på sajten vore bättre",
    "We use Timma but online booking on the site would be better",
  ])("review of #2239: an explicit order is kept: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(true);
  });

  it.each([
    "Vi har ett bra bokningssystem redan",
    "Vi har ett bokningssystem som heter Timma",
    "Vi har bokningssystem via Bokadirekt",
    "Timma är vårt bokningssystem",
    "Bokningssystemet vi använder är Timma",
    "Bokningssystemet Timma använder vi redan",
    "Vi tar emot bokningar i Timma, vårt bokningssystem",
    "Kunderna bokar redan via vårt bokningssystem",
    "Vi behåller vårt bokningssystem",
    "Vi vill behålla vårt nuvarande bokningssystem",
    "Vi är frisörer och kör med bokningssystemet Timma",
    "Vårt bokningssystem är Timma och det fungerar bra",
    "Our booking system is Timma",
    "We have a booking system",
    "Keep our current booking system",
    "We want to keep our booking system",
    "Vi har ett eget bokningssystem",
    "We have our own booking system",
    "Behåll bokningssystemet vi har",
    "Vi vill ha kvar bokningssystemet i Timma",
    // Rule 4 reads order words before the noun only.
    "Vi använder bokningssystemet Timma och behöver bara en länk dit",
    // A negated mention orders nothing, also without a provider name.
    "Inget bokningssystem tack",
    "Vi vill inte ha något bokningssystem",
    "Vi har inget bokningssystem idag",
  ])("review of #2239: the customer's own system or a refusal is no order: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(false);
  });

  // SM-218: a name right after the noun, or a genitive right before it, names a
  // system someone already runs, not an order for Cal.com.
  it.each([
    "Länka till bokningssystemet Timma",
    "Lägg till en länk till bokningssystemet Timma",
    "Visa bokningssystemet Bokadirekt på sajten",
    "Vi tar bokningar via Bokadirekts bokningssystem",
    "Lägg till en knapp till Bokadirekts bokningssystem",
    "Add a button to Timma's booking system",
  ])("SM-218: a named or genitive booking system is no order: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(false);
  });

  it.each([
    // A pointing-back order still wins over the name.
    "Vi har bokningssystemet Timma men vill ha ett nytt",
    // «I» is no name.
    "We want a booking system I can manage myself",
    "Lägg till ett bokningssystem",
  ])("SM-218: an order is kept next to a name: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(true);
  });

  // Second review of #2239 (head 6230364b1): a pointing-back order is read in
  // the next sentence part only, and a swap word only right before the noun.
  // Known limit, not locked here: «Vi använder Timma som bokningssystem. Vår
  // sajt är gammal och vi vill ha en ny.» still orders («och» does not end the
  // part), and so does «We already have a booking system. Our website is
  // outdated and we need a new one.»
  it.each([
    // No booking noun at all.
    "Lägg till ett formulär",
    "Vi vill ha ett nytt foto",
    "Byt till mörkt tema",
    "Vi använder Timma. Lägg till ett kontaktformulär.",
    "Switch to a dark theme",
    "Add one more section",
    "Loggan är gammal, vi vill ha en ny.",
    // A refusal, then an order that points back to something else.
    "Inget bokningssystem tack, men lägg till ett kontaktformulär",
    "Inget bokningssystem tack. Loggan är gammal, vi vill ha en ny.",
    "Vi vill inte ha något bokningssystem. Kontaktformuläret är fult, bygg ett nytt.",
    "Inget bokningssystem. Menyn är rörig, skapa en ny.",
    "No booking system please. Our logo is dated, we want a new one.",
    "We don't need a booking system. The gallery is broken, build a new one.",
    "Inget bokningssystem tack, men en FAQ vore bra. Lägg till en.",
    // The customer's system, then an order that points back to something else.
    "Vi har redan ett bokningssystem. Hemsidan är gammal, vi behöver en ny.",
    "Vårt bokningssystem är Timma. Vi saknar en blogg, lägg till en.",
    "Bokningssystemet vi använder är Timma. Loggan är suddig, vi vill ha en ny.",
    "Our booking system is Timma. We have no blog, please add one.",
    "Vi har redan ett bokningssystem, men hemsidan behöver en ny look. Skapa en.",
    "Vi har Timma som bokningssystem. Ett nyhetsbrev vill vi ha, lägg till ett tack",
    "Our booking system is Timma. A newsletter signup would be good, add one please",
    "Vi har redan ett bokningssystem. Om menyn. Loggan är gammal. Vi vill ha en ny.",
    "Vårt bokningssystem är Timma. Färgerna. Typsnittet. Vi vill ha ett nytt.",
    "We already have a booking system. Colors. Fonts. The logo is old, we want a new one.",
    // A swap word about something else near the customer's system.
    "Ersätt telefonnumret med en länk till vårt bokningssystem",
    "Byt ut knappen Ring oss mot en länk till vårt bokningssystem",
    "Byt ut bilderna och länka till vårt bokningssystem",
    "Replace the phone number with a link to our booking system",
    "Switch the hero button to point to our booking system",
    "Byt till mörkt tema och behåll vårt bokningssystem",
    "Swap the colors, keep our current booking system",
    "Byt till en ljusare färg på knappen som går till vårt bokningssystem",
    "Ersätt texten Boka nu med Boka via vårt bokningssystem",
  ])("second review of #2239: orders no booking: «%s»", (prompt) => {
    expect(ordersHostedBooking(prompt)).toBe(false);
  });

  it("keeps the resource veto and the bare «Boka» button out of booking", () => {
    for (const prompt of [
      "Boka",
      "Boka ett bord",
      "Boka ett rum",
      "boka ett mötesrum",
      "Boka bord",
      "Boka rum",
      "lägg till Cal.com så kunder kan boka ett bord",
      "lägg till Cal.com så kunder kan boka ett rum",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("booking");
      expect(
        detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds,
      ).not.toContain("booking");
    }
  });

  it("leaves «Boka en visning» unmatched until the owner decides", () => {
    // A property viewing is not named by the booking policy; open owner question.
    expect(detectFollowUpCapabilities("Boka en visning").capabilityIds).not.toContain("booking");
  });
});

describe("detectFollowUpCapabilities — payments", () => {
  it("detects 'stripe checkout'", () => {
    const result = detectFollowUpCapabilities("lägg till stripe-checkout på prissidan");
    expect(result.capabilityIds).toContain("payments");
  });

  it("detects 'betala med kort'", () => {
    const result = detectFollowUpCapabilities(
      "användaren ska kunna betala med kort i kassan",
    );
    expect(result.capabilityIds).toContain("payments");
  });

  it.each(["lägg till en knapp så att man kan gå till kassan", "besökaren ska kunna gå vidare till kassan", "lägg till en kassa"])(
    "detects the checkout step and the bare word kassa: %s",
    (message) => {
      expect(detectFollowUpCapabilities(message).capabilityIds).toContain("payments");
    },
  );

  it.each([
    "skriv att man betalar i kassan när man hämtar maten",
    "visa två kassor",
    "gör kassorna tydligare",
    "skriv att medlemsavgiften går till kassan",
    "ta bort kassan",
  ])("does not add payments for an inflected kassa outside the checkout step: %s", (message) => {
    // K1 (review of #2035): "kassan" alone is the till or a fund as often as a checkout.
    expect(detectFollowUpCapabilities(message).capabilityIds).not.toContain("payments");
  });

  it("does not detect kassa compounds", () => {
    expect(detectFollowUpCapabilities("lägg till en bild på ett kassaskåp och en kassabok").capabilityIds)
      .not.toContain("payments");
  });
});

describe("detectFollowUpCapabilities — vague access wording", () => {
  // 2026-07-25 observation session: "en /personal-sida där bara personalen kan
  // sköta det" made the design round claim both a login and a database. The
  // phrasing is a hint about who a page is FOR, not a request for a login —
  // only an explicit ask ("logga in", "konto") may switch on auth.
  it("does not switch on auth or database for 'bara personalen'", () => {
    const result = detectFollowUpCapabilities(
      "koppla på nyhetsbrev via Mailchimp, lägg till en /personal-sida där bara personalen kan sköta det",
    );

    expect(result.capabilityIds).not.toContain("auth");
    expect(result.capabilityIds).not.toContain("database");
  });

  it("still detects auth when the user actually asks for a login", () => {
    const result = detectFollowUpCapabilities(
      "lägg till inloggning så personalen kan logga in på /personal",
    );

    expect(result.capabilityIds).toContain("auth");
  });
});

describe("detectFollowUpCapabilities — negated capabilities", () => {
  it("does not detect auth or payments when the user explicitly forbids them", () => {
    const result = detectFollowUpCapabilities(
      "Lägg till en flygande 3D-anka. Lägg inte till backend, API-routes, auth, betalning eller externa tjänster.",
    );

    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.capabilityIds).not.toContain("auth");
    expect(result.capabilityIds).not.toContain("payments");
  });

  // Codex P2 på #592: negationsfönstret får inte svälja en NY imperativ-sats
  // efter kommat — "no auth, add a map" ska tysta auth men släppa igenom map.
  it("detects map-display in 'no auth, add a map' (clause-aware negation window)", () => {
    const result = detectFollowUpCapabilities("no auth, add a map");
    expect(result.capabilityIds).toContain("map-display");
    expect(result.capabilityIds).not.toContain("auth");
  });

  it("detects database in 'lägg inte till auth, lägg till postgres'", () => {
    const result = detectFollowUpCapabilities("lägg inte till auth, lägg till postgres");
    expect(result.capabilityIds).toContain("database");
    expect(result.capabilityIds).not.toContain("auth");
  });

  // Adversativt "but" bryter också negationens räckvidd.
  it("detects map-display in 'no auth but add a map of our office'", () => {
    const result = detectFollowUpCapabilities("no auth but add a map of our office");
    expect(result.capabilityIds).toContain("map-display");
    expect(result.capabilityIds).not.toContain("auth");
  });

  // Kontroll: ett komma som bara fortsätter den negerade listan avslutar
  // INTE fönstret ("inte backend, auth eller betalning" negerar alla tre).
  it("keeps a comma-separated negated list fully negated", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en karta. lägg inte till backend, auth eller betalning",
    );
    expect(result.capabilityIds).toContain("map-display");
    expect(result.capabilityIds).not.toContain("auth");
    expect(result.capabilityIds).not.toContain("payments");
  });
});

describe("detectFollowUpCapabilities — assorted dossier capabilities", () => {
  it("detects 'karusell' as `carousel`", () => {
    const result = detectFollowUpCapabilities("ha en karusell med produktbilder");
    expect(result.capabilityIds).toContain("carousel");
  });

  it("detects 'cmd+k' as `command-palette`", () => {
    const result = detectFollowUpCapabilities("lägg till en cmd+k command-palette");
    expect(result.capabilityIds).toContain("command-palette");
  });

  it("detects 'nyhetsbrev' as `newsletter-subscribe`", () => {
    const result = detectFollowUpCapabilities("ett nyhetsbrev-formulär i footern");
    expect(result.capabilityIds).toContain("newsletter-subscribe");
  });

  it("detects 'plausible' as `analytics`", () => {
    const result = detectFollowUpCapabilities("koppla på plausible analytics");
    expect(result.capabilityIds).toContain("analytics");
  });

  // visitor-counter (2026-09-02): owners ask for a "räknare", not "analytics".
  it("detects a plain-language visitor counter ask as `analytics`", () => {
    for (const prompt of [
      "lägg till en räknare för hur många besökare som kommer till hemsidan",
      "jag vill ha en besöksräknare",
      "skapa en statistiksida så jag kan se hur många som besöker sajten",
      "add a visitor counter",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).toContain("analytics");
    }
  });

  it("does NOT read an ordinary user list or a countdown as `analytics`", () => {
    for (const prompt of [
      "visa användare i en lista på adminsidan",
      "lägg till en nedräknare till releasen",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).not.toContain("analytics");
    }
  });

  it("does NOT detect parked `error-tracking` (sentry-error-tracking parkerad 2026-08-06)", () => {
    const result = detectFollowUpCapabilities("lägg till sentry för error-tracking");
    expect(result.capabilityIds).not.toContain("error-tracking");
  });

  it("detects 'ai-chatt' as `ai-chat`", () => {
    const result = detectFollowUpCapabilities("lägg till en ai-chatt-widget");
    expect(result.capabilityIds).toContain("ai-chat");
  });

  it("detects 'inloggning' as `auth`", () => {
    const result = detectFollowUpCapabilities("vi behöver inloggning med lösenord");
    expect(result.capabilityIds).toContain("auth");
  });
});

describe("detectFollowUpCapabilities — interactive-game", () => {
  it.each([
    "Bygg ett Tetris-inspirerat bildgalleri.",
    "Build a Pong tournament landing page.",
  ])("keeps game references out of the dossier for %s", (prompt) => {
    expect(detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds).not.toContain("interactive-game");
    expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("interactive-game");
  });

  it("detects a requested visitor action without treating the whole prompt as an add command", () => {
    const result = detectFollowUpCapabilities("Låt besökarna spela Pong på turneringssidan före matchen.");
    expect(result.capabilityIds).toEqual(["interactive-game"]);
  });

  it("detects 'Pac-Man' as `interactive-game`", () => {
    const result = detectFollowUpCapabilities("lägg till ett Pac-Man på startsidan");
    expect(result.capabilityIds).toContain("interactive-game");
  });

  it("detects 'Snake' with hyphen form", () => {
    const result = detectFollowUpCapabilities("bygga ett snake-game");
    expect(result.capabilityIds).toContain("interactive-game");
  });

  it("detects 'platformer' in English", () => {
    const result = detectFollowUpCapabilities("add a tiny platformer demo to the hero");
    expect(result.capabilityIds).toContain("interactive-game");
  });

  it("detects 'tv-spel' compound", () => {
    const result = detectFollowUpCapabilities("bygg ett tv-spel för barnen");
    expect(result.capabilityIds).toContain("interactive-game");
  });

  it("detects 'bygg ett spel' add-verb form", () => {
    // ADD_VERB_PATTERNS in follow-up-capability-detection.ts already covers
    // `bygg(er|de)?` — so "bygg ett spel" triggers the add-verb guard AND
    // the interactive-game vocabulary pattern for "bygg ett spel".
    const result = detectFollowUpCapabilities("bygg ett spel där man samlar frukter");
    expect(result.capabilityIds).toContain("interactive-game");
  });

  it("vetoes 'spela upp musik' media playback", () => {
    const result = detectFollowUpCapabilities("lägg till en knapp som spelar upp musik");
    expect(result.capabilityIds).not.toContain("interactive-game");
  });

  it("vetoes 'gaming-news' sales page phrasing", () => {
    const result = detectFollowUpCapabilities(
      "bygg en gaming-news blog med senaste spel-nyheterna",
    );
    expect(result.capabilityIds).not.toContain("interactive-game");
  });

  it("vetoes 'gaming news' (space-separated) phrasing", () => {
    // Post-review: the veto used to require hyphen between gaming & news.
    const result = detectFollowUpCapabilities(
      "bygg en gaming news portal med recensioner",
    );
    expect(result.capabilityIds).not.toContain("interactive-game");
  });

  it("vetoes 'tv-spel butik' retail phrasing", () => {
    // Post-review: "tv-spel butik" (space before butik) is a retail
    // store, not a game build. Narrower veto now handles this case.
    const result = detectFollowUpCapabilities(
      "bygg en hemsida för en tv-spel butik med öppettider och lagerstatus",
    );
    expect(result.capabilityIds).not.toContain("interactive-game");
  });

  it("vetoes 'rollspel' and 'skådespel' compounds", () => {
    const resultA = detectFollowUpCapabilities("beskrivning av ett rollspel för teambuilding");
    const resultB = detectFollowUpCapabilities("en teater-sida med bilder från skådespelet");
    expect(resultA.capabilityIds).not.toContain("interactive-game");
    expect(resultB.capabilityIds).not.toContain("interactive-game");
  });

  it("detects game + visual-3d when the prompt describes both (dolphin Pac-Man)", () => {
    // Reviewer's canonical example: "bygg Pac-Man med delfiner". The
    // prompt carries an interactive-game signal ("Pac-Man"), and the
    // delfiner term is flavour, not a 3D cue. The dossier selector
    // downstream should only pick `interactive-game-loop` here; a
    // separate explicit "3D" token would be required to also light up
    // `visual-3d`.
    const result = detectFollowUpCapabilities("bygg Pac-Man med delfiner");
    expect(result.capabilityIds).toContain("interactive-game");
    expect(result.capabilityIds).not.toContain("visual-3d");
  });

  it("detects game AND visual-3d when the prompt explicitly asks for 3D", () => {
    const result = detectFollowUpCapabilities(
      "bygg ett 3D-arcade-game med fysik",
    );
    expect(result.capabilityIds).toContain("interactive-game");
    expect(result.capabilityIds).toContain("visual-3d");
  });
});

describe("detectFollowUpCapabilities — parallax (parked 2026-07-22)", () => {
  it("does NOT detect any parallax capability — parallax is freehand guidance now", () => {
    // The parallax dossier pair was parked; a parallax ask is an ordinary
    // content/design edit, never a dossier injection.
    for (const prompt of [
      "ha en pointer-parallax på hero-bilden",
      "lägg till en parallax-effekt",
    ]) {
      const result = detectFollowUpCapabilities(prompt);
      expect(result.capabilityIds).not.toContain("parallax-pointer");
      expect(result.capabilityIds).not.toContain("parallax-scroll");
    }
  });
});

describe("detectFollowUpCapabilities — multiple capabilities", () => {
  it("detects two capabilities when the prompt asks for both", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en kontaktform och en sökfunktion på sajten",
    );
    expect(result.capabilityIds).toContain("contact-form");
    expect(result.capabilityIds).toContain("site-search");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Plan 11 / open-question #12: capability-modify vs capability-add
// ─────────────────────────────────────────────────────────────────────────
//
// Background: chat `b71dafb3` (Plan 01 smoke run B) generated a working
// `floating-coffee-overlay.tsx` on the init turn. The user then wrote
//
//   "gör pricken till en kaffekopp som häller kaffe när jag nuddar
//    den med musen"
//
// Capability detection fired `visual-3d` from "kaffekopp" — correctly —
// but the follow-up was classified as `capability-add`, which made
// `selectDossiersForRequest` re-inject the `three-fiber-canvas` dossier
// shell + an error-boundary on top of the working overlay file. The
// user's preview rendered an empty canvas where the working scene used
// to be.
//
// These tests assert the new `referencesExistingCapability` signal so
// the upstream pipeline can route the prompt through `capability-modify`
// (suppressing dossier-shell re-injection) instead.
describe("detectFollowUpCapabilities — plan 11 bug 3: capability-modify reference markers", () => {
  it("flags referencesExistingCapability when 'pricken' appears alongside a 3d capability noun", () => {
    // The user is mutating the existing 3D output ("pricken") into a new
    // form. The "3d-kaffekopp" token fires `visual-3d` detection AND
    // "pricken" is a MODIFY_REFERENCE_MARKERS hit — the combination must
    // route to capability-modify, not capability-add.
    const result = detectFollowUpCapabilities(
      "gör pricken till en 3d-kaffekopp som häller kaffe när jag nuddar den med musen",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(true);
    expect(result.modifyReferenceMatches.length).toBeGreaterThan(0);
  });

  it("flags referencesExistingCapability when 'bubblan' references the existing scene", () => {
    const result = detectFollowUpCapabilities(
      "byt ut bubblan mot en 3d-kaffekopp",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(true);
  });

  it("flags a bubble/circle placeholder complaint as a visual-3d modify request", () => {
    const result = detectFollowUpCapabilities(
      "Har som en bubbla, ingen hamburgare.. Den ska flyga omkring ovandför sajtens förstasida.. skapa en ha,mburgare som gör detta",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(true);
    expect(result.modifyReferenceMatches).toContain("bubbla");
  });

  it("flags referencesExistingCapability for 'den 3D-grejen' shorthand", () => {
    const result = detectFollowUpCapabilities(
      "ändra den 3D-grejen så den roterar långsammare",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(true);
  });

  it("does NOT flag referencesExistingCapability for a fresh capability-add prompt", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en 3d-kaffekopp som hoovrar och flyger ovanför",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(false);
    expect(result.modifyReferenceMatches).toEqual([]);
  });

  it("does NOT flag referencesExistingCapability when the modify-reference appears without a capability noun", () => {
    // Bare "byt ut den" with no dossier-mappable noun is a refine intent
    // and must not trigger the capability-modify branch — otherwise we'd
    // suppress dossier injection on prompts that never named a
    // capability in the first place.
    const result = detectFollowUpCapabilities(
      "byt ut den mot något snyggare",
    );
    expect(result.capabilityIds).toEqual([]);
    expect(result.referencesExistingCapability).toBe(false);
  });

  it("flags referencesExistingCapability for English 'turn it into' phrasing", () => {
    const result = detectFollowUpCapabilities(
      "turn it into a 3d coffee cup that pours when I hover",
    );
    expect(result.capabilityIds).toContain("visual-3d");
    expect(result.referencesExistingCapability).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Section capabilities after the 2026-07-22 taxonomy: the #242 content-
// section dossiers (logo-cloud/stats-counter/feature-grid/cta-section/
// stepper/marquee/faq/pricing/testimonials) were PARKED — those phrases are
// ordinary content edits now. What remains here is the carousel vs
// gallery-lightbox disambiguation, which still routes to real dossiers.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — media section capabilities", () => {
  it("detects an enlargeable image gallery as `gallery-lightbox`", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett bildgalleri där man kan förstora bilder",
    );
    expect(result.capabilityIds).toContain("gallery-lightbox");
    expect(result.capabilityIds).not.toContain("carousel");
  });

  it("detects English 'image gallery' as `gallery-lightbox`, not `carousel`", () => {
    const result = detectFollowUpCapabilities("add an image gallery with a lightbox");
    expect(result.capabilityIds).toContain("gallery-lightbox");
    expect(result.capabilityIds).not.toContain("carousel");
  });

  it("control: an explicit 'bildkarusell' still maps to `carousel`", () => {
    const result = detectFollowUpCapabilities("lägg till en bildkarusell i hero");
    expect(result.capabilityIds).toContain("carousel");
    expect(result.capabilityIds).not.toContain("gallery-lightbox");
  });

  it("control: an explicit 'slider' still maps to `carousel`", () => {
    const result = detectFollowUpCapabilities("lägg till en slider med tre bilder");
    expect(result.capabilityIds).toContain("carousel");
    expect(result.capabilityIds).not.toContain("gallery-lightbox");
  });

  // FP guard (Codex P2 round 2): a gallery with a swipe/slider cue must route
  // to carousel, not the click-to-enlarge lightbox.
  it("routes 'image gallery with swipe navigation' to carousel, not gallery-lightbox", () => {
    const result = detectFollowUpCapabilities("add an image gallery with swipe navigation");
    expect(result.capabilityIds).toContain("carousel");
    expect(result.capabilityIds).not.toContain("gallery-lightbox");
  });

  it("does NOT detect any capability for parked section phrases (content edits now)", () => {
    // Former #242 section-dossier phrases — after parking these are plain
    // content edits and must not select any dossier capability at all.
    for (const prompt of [
      "lägg till kundloggor under hero",
      "lägg till nyckeltal som räknar upp",
      "lägg till feature cards/tjänstekort",
      "lägg till en CTA längst ner",
      "add a multi step form",
      "add scrolling brand logos",
    ]) {
      const ids = detectFollowUpCapabilities(prompt).capabilityIds;
      for (const parked of [
        "logo-cloud",
        "stats-counter",
        "feature-grid",
        "cta-section",
        "stepper",
        "marquee",
        "faq-section",
        "pricing-section",
        "testimonials-section",
      ]) {
        expect(ids).not.toContain(parked);
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Sök & karta — new key-free soft dossiers (2026-07-22): local-site-search
// (`site-search`), maplibre-map (`map-display`) + the command-search →
// command-palette rename (cmdk-command-palette).
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — site-search / map-display / command-palette", () => {
  it("detects 'sök på sajten' as site-search", () => {
    const result = detectFollowUpCapabilities("lägg till sök på sajten");
    expect(result.capabilityIds).toContain("site-search");
  });

  it("detects 'sökfunktion' as site-search", () => {
    const result = detectFollowUpCapabilities("vi vill ha en sökfunktion på sidan");
    expect(result.capabilityIds).toContain("site-search");
  });

  it("detects a hitta-hit map ask as map-display", () => {
    const result = detectFollowUpCapabilities("lägg till en karta som visar hitta hit");
    expect(result.capabilityIds).toContain("map-display");
  });

  it("detects 'visa vår adress på en karta' as map-display (init noun phrase)", () => {
    // No add verb — the phrase is a first-turn noun request, so init mode
    // (which skips the add-verb gate) is the realistic entry point.
    const result = detectFollowUpCapabilities("visa vår adress på en karta", {
      mode: "init",
    });
    expect(result.capabilityIds).toContain("map-display");
  });

  it("detects a 'cmd+k command-palette' ask as command-palette", () => {
    const result = detectFollowUpCapabilities("lägg till en cmd+k command-palette");
    expect(result.capabilityIds).toContain("command-palette");
  });

  it("detects a BARE 'cmd+k' / 'ctrl+k' ask (literal plus sign)", () => {
    // Test-sync finding 2026-07-22: the old pattern class lacked `+`, so the
    // most common literal spelling never matched on its own.
    expect(
      detectFollowUpCapabilities("lägg till cmd+k för snabbnavigering").capabilityIds,
    ).toContain("command-palette");
    expect(
      detectFollowUpCapabilities("lägg till ctrl+k för snabbnavigering").capabilityIds,
    ).toContain("command-palette");
  });

  it("detects bare English 'login' as auth (test-sync gap: 'add supabase login')", () => {
    const result = detectFollowUpCapabilities("add supabase login");
    expect(result.capabilityIds).toContain("auth");
  });

  // Sitemaps/heatmaps are not maps of places (map-display veto).
  it("does NOT detect map-display for sitemap/heatmap asks", () => {
    expect(
      detectFollowUpCapabilities("lägg till en sitemap för sajten").capabilityIds,
    ).not.toContain("map-display");
    expect(
      detectFollowUpCapabilities("add a heatmap of user clicks").capabilityIds,
    ).not.toContain("map-display");
  });

  // The palette is app navigation, not content search (site-search veto).
  it("does NOT detect site-search for a 'command palette' ask", () => {
    const result = detectFollowUpCapabilities("add a command palette");
    expect(result.capabilityIds).not.toContain("site-search");
    expect(result.capabilityIds).toContain("command-palette");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// dashboard-charts — soft dossier promoted from legacy import (2026-07-08)
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — dashboard-charts", () => {
  it("detects 'lägg till ett diagram' as dashboard-charts", () => {
    const result = detectFollowUpCapabilities("lägg till ett diagram över försäljningen");
    expect(result.capabilityIds).toContain("dashboard-charts");
  });

  it("detects an English chart ask ('add a line chart')", () => {
    const result = detectFollowUpCapabilities("add a line chart with monthly revenue");
    expect(result.capabilityIds).toContain("dashboard-charts");
  });

  it("detects a dashboard page ask ('lägg till en dashboard-sida med grafer')", () => {
    const result = detectFollowUpCapabilities("lägg till en dashboard-sida med grafer");
    expect(result.capabilityIds).toContain("dashboard-charts");
  });

  // Veto: analytics-provider hookups route to `analytics`, not a chart section.
  it("does NOT detect dashboard-charts for 'koppla på Google Analytics'", () => {
    const result = detectFollowUpCapabilities("koppla på Google Analytics");
    expect(result.capabilityIds).not.toContain("dashboard-charts");
  });

  // Veto: flow/org diagrams are structural drawings, not data charts.
  it("does NOT detect dashboard-charts for 'rita ett flödesschema'", () => {
    const result = detectFollowUpCapabilities("rita ett flödesschema för processen");
    expect(result.capabilityIds).not.toContain("dashboard-charts");
  });

  // Codex/VADE P2 PR #422: spaced English forms must also be vetoed — the bare
  // `chart` noun would otherwise match "flow chart" / "org chart".
  it("does NOT detect dashboard-charts for spaced 'flow chart' / 'org chart'", () => {
    expect(
      detectFollowUpCapabilities("add a flow chart for onboarding").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("add an org chart for the team").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("add an organizational chart").capabilityIds,
    ).not.toContain("dashboard-charts");
  });

  // Bugbot PR #422: a size tweak of an existing chart is a refine, not an add.
  it("does NOT detect dashboard-charts for 'gör diagrammet större'", () => {
    const result = detectFollowUpCapabilities("gör diagrammet större");
    expect(result.capabilityIds).not.toContain("dashboard-charts");
  });

  it("does NOT detect dashboard-charts for 'gör grafen bredare'", () => {
    const result = detectFollowUpCapabilities("gör grafen bredare");
    expect(result.capabilityIds).not.toContain("dashboard-charts");
  });

  // Bugbot PR #422: another named chart library must not pull in the Recharts dossier.
  it("does NOT detect dashboard-charts for a Chart.js integration ask", () => {
    const result = detectFollowUpCapabilities("integrera Chart.js på sidan");
    expect(result.capabilityIds).not.toContain("dashboard-charts");
  });

  // One chart stack (2026-12-03): the dossier is Recharts, so naming it selects it.
  it("detects dashboard-charts for 'använd recharts för graferna'", () => {
    const result = detectFollowUpCapabilities("använd recharts för graferna");
    expect(result.capabilityIds).toContain("dashboard-charts");
  });

  // Codex P2 round 2 (PR #422): an intensity adverb between the noun and the
  // size adjective must not defeat the refine-guard.
  it("does NOT detect dashboard-charts for adverbial size tweaks", () => {
    expect(
      detectFollowUpCapabilities("gör diagrammet mycket större").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("gör grafen lite bredare").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("make the chart way bigger").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("make the chart a bit smaller").capabilityIds,
    ).not.toContain("dashboard-charts");
  });

  // Codex P2 round 2 (PR #422): spaced/hyphenated Chart.js spellings are still
  // an explicit library choice — must not inject VisActor.
  it("does NOT detect dashboard-charts for spaced 'chart js' spellings", () => {
    expect(
      detectFollowUpCapabilities("lägg till chart js på sidan").capabilityIds,
    ).not.toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("add chart-js to the page").capabilityIds,
    ).not.toContain("dashboard-charts");
  });

  // Guard sanity: the widened lookaheads must not eat real adds that happen to
  // contain an adverb or "js" further on in the sentence.
  it("still detects real chart adds despite the widened guards", () => {
    expect(
      detectFollowUpCapabilities("lägg till ett diagram med mycket data").capabilityIds,
    ).toContain("dashboard-charts");
    expect(
      detectFollowUpCapabilities("add a chart showing js framework popularity").capabilityIds,
    ).toContain("dashboard-charts");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Parked capabilities (2026-08-06): `realtime` (ably-realtime) and
// `image-generation` (fal-image-generation) left the vocabulary with their
// parked sole-provider dossiers — a capability without a backing dossier
// selects nothing, so detecting it only muted a freehand-able surface.
// The positive guarantee is that such asks are NOT nominated, and that the
// neighbouring capabilities they used to be vetoed against still route right.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — parked capabilities stay undetected", () => {
  it("does NOT nominate `realtime` for realtime-infrastructure asks", () => {
    for (const prompt of [
      "lägg till en realtidschat mellan besökarna",
      "koppla på ably för live-notiser",
      "add real-time notifications for new orders",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("realtime");
    }
  });

  it("does NOT nominate `image-generation` for text-to-image asks", () => {
    for (const prompt of [
      "lägg till en AI-bildgenerator på sidan",
      "add a text-to-image tool",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain(
        "image-generation",
      );
    }
  });

  it("still routes gallery asks to gallery-lightbox (not the parked generator)", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett bildgalleri där man kan förstora bilder",
    );
    expect(result.capabilityIds).not.toContain("image-generation");
    expect(result.capabilityIds).toContain("gallery-lightbox");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Capability `database` (etapp 3, 2026-08-06): postgres-drizzle is sole
// dossier. Mongo/Neon brand names still trigger THIS capability — detection
// only needs to say "the user wants a database"; implementation is ours.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — database", () => {
  it("detects a generic Swedish database ask ('spara ... i en databas')", () => {
    const result = detectFollowUpCapabilities(
      "lägg till så att bokningar sparas i en databas",
    );
    expect(result.capabilityIds).toContain("database");
  });

  it("detects an explicit MongoDB ask", () => {
    const result = detectFollowUpCapabilities("lägg till mongodb för produkterna");
    expect(result.capabilityIds).toContain("database");
  });

  it("detects an explicit Neon ask (DB-flavoured compound)", () => {
    const result = detectFollowUpCapabilities(
      "vi vill ha neon postgres som databas för medlemmarna",
    );
    expect(result.capabilityIds).toContain("database");
  });

  it("detects an English database ask ('store orders in a database')", () => {
    const result = detectFollowUpCapabilities(
      "add a feature to store orders in a database",
    );
    expect(result.capabilityIds).toContain("database");
  });

  // Veto: vector stores are not a database ask (phrases fold into ai-chat).
  it("does NOT detect database for a vector-store ask", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en vektor-databas för semantisk sökning",
    );
    expect(result.capabilityIds).not.toContain("database");
    expect(result.capabilityIds).toContain("ai-chat");
  });

  // Veto: visitor tracking is an analytics ask even when phrased with "databas".
  it("does NOT detect database for a tracking ask ('spåra besökare i en databas')", () => {
    const result = detectFollowUpCapabilities(
      "lägg till så att vi kan spåra besökare i en databas",
    );
    expect(result.capabilityIds).not.toContain("database");
    expect(result.capabilityIds).toContain("analytics");
  });

  // Veto: explicit competing ORM/BaaS choice must not inject our stack
  // (Chart.js precedent from dashboard-charts).
  it("does NOT detect database for an explicit Prisma choice", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en databas med prisma som orm",
    );
    expect(result.capabilityIds).not.toContain("database");
  });

  // Design word "neon" must not be read as the Neon database provider.
  it("does NOT detect database for neon styling asks", () => {
    const result = detectFollowUpCapabilities("gör hero-sektionen i neon-stil");
    expect(result.capabilityIds).not.toContain("database");
  });

  // Negation guard: "utan databas" suppresses the capability.
  it("does NOT detect database when the user explicitly forbids a backend", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en bokningssektion, utan databas eller backend",
    );
    expect(result.capabilityIds).not.toContain("database");
  });

  // Bugbot (wave 2 pre-PR pass): a negated PROVIDER must not suppress the
  // capability — "inte postgres" is a provider preference, and the explicit
  // MongoDB ask in the same prompt must still reach the dossier selector
  // (which resolves mongo via relevanceKeywords).
  it("still detects database when only a provider is negated ('mongodb, inte postgres')", () => {
    const result = detectFollowUpCapabilities(
      "lägg till mongodb för ordrarna, inte postgres",
    );
    expect(result.capabilityIds).toContain("database");
  });

  it("still detects database for 'använd mongodb utan drizzle'", () => {
    const result = detectFollowUpCapabilities(
      "vi vill ha mongodb utan drizzle för produktdatan",
    );
    expect(result.capabilityIds).toContain("database");
  });

  // Codex P2 ×2 på #445 (negations-paret) — veto-sidan: en NEGERAD
  // konkurrent får inte tysta capabilityn. "inte prisma" är ett bortval,
  // inte ett Prisma-val.
  it("detects database when the competing ORM is negated ('postgres, inte prisma')", () => {
    const result = detectFollowUpCapabilities(
      "lägg till postgres för bokningarna, inte prisma",
    );
    expect(result.capabilityIds).toContain("database");
  });

  it("detects database for 'add postgres not firebase'", () => {
    const result = detectFollowUpCapabilities(
      "add postgres not firebase for the orders",
    );
    expect(result.capabilityIds).toContain("database");
  });

  // Codex P2 ×2 på #445 — spegelfallet: en negerad DB-provider i en annars
  // orelaterad follow-up får inte emitta `database` (skulle annars kunna
  // injicera default-Postgres-dossiern trots explicit negativ).
  it("does NOT detect database when the only provider mention is negated ('no postgres')", () => {
    // (contact-form suppressas här också — av den ÄLDRE BACKEND_TERMS-negationen
    // "no postgres" = formulär utan backend; det är avsiktligt och testas i
    // negated-capabilities-blocket. Den här raden gäller database-emissionen.)
    const result = detectFollowUpCapabilities(
      "add a contact form, no postgres",
    );
    expect(result.capabilityIds).not.toContain("database");
  });

  it("does NOT detect database for 'lägg till ett bildgalleri, ingen postgres'", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett bildgalleri, ingen postgres",
    );
    expect(result.capabilityIds).not.toContain("database");
    expect(result.capabilityIds).toContain("gallery-lightbox");
  });

  it("does NOT detect database for 'lägg till auth utan postgres'", () => {
    const result = detectFollowUpCapabilities("lägg till auth utan postgres");
    expect(result.capabilityIds).not.toContain("database");
    expect(result.capabilityIds).toContain("auth");
  });
});

describe("detectFollowUpCapabilities — tool-calling folds into ai-chat (etapp 4)", () => {
  it("detects 'tool-calling' as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en ai-chat med tool-calling mot vårt api",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });

  it("detects an assistant that uses tools ('assistent som använder verktyg') as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "vi behöver en ai-assistent som använder verktyg för att slå upp ordersstatus",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });

  it("detects English 'function calling' chat as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "add a chatbot with function-calling so it can execute tools",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });

  it("still detects a plain chatbot ask as ai-chat", () => {
    const result = detectFollowUpCapabilities("lägg till en ai-chatt-widget");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });

  it("still detects an explicitly simple chatbot as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "vi vill ha en enkel chatbot som svarar på vanliga frågor",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Recurring/membership vocabulary (etapp 2, 2026-08-06): `subscriptions` /
// paddle-billing left the registry. Phrases must NOT route to one-off
// `payments` — that was the whole point of the #475 split. Until a
// subscriptions dossier exists again, a recurring ask is ordinary page content.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — recurring vocabulary is not a capability", () => {
  it.each([
    "lägg till prenumerationer med paddle på prissidan",
    "vi vill ha återkommande betalning för medlemmarna",
    "lägg till ett medlemskap med månadsavgift",
    "add recurring subscription billing for members",
    "we want a subscription plan with Paddle",
  ])("does NOT detect subscriptions or payments for: %s", (message) => {
    const result = detectFollowUpCapabilities(message);
    expect(result.capabilityIds).not.toContain("subscriptions");
    expect(result.capabilityIds).not.toContain("payments");
  });

  it("still detects a one-off Stripe checkout as payments", () => {
    const result = detectFollowUpCapabilities(
      "lägg till stripe-checkout för en engångsbetalning, inte prenumeration",
    );
    expect(result.capabilityIds).toContain("payments");
    expect(result.capabilityIds).not.toContain("subscriptions");
  });

  it("routes newsletter 'prenumerera' to newsletter-subscribe, not payments", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett nyhetsbrev där man kan prenumerera",
    );
    expect(result.capabilityIds).toContain("newsletter-subscribe");
    expect(result.capabilityIds).not.toContain("payments");
    expect(result.capabilityIds).not.toContain("subscriptions");
  });

  it("keeps a plain stripe-checkout ask on payments only", () => {
    const result = detectFollowUpCapabilities("lägg till stripe-checkout på prissidan");
    expect(result.capabilityIds).toContain("payments");
    expect(result.capabilityIds).not.toContain("subscriptions");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Parked capability (2026-09-02): `cms` left the vocabulary with the parked
// sanity-cms dossier (sole provider). A CMS ask is ordinary content guidance
// now and must not nominate a capability that no dossier backs.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — cms (parked 2026-09-02)", () => {
  it("does NOT nominate `cms` for headless-CMS / Sanity / editor asks", () => {
    for (const prompt of [
      "lägg till ett cms för blogginläggen",
      "koppla på sanity för innehållet",
      "vi behöver innehållshantering för nyhetssidan",
      "add a headless cms for the blog posts",
      "lägg till så att redaktörerna kan publicera nyheter själva",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("cms");
    }
  });

  it("still routes a database ask next to a CMS phrase to `database`", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en databas så att nyheterna sparas, inget cms",
    );
    expect(result.capabilityIds).toContain("database");
    expect(result.capabilityIds).not.toContain("cms");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Soft wave 1 (2026-09-02): `physics-2d` (matter-physics-2d) and
// `scroll-story` (scroll-story-orchestrator) are explicit-ask-only. Mood
// words, plain parallax, hover effects and 3D wording must not reach them.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — physics-2d", () => {
  it("detects an explicit Matter.js / 2D / DOM physics ask", () => {
    for (const prompt of [
      "lägg till produktbilder som faller ner och staplas med Matter.js",
      "skapa en hero med 2D-fysik där korten kan dras och kastas",
      "add physics-driven cards that fall and stack in the hero",
      "gör en sektion med fysikdrivna etiketter",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).toContain("physics-2d");
    }
  });

  it("does NOT route 3D physics, hover bounce, confetti or drag-to-sort to physics-2d", () => {
    for (const prompt of [
      "lägg till 3d-bollar som studsar med rapier",
      "lägg till en studsande bounce-effekt på knapparna vid hover",
      "lägg till konfetti när formuläret skickas",
      "lägg till drag och släpp för att sortera korten",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).not.toContain("physics-2d");
    }
  });

  it("a 3D-stack token vetoes physics-2d even next to Matter wording", () => {
    const result = detectFollowUpCapabilities("lägg till Matter.js-kort i en webgl-scen");
    expect(result.capabilityIds).not.toContain("physics-2d");
    expect(result.capabilityIds).toContain("visual-3d");
  });
});

describe("detectFollowUpCapabilities — spatial-canvas", () => {
  it("detects an explicit pannable/zoomable canvas or node-graph ask", () => {
    for (const prompt of [
      "lägg till en interaktiv tankekarta över våra tjänster med react flow",
      "skapa en oändlig arbetsyta där man kan panorera och zooma mellan korten",
      "add a whiteboard with drag, pan, zoom and a minimap",
      "bygg en workflow-editor med noder som kan kopplas ihop",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).toContain("spatial-canvas");
    }
  });

  it("does NOT route flowcharts, org charts, geographic maps, charts or 3D to spatial-canvas", () => {
    for (const prompt of [
      "lägg till ett flödesschema som visar hur en beställning går till",
      "lägg till ett organisationsschema över teamet",
      "lägg till en karta med kartnålar så man kan hitta hit",
      "lägg till ett stapeldiagram över försäljningen",
      "lägg till en 3d-scen med en snurrande logotyp",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).not.toContain("spatial-canvas");
    }
  });

  it("a bare 'interaktiv canvas' is neither 3D nor a spatial canvas", () => {
    const result = detectFollowUpCapabilities("lägg till en interaktiv canvas på startsidan");
    expect(result.capabilityIds).not.toContain("visual-3d");
    expect(result.capabilityIds).not.toContain("spatial-canvas");
  });

  it("a spatial-canvas prompt does not co-select visual-3d", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en zoombar canvas med noder och minimap för vårt produktuniversum",
    );
    expect(result.capabilityIds).toContain("spatial-canvas");
    expect(result.capabilityIds).not.toContain("visual-3d");
  });
});

describe("detectFollowUpCapabilities — scroll-story", () => {
  it("detects explicit scrollytelling asks", () => {
    for (const prompt of [
      "lägg till scrollytelling med tre fastnålade scener om renoveringen",
      "skapa en scrollberättelse där kapitlen byts när man scrollar",
      "add a scroll story with pinned scenes for the product launch",
      "bygg en Apple-liknande produktpresentation som scrollas igenom",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).toContain("scroll-story");
    }
  });

  it("does NOT treat parallax, scroll reveal, sticky header or mood words as scroll-story", () => {
    for (const prompt of [
      "lägg till parallax på hjältesektionen",
      "lägg till fade-in när sektionerna scrollas in",
      "gör headern sticky när man scrollar",
      "gör sajten mer cinematic och premium",
      "skapa en lång landningssida med många sektioner",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds, prompt).not.toContain("scroll-story");
    }
  });

  it("accepts a first-turn scrollytelling brief in init mode", () => {
    expect(
      detectFollowUpCapabilities("En sajt för en snickare med scrollytelling om ett köksbygge", {
        mode: "init",
      }).capabilityIds,
    ).toContain("scroll-story");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// `media-storage` (vercel-blob-media, 2026-09-02): the owner's OWN heavy
// media hosted in a Blob store. Embeds and visitor uploads must not route here.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — media-storage", () => {
  it("detects an own-media / upload ask", () => {
    for (const prompt of [
      "lägg till ett mediabibliotek där jag kan ladda upp egna filmer",
      "skapa en videosida med våra egna filmer",
      "add a section with our own mp4 videos from the workshop",
      "koppla på vercel blob för filmerna",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).toContain("media-storage");
    }
  });

  it("co-detects gallery-lightbox when the ask is an uploadable photo gallery", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett bildgalleri där vi kan ladda upp nya bilder själva",
    );
    expect(result.capabilityIds).toContain("media-storage");
    expect(result.capabilityIds).toContain("gallery-lightbox");
  });

  it("does NOT detect media-storage for an embedded third-party video", () => {
    for (const prompt of [
      "lägg till vår youtube-film i heron",
      "bädda in en vimeo-video på startsidan",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("media-storage");
    }
  });

  it("does NOT detect media-storage for visitor uploads (UGC is out of scope)", () => {
    for (const prompt of [
      "lägg till så att besökare kan ladda upp bilder",
      "add a form where users can upload photos",
    ]) {
      expect(detectFollowUpCapabilities(prompt).capabilityIds).not.toContain("media-storage");
    }
  });

  it("does NOT detect media-storage for an ordinary image tweak", () => {
    const result = detectFollowUpCapabilities("byt bilden i hero-sektionen till något ljusare");
    expect(result.capabilityIds).not.toContain("media-storage");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Auth after the 2026-07-22 merge: `supabase-auth` is no longer a separate
// capability — clerk-auth (default) and supabase-auth are provider SIBLINGS
// under one `auth` capability. Detection always emits `auth`; the provider
// choice ("logga in med supabase") is resolved later in select.ts via the
// supabase-auth manifest relevanceKeywords against the raw prompt. Exactly
// one auth dossier is ever selected, so no root-middleware collision.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — auth (merged capability)", () => {
  it("routes generic Swedish 'inloggning' to auth", () => {
    const result = detectFollowUpCapabilities("vi behöver inloggning med lösenord");
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("routes generic 'logga in' to auth", () => {
    const result = detectFollowUpCapabilities(
      "lägg till så att användare kan logga in och se sina sidor",
    );
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("routes generic English 'login/sign in' to auth", () => {
    const result = detectFollowUpCapabilities("add a login page with sign-in and sign-up");
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("detects a supabase login ask as auth (provider resolved later via keywords)", () => {
    const result = detectFollowUpCapabilities(
      "lägg till supabase login så att medlemmar kan logga in",
    );
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("detects 'supabase auth' as auth, never a separate supabase-auth capability", () => {
    const result = detectFollowUpCapabilities("add supabase auth with magic links");
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("detects Swedish 'supabase-inloggning' as auth", () => {
    const result = detectFollowUpCapabilities("vi vill ha supabase-inloggning för medlemmar");
    expect(result.capabilityIds).toContain("auth");
    expect(result.capabilityIds).not.toContain("supabase-auth");
  });

  it("detects '<auth cue> med/with supabase' phrasing as auth", () => {
    const swedish = detectFollowUpCapabilities("lägg till inloggning med supabase");
    expect(swedish.capabilityIds).toContain("auth");
    expect(swedish.capabilityIds).not.toContain("supabase-auth");

    const english = detectFollowUpCapabilities("add sign-in with supabase");
    expect(english.capabilityIds).toContain("auth");
    expect(english.capabilityIds).not.toContain("supabase-auth");
  });

  it("does NOT detect auth for a Supabase DATABASE ask (no auth cue)", () => {
    // "supabase" alone is a BaaS/database choice, not an auth ask — and the
    // database vocabulary vetoes competing BaaS providers, so nothing fires.
    const result = detectFollowUpCapabilities("spara bokningarna i supabase");
    expect(result.capabilityIds).not.toContain("supabase-auth");
    expect(result.capabilityIds).not.toContain("auth");
  });

  it("suppresses auth when the user explicitly negates it", () => {
    const result = detectFollowUpCapabilities(
      "bygg en landningssida, lägg inte till supabase-inloggning eller auth",
    );
    expect(result.capabilityIds).not.toContain("supabase-auth");
    expect(result.capabilityIds).not.toContain("auth");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// RAG / document-Q&A vocabulary folds into `ai-chat` (etapp 4, 2026-08-06).
// Phrases stay as positive locks — capability id is now always ai-chat.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — RAG folds into ai-chat (etapp 4)", () => {
  it("routes a bare 'chatbot' to ai-chat", () => {
    const result = detectFollowUpCapabilities("lägg till en chatbot");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("routes 'chatbot som svarar från våra dokument' to ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en chatbot som svarar från våra dokument",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("detects an explicit 'rag' ask as ai-chat", () => {
    const result = detectFollowUpCapabilities("lägg till rag-chat på sajten");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("detects 'kunskapsbas-chat' as ai-chat", () => {
    const result = detectFollowUpCapabilities("vi vill ha en kunskapsbas-chat");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("detects 'chatta med våra dokument' as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "lägg till att besökare kan chatta med våra dokument",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("detects 'dokument-Q&A' as ai-chat", () => {
    const result = detectFollowUpCapabilities("bygg en dokument-Q&A på hjälpsidan");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("detects English 'chatbot that answers from our documents' as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "add a chatbot that answers from our documents",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  // Vector-store asks: database veto stays; phrases fold into ai-chat.
  it("routes a vector-store ask to ai-chat, not database", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en vektor-databas för semantisk sökning",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("database");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("keeps a simple chatbot as ai-chat", () => {
    const result = detectFollowUpCapabilities(
      "vi vill ha en enkel chatbot som svarar på vanliga frågor",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("keeps an ai-chatt-widget ask as ai-chat", () => {
    const result = detectFollowUpCapabilities("lägg till en ai-chatt-widget");
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
  });

  it("routes a plain tool-calling ask to ai-chat (no separate rag/tool caps)", () => {
    const result = detectFollowUpCapabilities(
      "lägg till en ai-chat med tool-calling mot vårt api",
    );
    expect(result.capabilityIds).toContain("ai-chat");
    expect(result.capabilityIds).not.toContain("rag-chat");
    expect(result.capabilityIds).not.toContain("ai-tool-calling");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Detection-gate robustness (prod 2026-07-31, "springa"-sajten): en chatbot-
// follow-up med stavfel ("vil ah" för "vill ha") + V2-ordföljd ("ska jag
// kunna") + credential-omnämnande ("openai-api-key") passerade INTE gaten —
// openai-chat-dossiern injicerades aldrig, modellen frihandsgenererade en
// hårdkodad demo-chatbot utan /api/chat, och användarens riktiga nyckel +
// F3 + publicering kunde aldrig ge en fungerande chat.
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — gate robustness (typos / V2 / credential cue)", () => {
  it("detects ai-chat in the verbatim prod prompt despite typos hiding every add-verb", () => {
    const result = detectFollowUpCapabilities(
      'Jag vil ah en "sko" som är som en ikon för en chatbot. Denna ska jag ' +
        "klunna klicka på och ställa frågar till angående löpning. Jag har en " +
        "openai-api-key so mjag sean skulle vilja sätta in i produktion för " +
        "att få allt å riktigt",
    );
    expect(result.capabilityIds).toContain("ai-chat");
  });

  it("accepts V2 word order 'ska jag kunna' as an add-verb", () => {
    const result = detectFollowUpCapabilities(
      "En chatbot ska jag kunna klicka fram och ställa frågor till",
    );
    expect(result.capabilityIds).toContain("ai-chat");
  });

  it("accepts polite 'skulle vilja ha' as an add-verb", () => {
    const result = detectFollowUpCapabilities(
      "jag skulle vilja ha en chatbot på startsidan",
    );
    expect(result.capabilityIds).toContain("ai-chat");
  });

  it("opens the gate on an API-key mention (Swedish 'api-nyckel')", () => {
    const result = detectFollowUpCapabilities(
      "här är min api-nyckel från OpenAI, chatbot i produktion tack",
    );
    expect(result.capabilityIds).toContain("ai-chat");
  });

  // Gate-öppning är inte detektion: ett credential-omnämnande utan
  // capability-substantiv detekterar fortfarande ingenting.
  it("does NOT detect anything for a bare key rotation ask", () => {
    const result = detectFollowUpCapabilities("byt ut api-nyckeln mot en ny");
    expect(result.capabilityIds).toEqual([]);
  });

  // "skulle vilja ändra" är refine — det artiga önskeläget öppnar bara gaten
  // med ett efterföljande add-verb.
  it("does NOT let 'skulle vilja ändra' open the gate", () => {
    const result = detectFollowUpCapabilities(
      "jag skulle vilja ändra texten under kartan",
    );
    expect(result.capabilityIds).toEqual([]);
  });

  // Add-verb-vakten måste vinna när refine-verb (`flytta`) och ett nyare
  // add-mönster (`ska … jag … kunna`) samexisterar — annars klassas en
  // layout-flytt av befintligt kontaktformulär som capability-add och
  // dossier-skal återinjiceras.
  it("does NOT detect capability-add when flytta co-occurs with 'ska jag kunna'", () => {
    const result = detectFollowUpCapabilities(
      "Flytta kontaktformulär under footern — det ska jag kunna nå från mobilmenyn",
    );
    expect(result.capabilityIds).toEqual([]);
  });

  // Samma veto med ett annat svagt önskeverb, så fixen inte bara täcker
  // V2-formen ovan.
  it("does NOT detect capability-add when flytta co-occurs with 'behöver'", () => {
    const result = detectFollowUpCapabilities(
      "Flytta kontaktformuläret, vi behöver det högst upp på sidan",
    );
    expect(result.capabilityIds).toEqual([]);
  });

  // Motprov till de tre ovan. Ett refine-verb får INTE veta ett handlingsverb:
  // en add med en placeringsönskan är fortfarande en add, och en tyst
  // uteblivning är dyrare än ett onödigt dossier-skal.
  it("still detects capability-add when a strong add verb co-occurs with flytta", () => {
    const result = detectFollowUpCapabilities(
      "lägg till ett kontaktformulär och flytta det högst upp",
    );
    expect(result.capabilityIds).toContain("contact-form");
  });

  it("still detects capability-add when a strong add verb co-occurs with byt", () => {
    const result = detectFollowUpCapabilities(
      "lägg till kortbetalning och byt färg på knappen",
    );
    expect(result.capabilityIds).toContain("payments");
  });

  it("still detects capability-add for the English add + move combination", () => {
    const result = detectFollowUpCapabilities(
      "add a contact form and move the hero above it",
    );
    expect(result.capabilityIds).toContain("contact-form");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Partikelverb-luckan (prod 2026-08-08, flugfiske-sajten). "Lägg IN" bar
// samma avsikt som "lägg till" men saknades i STRONG_ADD_VERB_PATTERNS, så
// kart-önskemålet nådde aldrig `maplibre-map` — modellen frihandsade en
// <img> mot en nedlagd static-map-tjänst i stället. Prompten var 10 ord och
// föll därmed inte heller igenom kortprompt-undantaget (≤ 4 ord).
// ─────────────────────────────────────────────────────────────────────────
describe("detectFollowUpCapabilities — add-verb partikelvarianter", () => {
  it("detects map-display in the verbatim prod prompt 'Lägg in en karta …'", () => {
    const result = detectFollowUpCapabilities(
      "Lägg in en karta på vart detta är.. (i arvidsjaur)",
    );
    expect(result.capabilityIds).toContain("map-display");
  });

  it("accepts 'sätt in' — the imperative of the already-supported 'skulle vilja sätta in'", () => {
    const result = detectFollowUpCapabilities("Sätt in en karta över Arvidsjaur");
    expect(result.capabilityIds).toContain("map-display");
  });

  it("accepts 'stoppa in' and 'lägg dit'", () => {
    expect(
      detectFollowUpCapabilities("stoppa in ett kontaktformulär längst ner på sidan")
        .capabilityIds,
    ).toContain("contact-form");
    expect(
      detectFollowUpCapabilities("lägg dit en sökfunktion i headern uppe till höger")
        .capabilityIds,
    ).toContain("site-search");
  });

  it("accepts English 'insert'", () => {
    const result = detectFollowUpCapabilities("insert a map of our office on the contact page");
    expect(result.capabilityIds).toContain("map-display");
  });

  // Motprov: partikelverben får inte göra layout-edits till capability-add.
  // "in" som riktningsadverb utan add-verb ska fortfarande vara tyst.
  it("does NOT detect capability-add for a layout move that mentions a map", () => {
    const result = detectFollowUpCapabilities("Flytta kartan in i högerspalten");
    expect(result.capabilityIds).toEqual([]);
  });
});

describe("detectFollowUpCapabilities — customer phrasing without the block name", () => {
  it.each([
    ["Kan vi få en karta över var vi finns längst ner på kontaktsidan?", "map-display"],
    ["Besökarna borde kunna söka bland artiklarna på sajten", "site-search"],
    ["Vi vill ha en karusell med kundcase och byt samtidigt färg på knappen", "carousel"],
    ["Vi vill ha en sökfunktion och byt samtidigt färg på knappen", "site-search"],
    ["Kan vi få en karta och byt samtidigt typsnitt i rubriken?", "map-display"],
    ["Startsidan borde ha rullande bilder från våra projekt", "carousel"],
    ["Det vore fint om man kunde bläddra mellan bilderna på referenssidan, lägg in det", "carousel"],
  ])("detects %s", (message, id) => {
    expect(detectFollowUpCapabilities(message, { mode: "followUp" }).capabilityIds).toContain(id);
  });

  it.each([
    "Flytta kartan längre ner och byt färg på knappen",
    "Byt färg på sökfältet och flytta det till höger",
    "Kan vi få rubriken större och knapparna rundare?",
  ])("keeps the design edit %s free of capabilities", (message) => {
    expect(detectFollowUpCapabilities(message, { mode: "followUp" }).capabilityIds).toEqual([]);
  });
});
