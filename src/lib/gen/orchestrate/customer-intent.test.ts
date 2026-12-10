import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { readCustomerIntentForPrompt, type CustomerIntent } from "@/lib/builder/customer-intent";
import { buildPersistedOrchestrationSnapshot, buildFollowUpContract } from "../orchestration-snapshot";
import { resolveDossierCapabilitiesFromInferredCapabilities } from "../capability-dossier-bridge";
import { detectLiteralCustomerExclusions, filterRecipesForCustomerExclusions, plannerRequestsNewUi, resolveCustomerIntentSignals } from "./customer-intent";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const request = "En studio som gör ljud till film och spel. Fritt från påhittade omdömen, onlinebokning och e-handel. Skapa inget formulär.";
const noFeatureIntent: CustomerIntent = {
  subject: { description: "An audio production studio serving film and games", evidence: "studio som gör ljud till film och spel" },
  requested: [],
  excluded: [
    { capability: "fabricated-testimonials", description: "Never invent testimonials", evidence: "Fritt från påhittade omdömen" },
    { capability: "booking", description: "Leave out online booking", evidence: "Fritt från påhittade omdömen, onlinebokning och e-handel" },
    { capability: "ecommerce", description: "Leave out e-commerce", evidence: "Fritt från påhittade omdömen, onlinebokning och e-handel" },
    { capability: "contact-form", description: "Do not create a form", evidence: "Skapa inget formulär" },
  ],
  preserve: [],
  references: [],
};

const resolve = (input: Partial<Parameters<typeof resolveOrchestrationBase>[0]>) =>
  resolveOrchestrationBase({ prompt: request, buildIntent: "website", scaffoldMode: "off", ...input }, { includeRemoteUiRecipes: false });

