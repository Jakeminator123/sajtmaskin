import { describe, expect, it } from "vitest";

import { detectCapabilityRemoval } from "./follow-up-capability-removal";

/**
 * BUGG B (follow-up removal finns inte) — reproduktion.
 *
 * Prod-fall (chat e298da50): "Ta bort Stripe-betalningsgrejjen" gav en ny
 * version med exakt samma filer — Stripe-filerna låg kvar.
 *
 * Rotorsak (verifierad i kod): `collectExplicitRouteRemovals` kräver
 * route-/sidkontext, så en integrations-borttagning utan sidnamn ger tom Set.
 * Det finns ingen capability-shrink — floret (`enforceFollowUpCapabilityFloor`)
 * är can-only-grow och åter-injicerar `payments`, varpå stripe-checkout väljs
 * igen och filerna bevaras.
 *
 * `detectCapabilityRemoval` är den nya signalen: den paras removal-verb med
 * integrationstermer och returnerar de capability-ids som ska shrinkas.
 */
describe("detectCapabilityRemoval — payments removal (prod repro)", () => {
  it("detects payments removal for the exact prod prompt", () => {
    const result = detectCapabilityRemoval("Ta bort Stripe-betalningsgrejjen");
    expect(result.removedCapabilities).toContain("payments");
  });

  it("detects payments removal for 'Ta bort betalningen'", () => {
    expect(detectCapabilityRemoval("Ta bort betalningen").removedCapabilities).toEqual([
      "payments",
    ]);
  });

  it.each(["Ta bort kassan", "ta bort kassorna", "Ta bort kassans steg"])(
    "detects payments removal for every form of kassa: %s",
    (message) => {
      // K2 (review of #2035): removal only shrinks, so it reads every form.
      expect(detectCapabilityRemoval(message).removedCapabilities).toEqual(["payments"]);
    },
  );

  it("detects payments removal for the English 'Remove the Stripe checkout'", () => {
    expect(
      detectCapabilityRemoval("Remove the Stripe checkout").removedCapabilities,
    ).toContain("payments");
  });

  it("detects payments removal for 'Radera Klarna-integrationen'", () => {
    expect(
      detectCapabilityRemoval("Radera Klarna-integrationen").removedCapabilities,
    ).toContain("payments");
  });
});

describe("detectCapabilityRemoval — recurring vocabulary is not a capability", () => {
  // Etapp 2 (2026-08-06): subscriptions/paddle-billing parked. Recurring
  // removal phrasing must NOT shrink one-off `payments` (#475 split preserved).
  it.each([
    "Ta bort prenumerationsbetalningen",
    "Ta bort prenumerationen",
    "Ta bort Paddle",
    "Remove the membership billing",
    "ta bort prenumerationsbetalning",
    "remove subscription billing",
    "remove memberships",
  ])("does NOT remove payments (or subscriptions) for: %s", (message) => {
    const removed = detectCapabilityRemoval(message).removedCapabilities;
    expect(removed).not.toContain("payments");
    expect(removed).not.toContain("subscriptions");
  });

  it("still detects payments for a one-off checkout removal", () => {
    const result = detectCapabilityRemoval("Ta bort Stripe-betalningen");
    expect(result.removedCapabilities).toContain("payments");
    expect(result.removedCapabilities).not.toContain("subscriptions");
  });

  it("keeps a plain 'Ta bort betalningen' as payments only", () => {
    expect(detectCapabilityRemoval("Ta bort betalningen").removedCapabilities).toEqual([
      "payments",
    ]);
  });
});

describe("detectCapabilityRemoval — other integration capabilities", () => {
  it("detects auth removal", () => {
    expect(detectCapabilityRemoval("Ta bort inloggningen").removedCapabilities).toContain(
      "auth",
    );
  });

  it("detects analytics removal", () => {
    expect(
      detectCapabilityRemoval("Plocka bort Google Analytics").removedCapabilities,
    ).toContain("analytics");
  });
});

describe("detectCapabilityRemoval — must NOT over-trigger", () => {
  it("returns nothing for an add prompt", () => {
    expect(detectCapabilityRemoval("Lägg till Stripe-betalning").removedCapabilities).toEqual(
      [],
    );
  });

  it("returns nothing for a pure visual edit", () => {
    expect(detectCapabilityRemoval("Ändra bakgrundsfärgen till blå").removedCapabilities).toEqual(
      [],
    );
  });

  it("does not treat a content-on-page removal as a capability removal", () => {
    // "Ta bort knappen på startsidan" removes an element, not the integration.
    expect(
      detectCapabilityRemoval("Ta bort knappen på startsidan").removedCapabilities,
    ).toEqual([]);
  });

  it("returns nothing for an empty prompt", () => {
    expect(detectCapabilityRemoval("").removedCapabilities).toEqual([]);
  });
});

