import { describe, expect, it, vi } from "vitest";
import { readCustomerIntentForPrompt, type CustomerIntent } from "@/lib/builder/customer-intent";
import { buildPersistedOrchestrationSnapshot, buildFollowUpContract } from "../orchestration-snapshot";
import { filterRecipesForCustomerExclusions } from "./customer-intent";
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
    expect(result.effectiveBrief?.pages).toEqual([
      { path: "/", name: "Studio" },
      { path: "/products", name: "Katalog" },
      { path: "/contact", name: "Kontaktuppgifter" },
    ]);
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