describe("grounded customer intentions", () => {
  it.each([
    ["Rörmokare, inget offertformulär – bara telefon", true],
    ["Elfirma utan offertförfrågan på sajten", true],
    ["Rörmokare med ett offertformulär", false],
    ["Inget inloggningsformulär, men ett offertformulär", false],
  ] as const)("reads a literally excluded quote form as a contact-form exclusion in %s", (prompt, excluded) => {
    // The form inference knows these compounds, so the literal guard must too:
    // otherwise an excluded quote form selects the form dossier whenever the
    // intent model is unavailable.
    expect(detectLiteralCustomerExclusions(prompt).includes("contact-form")).toBe(excluded);
  });

  it("folds conflicting brief pages into the one-page order without dropping their sections", async () => {
    const introduction = "Create a one-page consultant website with hero, services, testimonials, pricing, FAQ, and contact form in Swedish";
    const result = await resolve({
      prompt: "Create separate pricing, support and contact pages",
      originalCustomerPrompt: introduction,
      generationMode: "init",
      pageCountHint: 3,
      brief: { pages: [
        { path: "/", name: "Start", sections: [{ type: "hero", heading: "Hero" }, { type: "services", heading: "Tjänster" }] },
        { path: "/pricing", name: "Priser", sections: [{ type: "pricing", heading: "Priser" }] },
        { path: "/support", name: "Support", sections: [{ type: "faq", heading: "Vanliga frågor" }] },
        { path: "/contact", name: "Kontakt", sections: [{ type: "contact", heading: "Kontakt" }] },
      ] },
    });
    expect(result.routePlan).toMatchObject({ explicitPageCount: 1, routes: [{ path: "/" }] });
    expect(result.buildSpec.designPlan?.routes).toEqual(["/"]);
    expect(result.effectiveBrief?.pages).toEqual([expect.objectContaining({
      path: "/", sections: expect.arrayContaining(["Hero", "Tjänster", "Priser", "Vanliga frågor", "Kontakt"]
        .map((heading) => expect.objectContaining({ heading }))),
    })]);
  });
  it("builds the real final prompt from confirmed game and storefront orders", () => {
    const videoVeto = "Hela webbplatsen ska vara utan videospelare.";
    const fabricatedVideoIntent = (evidence: string): CustomerIntent => ({ subject: null, excluded: [], preserve: [], references: [],
      requested: [{ capability: "video-embed", description: "Bädda in en video", evidence }] });
    const neutralOrder = "Ändra rubriken till Sortiment.";
    const inputs = [
      { prompt: request },
      { prompt: request, customerIntent: { ...noFeatureIntent, requested: [{
        capability: "interactive-game", description: "Build a playable game", evidence: "ljud till film och spel",
      }] }, brief: { domainProfile: "ecommerce" } },
      { prompt: "Bygg ett fungerande minispel där besökaren samlar poäng." },
      { prompt: "Build a playable browser game where visitors guide a fish through gates." },
      { prompt: "Build an online store with product pages, cart and checkout." },
      { key: "catalog", prompt: "Bygg en webbshop med en varukorg, utan checkout och kontaktformulär." },
      { prompt: "Visa vårt sortiment.", scaffoldMode: "manual", scaffoldId: "ecommerce" },
      { prompt: "Bygg ett Tetris-inspirerat bildgalleri." },
      { prompt: "Build a Pong tournament landing page." },
      { key: "video-veto", prompt: videoVeto, requestedDossierCapabilities: ["video-embed"] },
      { prompt: videoVeto, requestedDossierCapabilities: ["video-embed"], customerIntent: fabricatedVideoIntent(videoVeto) },
      { prompt: "Lämna startsidan utan videospelare i heron. Bädda in en video på /projekt." },
      { after: "video-veto", prompt: neutralOrder, requestedDossierCapabilities: ["video-embed"],
        customerIntent: fabricatedVideoIntent(neutralOrder) },
      { after: "catalog", prompt: neutralOrder, requestedDossierCapabilities: ["payments"], brief: {
        requestedCapabilities: ["payments"], pages: [{ path: "/checkout", name: "Checkout" }, { path: "/cart", name: "Cart" }],
      } },
    ];
    // Use the real CJS static core loader, as the normal codegen host does.
    const output = execFileSync(process.execPath, ["--import", "tsx", "-e", `
      const { prepareGenerationContext } = require("./src/lib/gen/orchestrate.ts");
      const { detectFollowUpCapabilities } = require("./src/lib/builder/follow-up-capability-detection.ts");
      const { buildFollowUpContract, buildPersistedOrchestrationSnapshot } = require("./src/lib/gen/orchestration-snapshot.ts");
      const { buildVersionDesignPlanPart, readVersionDesignPlan } = require("./src/lib/builder/design-plan.ts");
      (async () => {
        const results = [];
        const saved = new Map();
        for (const { key, after, ...input } of JSON.parse(process.argv[1])) {
          const previous = saved.get(after);
          const mode = previous ? "followUp" : "init";
          const detected = detectFollowUpCapabilities(input.prompt, { mode });
          const result = await prepareGenerationContext({ buildIntent: "website", scaffoldMode: "auto",
            ...previous, ...input, generationMode: mode, rawPrompt: input.prompt, embeddingScaffoldMatch: false,
            sessionSeed: "eval_t10-ljudstudio", requestedDossierCapabilities: input.requestedDossierCapabilities ?? detected.capabilityIds,
            requestedCapabilityTiers: detected.tierByCapability,
          }, { includeRemoteUiRecipes: false });
          const prompt = result.engineSystemPrompt;
          const paths = result.routePlan.routes.map(({ path }) => path);
          const plan = result.buildSpec.designPlan;
          if (key) {
            const snapshot = buildPersistedOrchestrationSnapshot({ versionId: key, chatId: "chat-test", streamMeta: {
              buildSpec: result.buildSpec, removedCapabilities: result.removedCapabilities,
            } });
            const persistedScaffoldId = result.resolvedScaffold?.id ?? null;
            saved.set(key, {
              priorDesignPlan: readVersionDesignPlan(JSON.parse(JSON.stringify([buildVersionDesignPlanPart(key, plan)])), key),
              followUpContract: buildFollowUpContract({ snapshot, persistedScaffoldId, persistedVariantId: null,
                existingRoutePaths: paths, existingShellRoutePaths: [] }),
              persistedScaffoldId, previousFilesCount: paths.length,
            });
          }
          results.push({
            game: result.capabilities.needsGame,
            gameDossier: result.dossierSelection?.byCapability["interactive-game"] ?? [],
            gameInstruction: prompt.includes("interactive-game-loop"),
            shopProfile: prompt.includes("**ecommerce**"),
            briefShopProfile: prompt.includes("**Domain profile:** ecommerce"),
            shopInstruction: prompt.includes("Treat this as a real online store/storefront."),
            checkoutInstruction: prompt.includes("Include checkout when it belongs to the requested purchasing flow."),
            videoDossier: result.dossierSelection?.byCapability["video-embed"] ?? [],
            videoVeto: prompt.includes("Lämna hela webbplatsen utan videospelare."),
            paths, exclusions: plan?.excludedCapabilities,
          });
        }
        console.log(JSON.stringify(results));
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `, JSON.stringify(inputs)], { encoding: "utf8", env: {
      ...process.env, OPENAI_API_KEY: "", NODE_ENV: "development", SAJTMASKIN_DOSSIER_PIPELINE: "true",
    } });
    const [studio, contaminated, swedish, english, shop, noCheckout, lockedShop, gallery, tournament,
      noVideo, noVideoWithModelClaim, localVideo, laterWithoutVideo, laterWithoutCheckout] = JSON.parse(output.trimEnd().split("\n").at(-1)!);
    expect(studio).toMatchObject({ game: false, gameDossier: [], gameInstruction: false, shopProfile: false,
      shopInstruction: false, checkoutInstruction: false, paths: ["/"], exclusions: expect.arrayContaining([
        "fabricated-testimonials", "booking", "ecommerce", "contact-form",
      ]) });
    expect(contaminated).toMatchObject({ game: false, gameDossier: [], gameInstruction: false, briefShopProfile: false });
    for (const order of [swedish, english]) {
      expect(order).toMatchObject({ game: true, gameInstruction: true, gameDossier: ["interactive-game-loop"] });
    }
    expect(shop).toMatchObject({ shopProfile: true, shopInstruction: true, checkoutInstruction: true });
    // First build is one page plus the shop's product list (ägarbeslut 2026-12-10);
    // the cart is the scaffold's drawer, not a page of its own.
    expect(noCheckout).toMatchObject({ shopProfile: true, shopInstruction: true, checkoutInstruction: false,
      exclusions: expect.arrayContaining(["payments", "contact-form"]), paths: ["/", "/products"] });
    expect(lockedShop).toMatchObject({ shopProfile: true, shopInstruction: true });
    for (const ref of [gallery, tournament]) {
      expect(ref).toMatchObject({ game: false, gameDossier: [], gameInstruction: false });
    }
    for (const banned of [noVideo, noVideoWithModelClaim, laterWithoutVideo]) {
      expect(banned).toMatchObject({ videoDossier: [], videoVeto: true, exclusions: expect.arrayContaining(["video-embed"]) });
    }
    expect(localVideo).toMatchObject({ videoDossier: ["native-video-embed"], videoVeto: false });
    expect(localVideo.exclusions).not.toContain("video-embed");
    for (const catalog of [noCheckout, laterWithoutCheckout]) {
      expect(catalog.paths).toContain("/products");
      expect(catalog.paths).not.toContain("/checkout");
      expect(catalog.paths).not.toContain("/kassa");
      expect(catalog.exclusions).toContain("payments");
      expect(catalog.exclusions).not.toContain("ecommerce");
    }
  }, 60_000);

  it("keeps a local video edit out of the site-wide removal contract", async () => {
    const order = "Ta bort videon på startsidan.";
    const customerIntent: CustomerIntent = {
      subject: null, requested: [], preserve: [], references: [],
      excluded: [{ capability: "video-embed", description: "Remove the home video", evidence: order }],
      structuralEdits: [{
        action: "remove", kind: "video", route: "startsidan", instance: "videon", destination: null, evidence: order,
      }],
    };
    const local = await resolve({
      prompt: order, originalCustomerPrompt: order, customerIntent, generationMode: "followUp", previousFilesCount: 3,
    });
    expect(local.removedCapabilities).not.toContain("video-embed");
    expect(local.customerIntent?.structuralEdits).toEqual(customerIntent.structuralEdits);

    const wholeSite = "Sajten ska vara helt fri från videospelare.";
    const global = await resolve({
      prompt: order + " " + wholeSite, generationMode: "followUp", previousFilesCount: 3,
      customerIntent: {
        ...customerIntent,
        excluded: [{ capability: "video-embed", description: "Exclude video players site-wide", evidence: wholeSite }],
      },
    });
    expect(global.removedCapabilities).toContain("video-embed");
  });

  it("uses the original order after the brief and callers put excluded features back", async () => {
    const result = await resolve({
      prompt: "Prepared spec: Ship a game, a Stripe shop, calendar booking and a contact form",
      originalCustomerPrompt: request,
      customerIntent: noFeatureIntent,
      brief: {
        requestedCapabilities: ["interactive-game", "booking", "payments", "contact-form"],
        pages: [
          { path: "/", name: "Studio" },
          { path: "/booking", name: "Book online" },
          { path: "/checkout", name: "Checkout" },
          { path: "/varukorg", name: "Varukorg" },
          { path: "/products", name: "Katalog" },
          { path: "/contact", name: "Kontaktuppgifter" },
        ],
      },
      requestedDossierCapabilities: ["booking", "payments", "contact-form"],
    });
    expect(result.customerIntent).toEqual(noFeatureIntent);
    expect(result.capabilities).toMatchObject({
      needsGame: false, needsEcommerce: false, needsForms: false, needsPayments: false, needsCalendar: false,
    });
    expect(result.dossierRequestedCapabilities).toEqual([]);
    expect(result.effectiveBrief?.requestedCapabilities).toEqual([]);
    expect(result.removedCapabilities).toEqual(expect.arrayContaining([
      "booking", "ecommerce", "payments", "contact-form", "fabricated-testimonials",
    ]));
    const plannedPaths = result.routePlan.routes.map(({ path }) => path);
    expect(plannedPaths).not.toContain("/booking");
    expect(plannedPaths).not.toContain("/checkout");
    expect(plannedPaths).not.toContain("/varukorg");
    // One page by default (ägarbeslut 2026-12-10): the kept pages are suggestions
    // and home page sections; the excluded feature pages are neither.
    expect(result.routePlan.suggestedPages?.map(({ path }) => path)).toEqual(["/products", "/contact"]);
    expect(result.effectiveBrief?.pages).toEqual([{ path: "/", name: "Studio", sections: [
      expect.objectContaining({ heading: "Katalog" }),
      expect.objectContaining({ heading: "Kontaktuppgifter" }),
    ] }]);
    expect(result.capabilityHints).not.toContain("**Interactive Game");
  });

  it("keeps literal exclusions when the model is unavailable and the spec proposes those features", async () => {
    const result = await resolve({
      prompt: "Suggested: booking, payment checkout and a contact form",
      originalCustomerPrompt: "Fritt från påhittade omdömen, onlinebokning och e-handel. Skapa inget formulär.",
      requestedDossierCapabilities: ["booking", "payments", "contact-form"],
      brief: { requestedCapabilities: ["booking", "payments", "contact-form"] },
    });
    expect(result.capabilities).toMatchObject({
      needsCalendar: false, needsForms: false, needsEcommerce: false, needsPayments: false,
    });
    expect(result.dossierRequestedCapabilities).toEqual([]);
    expect(result.removedCapabilities).toEqual(expect.arrayContaining(["booking", "ecommerce", "contact-form", "fabricated-testimonials"]));
  });

  it("leaves an explicitly excluded transactional route out of the follow-up route floor", async () => {
    const followUpContract = buildFollowUpContract({
      snapshot: null,
      persistedScaffoldId: null,
      persistedVariantId: null,
      existingRoutePaths: ["/", "/kassa", "/kontakt"],
      existingShellRoutePaths: [],
    });
    const result = await resolve({
      prompt: request,
      customerIntent: noFeatureIntent,
      generationMode: "followUp",
      followUpContract,
    });
    const plannedPaths = result.routePlan.routes.map(({ path }) => path);
    expect(plannedPaths).not.toContain("/kassa");
    expect(plannedPaths).toContain("/kontakt");
  });

  it("restores explicitly requested capabilities on a later order", async () => {
    const text = "Lägg nu till onlinebokning, ett klickbart spel och riktiga omdömen. Bevara priserna.";
    const intent: CustomerIntent = {
      subject: null,
      requested: [
        { capability: "booking", description: "Add online booking", evidence: "Lägg nu till onlinebokning" },
        { capability: "interactive-game", description: "Add a playable game", evidence: "ett klickbart spel" },
        { capability: "testimonials-section", description: "Display real testimonials", evidence: "riktiga omdömen" },
      ],
      excluded: [],
      preserve: [{ description: "Keep the prices", evidence: "Bevara priserna" }],
      references: [],
    };
    const followUpContract = buildFollowUpContract({
      snapshot: { removedCapabilities: ["booking", "fabricated-testimonials", "contact-form"] },
      persistedScaffoldId: null,
      persistedVariantId: null,
      existingRoutePaths: ["/"],
      existingShellRoutePaths: [],
    });
    const result = await resolve({
      prompt: text,
      customerIntent: intent,
      generationMode: "followUp",
      followUpContract,
    });
    expect(result.capabilities).toMatchObject({ needsCalendar: true, needsGame: true, needsForms: false });
    expect(result.readdedCapabilities).toEqual(expect.arrayContaining(["booking", "interactive-game"]));
    expect(result.removedCapabilities).toEqual([]);
    expect(result.dossierRequestedCapabilities).toContain("booking");
    expect(result.dossierRequestedCapabilities).not.toContain("contact-form");
  });

  it.each([
    ["Använd Supabase som databas, utan inloggning.", "Use Supabase as the database", "utan inloggning"],
    ["Byt från Supabase auth till databas.", "Use a database", "Byt från Supabase auth till databas"],
  ])("keeps the explicit database target when auth is excluded in %s", async (text, description, evidence) => {
    const intent: CustomerIntent = {
      subject: null,
      requested: [{ capability: "database", description, evidence: "databas" }],
      excluded: [{ capability: "auth", description: "Remove authentication", evidence }],
      preserve: [],
      references: [],
    };
    const result = await resolve({
      prompt: text,
      originalCustomerPrompt: text,
      customerIntent: intent,
      generationMode: "followUp",
      lifecycleStage: "integrations",
    });
    expect(result.preGenerationContracts.contracts.integrations).toEqual([
      expect.objectContaining({ providerKey: "supabase", dossierCapability: "database", status: "chosen" }),
    ]);
    expect(result.preGenerationContracts.contracts.databaseProvider).toMatch(/supabase/i);
  });

  it("keeps recipe exclusions as a post-selection guard and preserves tabs", () => {
    const recipe = (name: string, registryDependencies: string[] = []) => ({
      name, registryDependencies, source: "official" as const, itemType: "block" as const, files: [], reason: "match",
    });
    const result = filterRecipesForCustomerExclusions(
      [recipe("tabs"), recipe("contact-with-form"), recipe("example", ["field"]), recipe("checkout")],
      new Set(["contact-form", "ecommerce"]),
    );
    expect(result.map(({ name }) => name)).toEqual(["tabs"]);
  });

  it("rejects stale intent and preserves the bound version after a large snapshot", () => {
    expect(readCustomerIntentForPrompt(noFeatureIntent, "Add a contact form")).toBeNull();
    const snapshot = buildPersistedOrchestrationSnapshot({
      streamMeta: { buildSpec: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`test${i}`, "x"])), customerIntent: noFeatureIntent },
      versionId: "version-2",
      chatId: "chat-1",
    });
    expect(snapshot.customerIntent).toEqual(noFeatureIntent);
    expect(snapshot.customerIntentVersionId).toBe("version-2");
  });
});