describe("detectCapabilityRemoval — one-off payments + newsletter (post-subscriptions)", () => {
  it("keeps one-off Stripe payments removal on the payments capability", () => {
    expect(
      detectCapabilityRemoval("Ta bort Stripe-betalningsgrejjen").removedCapabilities,
    ).toEqual(["payments"]);
    expect(
      detectCapabilityRemoval("Remove the Stripe checkout").removedCapabilities,
    ).toEqual(["payments"]);
  });

  it("still removes the newsletter capability on an explicit newsletter removal", () => {
    expect(detectCapabilityRemoval("ta bort nyhetsbrevet").removedCapabilities).toEqual([
      "newsletter-subscribe",
    ]);
  });

  it("removes only payments when the prompt names Stripe AND a subscription phrase", () => {
    expect(
      detectCapabilityRemoval("ta bort Stripe och prenumerationen").removedCapabilities,
    ).toEqual(["payments"]);
  });

  it("does not fire any money-flow removal on an additive recurring prompt", () => {
    expect(
      detectCapabilityRemoval("Lägg till prenumerationer").removedCapabilities,
    ).toEqual([]);
  });
});

describe("detectCapabilityRemoval — clause scoping (Codex on #447)", () => {
  it("does not shrink a capability when an additive provider precedes a removed sibling", () => {
    expect(
      detectCapabilityRemoval("Lägg till Stripe och ta bort Klarna")
        .removedCapabilities,
    ).not.toContain("payments");
  });

  it("does not report an ADDED integration as removed in a compound add+remove prompt", () => {
    expect(
      detectCapabilityRemoval("Ta bort hero-sektionen och lägg till Stripe-betalning")
        .removedCapabilities,
    ).toEqual([]);
  });

  it("keeps payments on a provider swap ('Ta bort Stripe och använd Klarna i stället')", () => {
    expect(
      detectCapabilityRemoval("Ta bort Stripe och använd Klarna i stället")
        .removedCapabilities,
    ).toEqual([]);
  });

  it("does not treat a checkout BUTTON removal as a payments-capability removal", () => {
    expect(
      detectCapabilityRemoval("Ta bort checkout-knappen från pris-sektionen")
        .removedCapabilities,
    ).toEqual([]);
  });

  it("does not treat 'drop-down' as a removal verb", () => {
    expect(
      detectCapabilityRemoval("Add a drop-down checkout selector").removedCapabilities,
    ).toEqual([]);
  });

  it("still detects removal when the removal clause comes last", () => {
    expect(
      detectCapabilityRemoval("Gör hero-rubriken större och ta bort Stripe-betalningen")
        .removedCapabilities,
    ).toEqual(["payments"]);
  });
});

describe("detectCapabilityRemoval — game and video instructions", () => {
  it.each([
    ["Ta bort videon från startsidan.", "video-embed"],
    ["Remove the video from the page.", "video-embed"],
    ["Ta bort Pac-Man.", "interactive-game"],
    ["Ta bort Tetris från startsidan.", "interactive-game"],
  ])("removes the feature in %s", (message, capability) => {
    expect(detectCapabilityRemoval(message).removedCapabilities).toEqual([capability]);
  });

  it.each([
    "Ta bort videoknappen från startsidan.",
    "Ta bort video-knappen från startsidan.",
    "Ta bort knappen för videon från startsidan.",
    "Ta bort Pac-Man-knappen från spelsidan.",
    "Remove the Pac-Man button from the page.",
    "Ta bort betalningsknappen från startsidan.",
    "Ta bort texten \"before the game begins\" från rubriken.",
  ])("keeps the capability after a control or copy change in %s", (message) => {
    expect(detectCapabilityRemoval(message).removedCapabilities).toEqual([]);
  });

  it.each(["Restore the Stripe accent colors.", "Lägg tillbaka Pac-Man-knappen."])(
    "keeps the removal marker when restoring a visual detail in %s",
    (message) => {
      expect(detectCapabilityRemoval(message).readdedCapabilities).toEqual([]);
    },
  );
});

