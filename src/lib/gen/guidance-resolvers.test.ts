import { describe, expect, it, vi } from "vitest";

import { DOMAIN_PROFILES } from "@/lib/builder/domain-inference";
import {
  buildDomainContractHints,
  buildDomainStructureHints,
  resolveGuidanceBlocks,
} from "./guidance-resolvers";

const baseInput = {
  buildIntent: "website" as const,
  tone: [],
  styleKeywords: [],
};

describe("domain guidance for everyday industries", () => {
  it("gives every non-general profile structure hints", () => {
    for (const profile of DOMAIN_PROFILES) {
      const hints = buildDomainStructureHints(profile);
      if (profile === "general") expect(hints).toEqual([]);
      else expect(hints.length, profile).toBeGreaterThan(0);
    }
  });

  it("resolves a plumber prompt to phone-first trade guidance", () => {
    const blocks = resolveGuidanceBlocks({
      ...baseInput,
      userPrompt: "Hemsida för en rörmokare i Göteborg med jour dygnet runt",
    });
    expect(blocks.domainProfile).toBe("trades");
    const text = blocks.domainStructureHints.join("\n");
    expect(text).toMatch(/tel:/);
    expect(text).toMatch(/service area/i);
    expect(text).toMatch(/quote/i);
    expect(text).toContain("Honor the brief's content limit");
    expect(text).toContain("only for a confirmed phone number");
    expect(text).toContain("Omit a link whose destination is missing");
    expect(blocks.domainContractHints.join("\n")).toContain("Leave missing destinations unlinked");
    expect(blocks.domainContractHints.join("\n")).toMatch(/does not imply Stripe/);
  });

  it("resolves a news magazine prompt to front-page and article guidance", () => {
    const blocks = resolveGuidanceBlocks({
      ...baseInput,
      userPrompt: "Nyhetsmagasin om teknik med artiklar och kategorier",
    });
    expect(blocks.domainProfile).toBe("publishing");
    const text = blocks.domainStructureHints.join("\n");
    expect(text).toMatch(/lead story/i);
    expect(text).toMatch(/byline/i);
    expect(text).toContain("adapt the layout to their number");
    expect(text).toContain("only when the customer requests examples or a demo");
    expect(text).toMatch(/category/i);
    expect(blocks.domainContractHints.join("\n")).toMatch(/does not imply a CMS/);
  });

  it("lets the brief choose the new profiles", () => {
    expect(
      resolveGuidanceBlocks({ ...baseInput, userPrompt: "Bygg en sida åt oss", briefDomainProfile: "trades" })
        .domainProfile,
    ).toBe("trades");
    expect(buildDomainContractHints("publishing").length).toBeGreaterThan(0);
  });

  it("takes motion and season from the brief under domainInference interpretation (PR-8)", () => {
    // "static site" is a strict static word; "juli" contains "jul".
    const order = { ...baseInput, userPrompt: "En static site för vår sommarfest i juli" };
    const today = resolveGuidanceBlocks({ ...order, briefMotionLevel: "lively", domainInference: "keyword" });
    expect(today.motionProfile).toBe("static");
    expect(today.seasonalPaletteGuidance.length).toBeGreaterThan(0);

    const interpreted = resolveGuidanceBlocks({ ...order, briefMotionLevel: "lively", domainInference: "interpretation" });
    expect(interpreted.motionProfile).toBe("lively");
    expect(interpreted.seasonalPaletteGuidance).toEqual([]);
    expect(resolveGuidanceBlocks({ ...order, domainInference: "interpretation" }).motionProfile).toBe("balanced");
    expect(resolveGuidanceBlocks({
      ...order, domainInference: "interpretation", briefSeasonalHints: ["midsommar"],
    }).seasonalPaletteGuidance.join(" ")).toContain("midsommar");
  });

  it("keeps motion and season on today's path for follow-ups, where the brief is reloaded", () => {
    const followUp = {
      ...baseInput,
      userPrompt: "Inga animationer, tack. Lägg till sommarfesten i juli.",
      briefMotionLevel: "lively" as const,
      firstBuild: false,
    };
    const today = resolveGuidanceBlocks({ ...followUp, domainInference: "keyword" });
    const interpreted = resolveGuidanceBlocks({ ...followUp, domainInference: "interpretation" });
    expect(interpreted.motionProfile).toBe(today.motionProfile);
    expect(interpreted.motionProfile).not.toBe("lively");
    expect(interpreted.seasonalPaletteGuidance).toEqual(today.seasonalPaletteGuidance);
    expect(resolveGuidanceBlocks({ ...followUp, firstBuild: true, domainInference: "interpretation" }).motionProfile)
      .toBe("lively");
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      resolveGuidanceBlocks({ ...followUp, domainInference: "shadow" });
      expect(log.mock.calls.filter(([message]) => message === "[interpretation] diff")).toHaveLength(0);
    } finally {
      log.mockRestore();
    }
  });

  it("logs motion and season ids in domainInference shadow and keeps today's guidance", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const order = { ...baseInput, userPrompt: "En static site för vår sommarfest i juli", briefMotionLevel: "lively" as const };
      const today = resolveGuidanceBlocks({ ...order, domainInference: "keyword" });
      info.mockClear();
      const shadow = resolveGuidanceBlocks({ ...order, domainInference: "shadow" });
      // Shadow delivers exactly the keyword guidance; only the log differs.
      expect(shadow).toEqual(today);
      expect(shadow.motionProfile).toBe("static");
      const diff = info.mock.calls.find(([message]) => message === "[interpretation] diff")?.[1];
      expect(diff).toMatchObject({
        point: "domainInference",
        source: "brief",
        keywordOnly: ["motion:static", "season:on"],
        interpretationOnly: ["motion:lively", "season:off"],
      });
      expect(JSON.stringify(diff)).not.toMatch(/sommarfest|juli/);
    } finally {
      info.mockRestore();
    }
  });

  it("reads no words for the industry under matching.domainInference interpretation (PR-7)", () => {
    const plumber = { ...baseInput, userPrompt: "Hemsida för en rörmokare i Göteborg med jour dygnet runt" };
    expect(resolveGuidanceBlocks({ ...plumber, domainInference: "keyword" }).domainProfile).toBe("trades");
    expect(resolveGuidanceBlocks({ ...plumber, domainInference: "shadow" }).domainProfile).toBe("trades");
    expect(resolveGuidanceBlocks({ ...plumber, domainInference: "interpretation" }).domainProfile).toBe("general");
    expect(resolveGuidanceBlocks({
      ...plumber, domainInference: "interpretation", briefDomainProfile: "publishing",
    }).domainProfile).toBe("publishing");
  });

  it("names every form as a contact form in a hint of its own, so the exclusion filter can drop exactly those", () => {
    // `renderGuidanceBlocks` drops hints matching this pattern when the
    // customer excluded a contact form. A hint that proposes a form in other
    // words would survive the exclusion.
    const contactForm = /\bcontact forms?\b/i;
    for (const hints of [buildDomainStructureHints("trades"), buildDomainContractHints("trades")]) {
      const withForm = hints.filter((hint) => contactForm.test(hint));
      expect(withForm).toHaveLength(1);
      expect(withForm[0]).not.toMatch(/tel:/);
      const kept = hints.filter((hint) => !contactForm.test(hint));
      expect(kept.join("\n")).not.toMatch(/\bforms?\b|formulär/i);
      expect(kept.join("\n")).toMatch(/tel:/);
    }
  });

  it.each(["restaurant", "hotel", "spa-salon", "clinic"] as const)(
    "H09: asks %s sites for contact facts and prices only when confirmed",
    (profile) => {
      const confirmed = buildDomainStructureHints(profile).filter((hint) => hint.endsWith("only when confirmed."));
      expect(confirmed).toHaveLength(1);
      expect(confirmed[0]).toMatch(/phone number/);
      // Never dropped by the booking or contact-form exclusion filters.
      expect(confirmed[0]).not.toMatch(/\b(?:book|booking|reserv\w*|contact forms?)\b/i);
    },
  );

  it("does not require an image in the publication front page", () => {
    expect(buildDomainStructureHints("publishing").join("\n")).toMatch(/when the order has images/);
  });

  it("proposes photos to a trade business only when the order has images", () => {
    // These hints reach the prompt of an order that says "inga bilder" too;
    // nothing in `renderGuidanceBlocks` filters on removed imagery.
    const aboutImages = buildDomainStructureHints("trades")
      .filter((hint) => /\b(?:photos?|photography|images?|imagery|pictures?)\b/i.test(hint));
    expect(aboutImages).toHaveLength(1);
    expect(aboutImages[0]).toMatch(/only when the order has images/);
  });
});