describe("keyword hits beside a grounded interpretation", () => {
  const emptyIntent = (patch: Partial<CustomerIntent> = {}): CustomerIntent => ({
    subject: null, requested: [], excluded: [], preserve: [], references: [], ...patch,
  });
  const order = (prompt: string, customerIntent: CustomerIntent = emptyIntent()) =>
    resolve({ prompt, originalCustomerPrompt: prompt, customerIntent, generationMode: "init" });

  it.each([
    ["CSV export", "Bygg en sajt för föreningen där styrelsen kan exportera medlemslistan som CSV.", "record-csv-export"],
    ["comparison", "Visa en jämförelsetabell mellan våra två paket.", "content-comparison"],
    ["reading progress", "En blogg där artiklarna visar läsförloppet medan man läser.", "reading-progress"],
    ["map", "Visa vår adress på en karta på kontaktsidan.", "map-display"],
    ["search", "Besökarna ska kunna söka bland artiklarna.", "site-search"],
    ["carousel", "Besökarna ska kunna bläddra mellan bilderna från våra projekt.", "carousel"],
    ["mixed design and feature order", "Gör sajten mörk och elegant med stora rubriker, och lägg till ett bildspel med våra kundcase.", "carousel"],
  ])("adds %s the interpretation missed", async (_name, prompt, id) => {
    const result = await order(prompt);
    expect(result.dossierRequestedCapabilities).toContain(id);
  });

  it("lets an explicit exclusion beat a keyword hit and keeps the other request", async () => {
    const prompt = "Visa butikerna på en karta, fast strunta i det. Lägg till en sökfunktion.";
    const result = await order(prompt, emptyIntent({
      excluded: [{ capability: "map-display", description: "No map after all", evidence: "Visa butikerna på en karta, fast strunta i det" }],
    }));
    expect(result.dossierRequestedCapabilities).not.toContain("map-display");
    expect(result.dossierRequestedCapabilities).toContain("site-search");
  });

  it("does not turn the subject word spel or a subject quote into a feature", async () => {
    const game = await order("En studio som gör ljud till film och spel.", emptyIntent({
      subject: { description: "Audio studio for film and games", evidence: "En studio som gör ljud till film och spel" },
    }));
    expect(game.dossierRequestedCapabilities).not.toContain("interactive-game");
    expect(game.capabilities.needsGame).toBe(false);

    const maps = await order("Vi säljer kartor och sjökort till seglare.", emptyIntent({
      subject: { description: "A shop selling maps and charts", evidence: "Vi säljer kartor och sjökort till seglare" },
    }));
    expect(maps.dossierRequestedCapabilities).not.toContain("map-display");
  });

  it("keeps a plain design edit free of capabilities", async () => {
    const prompt = "Gör rubrikerna större och byt färg på knapparna.";
    const result = await resolve({ prompt, originalCustomerPrompt: prompt, customerIntent: emptyIntent(),
      generationMode: "followUp", previousFilesCount: 3 });
    expect(result.dossierRequestedCapabilities).toEqual([]);
  });

  it.each([
    ["Vi har en restaurang i Kalmar. Man betalar i kassan när man hämtar maten.", "init"],
    ["Vi är a-kassan för lärare.", "init"],
    ["Ingen onlinebetalning, man betalar i kassan.", "init"],
    ["Skriv att man betalar i kassan när man hämtar maten.", "followUp"],
    ["Ta bort kassan.", "followUp"],
  ] as const)("does not read a physical till or fund as a payment order: %s (%s)", async (prompt, generationMode) => {
    // K1/K2 (review of #2035): an inflected kassa is ambiguous, so only the
    // checkout step adds payments; negation and removal read every form.
    const withIntent = await resolve({ prompt, originalCustomerPrompt: prompt, customerIntent: emptyIntent(),
      generationMode, ...(generationMode === "followUp" && { previousFilesCount: 3 }) });
    const withoutIntent = await resolve({ prompt, originalCustomerPrompt: prompt, generationMode,
      ...(generationMode === "followUp" && { previousFilesCount: 3 }) });
    for (const result of [withIntent, withoutIntent]) {
      expect(result.dossierRequestedCapabilities).not.toContain("payments");
      expect(result.capabilities.needsPayments).toBe(false);
      expect(result.preGenerationContracts.contracts.paymentProvider).toBeUndefined();
    }
  });

  it("still reads the checkout step as a payment order", async () => {
    // The design round mutes the payments dossier (F2); the order still shows
    // in the capabilities and the payment contract.
    const prompt = "Besökaren ska kunna gå vidare till kassan.";
    const result = await order(prompt);
    expect(result.capabilities.needsPayments).toBe(true);
    expect(result.preGenerationContracts.contracts.paymentProvider).toBe("Stripe");
  });

  it("keeps a keyword-only contact form in an F3 round without file evidence", async () => {
    // H05: the F3 scope reads contact-form from the bridge, not keywordAddedIds.
    const prompt = "Lägg till ett kontaktformulär.";
    const result = await resolve({ prompt, originalCustomerPrompt: prompt, customerIntent: emptyIntent(),
      generationMode: "followUp", lifecycleStage: "integrations", previousFilesCount: 3 });
    expect(result.dossierRequestedCapabilities).toContain("contact-form");
  });
});