describe("detectCapabilityRemoval — readdedCapabilities (explicit re-activation)", () => {
  it("surfaces an explicit re-add with no removal verb", () => {
    const result = detectCapabilityRemoval("Lägg tillbaka Stripe-betalningen");
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual(["payments"]);
  });

  it("generic additive language is NEVER a re-add — with or without a repeat word", () => {
    // 2× Bugbot HIGH on #497: bare add verbs appear in branding/layout prompts
    // ("Add Stripe accent colors", "Lägg till checkout-sektionen"), and a
    // repeat word does not disambiguate ("Use Stripe for branding again").
    // Only unambiguous restore verbs may clear a durable removal tombstone.
    expect(
      detectCapabilityRemoval("Lägg till Stripe-betalning").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Add Stripe accent colors").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Lägg till checkout-sektionen").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Add Stripe accent colors again").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Use Stripe for branding again").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Lägg till Stripe-betalningen igen").readdedCapabilities,
    ).toEqual([]);
  });

  it("a pure removal yields no readd", () => {
    const result = detectCapabilityRemoval("Ta bort Stripe-betalningen");
    expect(result.removedCapabilities).toEqual(["payments"]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("a neutral edit yields neither removal nor readd", () => {
    const result = detectCapabilityRemoval("Gör rubriken större");
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("a provider swap vetoes removal but is NOT an explicit re-add", () => {
    // "använd Klarna i stället" is additive (vetoes the removal) — but `använd`
    // is a descriptive verb, not an intentional re-add, so no tombstone-clear.
    const result = detectCapabilityRemoval(
      "Ta bort Stripe och använd Klarna i stället",
    );
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("descriptive 'använd/use' never produces a readd (would resurrect)", () => {
    expect(
      detectCapabilityRemoval("Jag vill inte använda Stripe").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("We use Stripe for branding").readdedCapabilities,
    ).toEqual([]);
  });

  it("negated or 'without'-clauses never produce a readd", () => {
    expect(
      detectCapabilityRemoval("Skapa en sida utan betalning").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Don't add Stripe to the site").readdedCapabilities,
    ).toEqual([]);
  });

  it("a UI-control compound is neither removal nor readd", () => {
    const result = detectCapabilityRemoval("Lägg till checkout-knappen i menyn");
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("a UI selector mention is layout work, not a payments re-add", () => {
    const result = detectCapabilityRemoval("Add a drop-down checkout selector");
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("restoring a checkout SECTION/PAGE is layout work, not an integration re-add", () => {
    // Bugbot HIGH #3 on #497: a restore verb + section noun is a layout
    // restore; it must not clear the payments tombstone.
    expect(
      detectCapabilityRemoval("Lägg tillbaka checkout-sektionen").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Restore the checkout section").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Lägg tillbaka checkout-sidan").readdedCapabilities,
    ).toEqual([]);
  });

  it("restoring a provider LOGO is branding work, not an integration re-add", () => {
    // Codex P1 + VADE on #497: "Stripe" is descriptive in a logo/branding edit.
    expect(
      detectCapabilityRemoval("Lägg tillbaka Stripe-logotypen").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Restore the Stripe logo for the footer").readdedCapabilities,
    ).toEqual([]);
    expect(
      detectCapabilityRemoval("Lägg tillbaka Stripe-loggan i sidfoten").readdedCapabilities,
    ).toEqual([]);
  });

  it.each([
    "Remove Stripe's old logo.",
    "Restore Stripe's old logo.",
    "Ta bort Stripe gröna loggan från foten.",
    "Lägg tillbaka Stripe gröna loggan i sidfoten.",
  ])("keeps the integration state unchanged for the branding edit %s", (message) => {
    const result = detectCapabilityRemoval(message);
    expect(result.removedCapabilities).toEqual([]);
    expect(result.readdedCapabilities).toEqual([]);
  });

  it("unambiguous restore phrasings count as re-adds", () => {
    expect(
      detectCapabilityRemoval("Återaktivera Stripe-betalningen").readdedCapabilities,
    ).toEqual(["payments"]);
    expect(
      detectCapabilityRemoval("Restore the Stripe checkout").readdedCapabilities,
    ).toEqual(["payments"]);
    expect(
      detectCapabilityRemoval("Bring back the Stripe payment flow").readdedCapabilities,
    ).toEqual(["payments"]);
  });

  it("handles a compound re-add + removal of different capabilities in one prompt", () => {
    const result = detectCapabilityRemoval(
      "Lägg tillbaka Stripe-betalningen och ta bort inloggningen",
    );
    expect(result.readdedCapabilities).toEqual(["payments"]);
    expect(result.removedCapabilities).toContain("auth");
  });
});
