import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./scaffold-search", () => ({
  searchScaffoldsWithDiagnostics: vi.fn(),
}));

import { searchScaffoldsWithDiagnostics } from "./scaffold-search";
import { getScaffoldById, getScaffoldIds } from "./registry";
import { inferCapabilities } from "../capability-inference";
import { inferDomain, permitsStorefrontGuidance } from "@/lib/builder/domain-inference";
import { matchScaffold, matchScaffoldAuto } from "./matcher";

const mockedSearchScaffoldsWithDiagnostics = vi.mocked(searchScaffoldsWithDiagnostics);

describe("matchScaffold", () => {
  it.each(["restaurant", "café", "salon", "dentist", "bakery"])("keeps a %s page subject in the domain veto across matching paths", async (domain) => {
    const prompt = `Build a website about a ${domain} with a product catalog`;
    expect(matchScaffold(prompt, "website")?.id).not.toBe("ecommerce");
    const keyword = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false, capabilities: inferCapabilities(prompt),
    });
    expect(keyword.scaffold?.id).not.toBe("ecommerce");
    vi.mocked(searchScaffoldsWithDiagnostics).mockResolvedValue({
      results: [{ scaffold: getScaffoldById("ecommerce")!, score: 0.9 }],
      diagnostics: { attempted: true, available: true, failed: false, unavailableReason: null, errorMessage: null, durationMs: 1 },
    });
    const semantic = await matchScaffoldAuto(prompt, "website");
    expect(semantic.scaffold?.id).not.toBe("ecommerce");
  });

  it("keeps explicit checkout features eligible beside a hospitality page subject", async () => {
    const prompt = "Build a website about a restaurant with a product catalog";
    expect(matchScaffold(`${prompt} and checkout`, "website")?.id).toBe("ecommerce");
    const result = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false,
      queryContext: { briefPages: [{ name: "Checkout", path: "/checkout", purpose: "Checkout with cart" }] },
    });
    expect(result.scaffold?.id).toBe("ecommerce");
  });

  beforeEach(() => {
    mockedSearchScaffoldsWithDiagnostics.mockReset();
  });

  it.each([
    ["Create a visual storefront for handmade ceramics.", "ecommerce"],
    ["Skapa en visuell nätbutik för handblåst glas.", "ecommerce"],
    ["Build a webshop for spare bicycle parts.", "ecommerce"],
    ["Create an editorial gallery of concert photos.", "portfolio"],
    ["Bygg en kurerad utställning med foton från fjällen.", "portfolio"],
    ["Create a portfolio for a photographer with photos of a storefront.", "portfolio"],
    ["Show some photos, without a curated gallery.", "landing-page"],
    ["Create a visual page with images for a news story.", "landing-page"],
  ])("selects the requested site for %s", async (prompt, expected) => {
    expect(matchScaffold(prompt, "website")?.id).toBe(expected);
    const selection = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false, capabilities: inferCapabilities(prompt),
    });
    expect(selection.scaffold?.id).toBe(expected);
  });

  it.each([
    "Build a website about an online store.",
    "Create a simple site without an online store.",
    "Do not create a visual storefront for ceramics.",
  ])("keeps a subject or an excluded store out of the ecommerce scaffold for %s", async (prompt) => {
    expect(matchScaffold(prompt, "website")?.id).not.toBe("ecommerce");
    const selection = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false, capabilities: inferCapabilities(prompt),
    });
    expect(selection.scaffold?.id).not.toBe("ecommerce");
  });

  it.each([
    "Create a landing page for our bakery. Show a storefront photo in the hero.",
    "Create a photo gallery. Show a visual storefront in the hero image.",
    "Skapa en hemsida för vårt bageri. Visa en storefront-bild på startsidan.",
    "Create an editorial gallery of photos of our online store.",
    "Create an editorial gallery with photos of our online store. No webshop or checkout.",
    "Skapa en bild av vår nätbutik, utan varukorg.",
  ])("keeps a depicted storefront out of the store flow for %s", async (prompt) => {
    const capabilities = inferCapabilities(prompt);
    expect(inferDomain(prompt)).not.toBe("ecommerce");
    expect(permitsStorefrontGuidance(prompt, false, undefined)).toBe(false);
    expect(capabilities.needsEcommerce).toBe(false);
    expect(matchScaffold(prompt, "website")?.id).not.toBe("ecommerce");
    const keyword = await matchScaffoldAuto(prompt, "website", { capabilities, useEmbeddings: false });
    expect(keyword.scaffold?.id).not.toBe("ecommerce");
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: getScaffoldById("ecommerce")!, score: 0.9 }],
      diagnostics: { attempted: true, available: true, failed: false, unavailableReason: null, errorMessage: null, durationMs: 1 },
    });
    const semantic = await matchScaffoldAuto(prompt, "website", { capabilities });
    expect(semantic.scaffold?.id).not.toBe("ecommerce");
  });

  it.each([
    "Create a storefront for photo prints. Show a storefront photo on the contact page.",
    "Skapa en nätbutik för foton. Visa en bild av vår nätbutik.",
  ])("keeps separately requested sales alongside a storefront photo for %s", (prompt) => {
    expect(permitsStorefrontGuidance(prompt, false, undefined)).toBe(true);
    expect(inferCapabilities(prompt).needsEcommerce).toBe(true);
    expect(matchScaffold(prompt, "website")?.id).toBe("ecommerce");
  });

  it("prefers portfolio for photography gallery prompts with strong visual direction", () => {
    const prompt =
      "Skapa en vacker och harmonisk hemsida för en fotostudio med sex fotografier från Palma och en separat Gallery-sida.";

    expect(matchScaffold(prompt, "website")?.id).toBe("portfolio");
  });

  it("routes a Swedish news magazine to the blog scaffold despite compounds and plurals", () => {
    expect(
      matchScaffold("Nyhetsmagasin om teknik med artiklar och kategorier", "website")?.id,
    ).toBe("blog");
    expect(matchScaffold("Bygg en nättidning för Vaxholm med artiklar", "website")?.id).toBe("blog");
  });

  it("keeps a company site with a news section and a trade business on the landing scaffold", () => {
    expect(
      matchScaffold("Hemsida för vårt företag med tjänster, nyheter och artiklar", "website")?.id,
    ).toBe("landing-page");
    expect(
      matchScaffold("Hemsida för en rörmokare i Göteborg med jour dygnet runt", "website")?.id,
    ).toBe("landing-page");
  });

  it("does not route named restaurant prompts to an ecommerce-like scaffold", () => {
    const prompt =
      "Jag vill ha en hemsida för restaurangen Marias matrestaurang med meny, om oss, bokning och kontakt.";

    expect(matchScaffold(prompt, "website")?.id).toBe("landing-page");
  });

  it("does not route restaurant prompts with product-like words to ecommerce", () => {
    const prompt =
      "Bygg en varm hemsida för en restaurang med meny, produkter som rätter och boka bord. Gult och rött tema.";

    const result = matchScaffold(prompt, "website");
    expect(result?.id).not.toBe("ecommerce");
  });

  it("does not route hotel or spa prompts to ecommerce", () => {
    const prompt =
      "Skapa en sajt för ett boutiquehotell med rum, spa, restaurang och bokning.";

    expect(matchScaffold(prompt, "website")?.id).not.toBe("ecommerce");
  });

  it("does not route café prompts to ecommerce", () => {
    const prompt =
      "Jag vill ha en hemsida för mitt café med meny, öppettider och om oss.";

    expect(matchScaffold(prompt, "website")?.id).not.toBe("ecommerce");
  });

  it("still selects ecommerce when strong ecommerce intent is present alongside hospitality", () => {
    const prompt =
      "Bygg en webshop för en restaurang som säljer produkter online med varukorg och checkout.";

    expect(matchScaffold(prompt, "website")?.id).toBe("ecommerce");
  });

  it("does not select a website-only ecommerce scaffold for app intent", () => {
    const result = matchScaffold(
      "Bygg en webshop med produkter, varukorg, checkout och orderhantering.",
      "app",
    );

    expect(result?.allowedBuildIntents).toContain("app");
    expect(result?.id).toBe("app-shell");
  });

  it("does not over-promote generic company gallery sites to portfolio", () => {
    const prompt =
      "Bygg en företagshemsida för ett konsultbolag med galleri, tjänster, testimonials och kontakt.";

    expect(matchScaffold(prompt, "website")?.id).toBe("landing-page");
  });

  it("keeps website intent on content scaffolds for app-like cinematic marketing prompts", () => {
    const prompt =
      'Jag vill ha en hemsida som är mycket app-lik med en massa coola 3dsaker och filmisk neon-känsla för en UFO-komedi.';

    const result = matchScaffold(prompt, "website");
    expect(result?.id).not.toBe("app-shell");
    expect(result?.id).not.toBe("dashboard");
  });

  // Game-intent gate: interactive-game prompts belong on base-nextjs
  // (website intent) or app-shell (app intent), not landing-page /
  // portfolio / saas-landing. The marketing-scaffold chrome (hero,
  // features, pricing, testimonials) directly competes with the
  // playable area and confuses the codegen LLM.
  it("routes a Pac-Man prompt to base-nextjs, not landing-page", () => {
    expect(matchScaffold("Bygg Pac-Man med delfiner", "website")?.id).toBe(
      "base-nextjs",
    );
  });

  it("routes a Snake-game prompt to base-nextjs for website intent", () => {
    expect(matchScaffold("Bygg ett snake-game på startsidan", "website")?.id).toBe(
      "base-nextjs",
    );
  });

  it("routes a platformer prompt to base-nextjs", () => {
    expect(matchScaffold("Bygg en platformer med pixelgrafik", "website")?.id).toBe(
      "base-nextjs",
    );
  });

  it("routes a tv-spel prompt to base-nextjs", () => {
    expect(matchScaffold("Bygg ett tv-spel för barnen", "website")?.id).toBe(
      "base-nextjs",
    );
  });

  it("routes a mini-game prompt to app-shell when intent is app", () => {
    expect(matchScaffold("Bygg ett mini-game", "app")?.id).toBe("app-shell");
  });

  it("does NOT reroute a gaming-news blog prompt to base-nextjs", () => {
    const result = matchScaffold(
      "Bygg en gaming-news blog med senaste spel-nyheterna",
      "website",
    );
    expect(result?.id).not.toBe("base-nextjs");
  });

  it.each([
    "Bygg ett Tetris-inspirerat bildgalleri.",
    "Build a Pong tournament landing page.",
  ])("does not give a gameplay scaffold preference to %s", async (prompt) => {
    expect(matchScaffold(prompt, "website")?.id).not.toBe("base-nextjs");
    const result = await matchScaffoldAuto(prompt, "website", { useEmbeddings: false, capabilities: inferCapabilities(prompt) });
    expect(result.scaffold?.id).not.toBe("base-nextjs");
  });

  it("does NOT reroute a 'gaming news' (space-separated) blog to base-nextjs", () => {
    // Post-review regression guard: the veto used to require a hyphen
    // between "gaming" and "news"/"blog". Space-separated phrases now
    // match too.
    const result = matchScaffold(
      "Bygg en gaming news portal med recensioner",
      "website",
    );
    expect(result?.id).not.toBe("base-nextjs");
  });

  it("does not let a capability boost promote a gaming-news portal to app", async () => {
    const prompt = "Bygg en gaming news portal med recensioner";
    const result = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false,
      capabilities: inferCapabilities(prompt),
    });

    // Single raw APP_KEYWORD ("portal") stays sub-threshold; needsAppShell
    // must not inflate it across MIN_SCORE.
    expect(result.meta.keywordScores["app-shell"]).toBeLessThan(2);
    expect(result.scaffold?.allowedBuildIntents).toContain("website");
    expect(result.scaffold?.id).not.toBe("app-shell");
    expect(result.meta.selectedScaffold).toBe(result.scaffold?.id);
    expect(result.meta.topCandidates.some((candidate) => candidate.id === "app-shell")).toBe(false);
  });

  it("does not let capability/brief boosts promote app-shell from a portal+dashboard website prompt", async () => {
    // Raw app+dashboard evidence is 1+1 (enough for canRankForBuildIntent),
    // but unboosted app-shell/dashboard scores stay at 1. Capability boosts
    // and brief restatements must not push either over MIN_SCORE.
    const prompt = "hemsida med portal och dashboard";
    const capabilities = {
      ...inferCapabilities(prompt),
      needsAppShell: true,
      needsDataUI: true,
    };

    const result = await matchScaffoldAuto(prompt, "website", {
      useEmbeddings: false,
      capabilities,
      queryContext: {
        // Restates the same single app/dashboard tokens — must not act like
        // the old flat +2 brief boost that promoted sub-threshold scores.
        domainHints: ["portal", "dashboard"],
        briefPages: [{ name: "Portal", purpose: "Dashboard home" }],
      },
    });

    expect(result.meta.keywordScores["app-shell"]).toBeLessThan(2);
    expect(result.meta.keywordScores.dashboard).toBeLessThan(2);
    expect(result.scaffold?.id).not.toBe("app-shell");
    expect(result.scaffold?.id).not.toBe("dashboard");
    expect(result.scaffold?.allowedBuildIntents).toContain("website");
    expect(result.meta.selectedScaffold).toBe(result.scaffold?.id);
  });

  it("does NOT reroute a 'tv-spel butik' retail prompt to base-nextjs", () => {
    const result = matchScaffold(
      "Bygg en hemsida för en tv-spel butik med öppettider och lagerstatus",
      "website",
    );
    expect(result?.id).not.toBe("base-nextjs");
    expect(result?.id).not.toBe("app-shell");
  });

  it("does NOT reroute 'rollspel' team-building prompts to base-nextjs", () => {
    const result = matchScaffold(
      "Beskrivning av ett rollspel för teambuilding",
      "website",
    );
    expect(result?.id).not.toBe("base-nextjs");
    expect(result?.id).not.toBe("app-shell");
  });

  it("lowers confidence when semantic fallback is unavailable for a generic default", async () => {
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [],
      diagnostics: {
        attempted: false,
        available: false,
        failed: false,
        unavailableReason: "missing_api_key",
        errorMessage: null,
        durationMs: null,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en företagshemsida för ett konsultbolag med tjänster, kontakt och om oss.",
      "website",
    );

    expect(result.scaffold?.id).toBe("landing-page");
    expect(result.meta.selectionConfidence).toBe("low");
    expect(result.meta.semanticUnavailableReason).toBe("missing_api_key");
  });

  it("prefers embedding over a generic keyword landing pick when similarity clears the floor", async () => {
    const portfolio = getScaffoldById("portfolio");
    expect(portfolio).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: portfolio!, score: 0.52 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 12,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en enkel företagshemsida med tjänster, om oss och kontakt.",
      "website",
    );

    expect(result.scaffold?.id).toBe("portfolio");
    expect(result.meta.selectionMethod).toBe("embedding");
    expect(result.meta.embeddingOverrideReason).toBe("generic_keyword_override");
  });

  it("does not override a generic keyword pick when embedding score is below generic threshold", async () => {
    const portfolio = getScaffoldById("portfolio");
    expect(portfolio).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: portfolio!, score: 0.4 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 11,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en enkel företagshemsida med tjänster, om oss och kontakt.",
      "website",
    );

    expect(result.scaffold?.id).toBe("landing-page");
    expect(result.meta.selectionMethod).toBe("default");
  });

  it("uses brief query context to boost scaffold keyword matching", async () => {
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 7,
      },
    });

    const result = await matchScaffoldAuto("Bygg en hemsida", "website", {
      queryContext: {
        briefPages: [
          { name: "Login", purpose: "User authentication and sign in" },
          { name: "Signup", purpose: "Create account" },
        ],
      },
    });

    expect(result.scaffold?.id).toBe("auth-pages");
    expect(result.meta.keywordScores["auth-pages"]).toBeGreaterThanOrEqual(2);
  });

  it("uses the capability-boosted ranking for both selection and diagnostics", async () => {
    const capabilities = {
      ...inferCapabilities(""),
      needsEcommerce: true,
    };

    // Ecommerce must already clear MIN_SCORE on unboosted keywords; the
    // capability boost may then reorder it above auth-pages.
    const result = await matchScaffoldAuto(
      "Skapa login och signup för en webshop med varukorg.",
      "website",
      { useEmbeddings: false, capabilities },
    );

    expect(result.meta.keywordScores.ecommerce).toBeGreaterThan(
      result.meta.keywordScores["auth-pages"],
    );
    expect(result.scaffold?.id).toBe("ecommerce");
    expect(result.meta.selectedScaffold).toBe(result.scaffold?.id);
    expect(result.meta.topCandidates[0]?.id).toBe(result.scaffold?.id);
  });

  it("does not let embedding pick portfolio when buildIntent is app", async () => {
    const portfolio = getScaffoldById("portfolio");
    expect(portfolio).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: portfolio!, score: 0.72 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 10,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en app med ett galleri för mina projekt och bilder.",
      "app",
    );

    expect(result.scaffold?.id).not.toBe("portfolio");
  });

  it("does not let one raw dashboard signal promote implicit website intent", async () => {
    const dashboard = getScaffoldById("dashboard");
    expect(dashboard).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: dashboard!, score: 0.92 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 8,
      },
    });

    const result = await matchScaffoldAuto("Bygg en hemsida med dashboard.", "website");

    expect(result.scaffold?.id).toBe("landing-page");
    expect(result.meta.selectionMethod).toBe("default");
    expect(result.meta.embeddingTopResult).toBeNull();
    expect(result.meta.topCandidates.some((candidate) => candidate.id === "dashboard")).toBe(false);
  });

  it("allows a strong embedding to promote website after two raw app signals", async () => {
    const dashboard = getScaffoldById("dashboard");
    expect(dashboard).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: dashboard!, score: 0.92 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 8,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en hemsida med dashboard och workspace.",
      "website",
    );

    expect(result.scaffold?.id).toBe("dashboard");
    expect(result.meta.selectionMethod).toBe("embedding");
    expect(result.meta.embeddingTopResult).toEqual({ id: "dashboard", score: 0.92 });
  });

  it("skips an ineligible embedding result and evaluates the next eligible candidate", async () => {
    const ecommerce = getScaffoldById("ecommerce");
    const appShell = getScaffoldById("app-shell");
    expect(ecommerce).toBeTruthy();
    expect(appShell).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [
        { scaffold: ecommerce!, score: 0.91 },
        { scaffold: appShell!, score: 0.72 },
      ],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 10,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en app med workspace, portal och inställningar.",
      "app",
    );

    expect(result.scaffold?.id).toBe("app-shell");
    expect(result.meta.selectedScaffold).toBe(result.scaffold?.id);
    expect(result.meta.embeddingTopResult?.id).toBe("app-shell");
    expect(result.meta.topCandidates.some((candidate) => candidate.id === "ecommerce")).toBe(false);
  });

  it("searches past three ineligible embeddings for the first intent-safe candidate", async () => {
    const ecommerce = getScaffoldById("ecommerce");
    const landingPage = getScaffoldById("landing-page");
    const portfolio = getScaffoldById("portfolio");
    const appShell = getScaffoldById("app-shell");
    expect(ecommerce).toBeTruthy();
    expect(landingPage).toBeTruthy();
    expect(portfolio).toBeTruthy();
    expect(appShell).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [
        { scaffold: ecommerce!, score: 0.94 },
        { scaffold: landingPage!, score: 0.9 },
        { scaffold: portfolio!, score: 0.86 },
        { scaffold: appShell!, score: 0.72 },
      ],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 10,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en app med workspace, portal och inställningar.",
      "app",
    );

    expect(mockedSearchScaffoldsWithDiagnostics).toHaveBeenCalledWith(
      expect.any(String),
      getScaffoldIds().length,
    );
    expect(result.scaffold?.id).toBe("app-shell");
    expect(result.meta.selectedScaffold).toBe(result.scaffold?.id);
    expect(result.meta.embeddingTopResult).toEqual({ id: "app-shell", score: 0.72 });
  });

  it("reports selectionMethod=agreement when keyword and embedding converge on the same scaffold", async () => {
    const saas = getScaffoldById("saas-landing");
    expect(saas).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: saas!, score: 0.62 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 9,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en SaaS-landningssida med pricing-tiers och kundportal-CTA.",
      "website",
    );

    expect(result.scaffold?.id).toBe("saas-landing");
    expect(result.meta.selectionMethod).toBe("agreement");
    expect(result.meta.selectionConfidence).toBe("high");
    expect(result.meta.embeddingOverrideReason).toBeNull();
    expect(result.meta.embeddingTopResult?.id).toBe("saas-landing");
  });

  it("agreement uses medium confidence when embedding score is between min and 0.55", async () => {
    const saas = getScaffoldById("saas-landing");
    expect(saas).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: saas!, score: 0.42 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 9,
      },
    });

    const result = await matchScaffoldAuto(
      "Bygg en SaaS-landningssida med pricing-tiers och kundportal-CTA.",
      "website",
    );

    expect(result.scaffold?.id).toBe("saas-landing");
    expect(result.meta.selectionMethod).toBe("agreement");
    expect(result.meta.selectionConfidence).toBe("medium");
  });

  it("does not let embedding pick auth-pages without auth keywords", async () => {
    const auth = getScaffoldById("auth-pages");
    expect(auth).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: auth!, score: 0.92 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 8,
      },
    });

    const result = await matchScaffoldAuto(
      "Skapa en landningssida för vårt bageri med meny och öppettider.",
      "website",
    );

    expect(result.scaffold?.id).not.toBe("auth-pages");
  });
});

describe("matchScaffold with SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH=off", () => {
  beforeEach(() => {
    mockedSearchScaffoldsWithDiagnostics.mockReset();
  });

  afterEach(() => {
    delete process.env.SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH;
  });

  it("defaults to intent baseline and lets embeddings steer selection", async () => {
    process.env.SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH = "off";
    const blog = getScaffoldById("blog");
    expect(blog).toBeTruthy();
    mockedSearchScaffoldsWithDiagnostics.mockResolvedValue({
      results: [{ scaffold: blog!, score: 0.6 }],
      diagnostics: {
        attempted: true,
        available: true,
        failed: false,
        unavailableReason: null,
        errorMessage: null,
        durationMs: 10,
      },
    });

    const result = await matchScaffoldAuto(
      "Det här är en webbplats med artiklar, nyhetsbrev och redaktionellt innehåll.",
      "website",
    );

    expect(result.scaffold?.id).toBe("blog");
    expect(result.meta.selectionMethod).toBe("embedding");
    expect(result.meta.keywordScores["ecommerce"]).toBe(0);
  });
});