describe("the interpretation owns contact-form (H05)", () => {
  const formIntent = (capability: string | null, description: string): CustomerIntent => ({
    subject: null, excluded: [], preserve: [], references: [],
    requested: [{ capability, description, evidence: description }],
  });
  const bridge = (intent: CustomerIntent) =>
    resolveDossierCapabilitiesFromInferredCapabilities(resolveCustomerIntentSignals(intent).capabilities);

  it.each([
    "Ett formulär där kunder kan ställa frågor",
    "A form for visitor questions",
    "Formulär för att begära offert",
  ])("bridges a requested contact-form described as %s", (description) => {
    expect(bridge(formIntent("contact-form", description))).toEqual(["contact-form"]);
  });

  it("keeps a generic form without a requested contact-form out of the bridge", () => {
    expect(bridge(formIntent(null, "Ett formulär där kunder kan ställa frågor"))).toEqual([]);
  });
});

describe("B6: the planner decides whether a follow-up adds UI", () => {
  const none = { requestedIds: new Set<string>(), keywordAddedIds: new Set<string>() };
  const intent = (patch: Partial<CustomerIntent>): CustomerIntent => ({
    subject: null, requested: [], excluded: [], preserve: [], references: [], ...patch,
  });
  const free = { localLayout: false };

  it("opens on a catalog capability without an add-verb", () => {
    expect(plannerRequestsNewUi(intent({}), { ...none, requestedIds: new Set(["testimonials-section"]) }, free)).toBe(true);
  });

  it("opens on a named component or a replacement with a destination", () => {
    expect(plannerRequestsNewUi(intent({ references: [{ kind: "component", name: "pricing table", evidence: "x" }] }), none, free)).toBe(true);
    expect(plannerRequestsNewUi(intent({ structuralEdits: [{
      action: "replace", kind: "video", route: null, instance: null, destination: "ett bildgalleri", evidence: "x",
    }] }), none, free)).toBe(true);
  });

  it("opens on a request outside the catalog, except for local layout", () => {
    const team = intent({ requested: [{ capability: null, description: "A team section", evidence: "en sektion om vårt team" }] });
    expect(plannerRequestsNewUi(team, none, free)).toBe(true);
    expect(plannerRequestsNewUi(team, none, { localLayout: true })).toBe(false);
  });

  it("stays closed when the planner found nothing new, whatever verb the customer used", () => {
    expect(plannerRequestsNewUi(intent({ preserve: [{ description: "Keep the hero", evidence: "x" }] }), none, free)).toBe(false);
  });
});
