/**
 * L3 K (kontrakt LEVERANS-3-5 §6): with `confirmedChoicesOnly` only the
 * customer's confirmed clicks count, in every matching mode. Words in the
 * text, the brief's or the intent's claims, Alina's catalog ids and provider
 * words in the text or the brief add nothing, the customer order carries no
 * requests or references, and the customer gets no fallback card.
 * Without the flag every mode keeps today's outcome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCustomerIntentForPrompt, type CustomerIntent } from "@/lib/builder/customer-intent";
import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";
import { renderGenerationProfileBlock } from "../system-prompt/sections/session-contracts";
import { resolveOrchestrationBase } from "./resolve-base";
import type { OrchestrationInput } from "./types";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const ENV_KEY = matchStrategyEnvKey("capabilityDetection");
const CONTRACTS_ENV_KEY = matchStrategyEnvKey("integrationContracts");
const MODES = ["keyword", "shadow", "interpretation"] as const;

const prompt = "Vi är en frisörsalong i Lund. Kunder ska kunna boka tid online och skriva till oss.";
const providerPrompt = `${prompt} Vi vill ha nyhetsbrev via Mailchimp, bokning via Cal.com och inloggning med Clerk.`;
const bookingIntent: CustomerIntent = {
  subject: null,
  requested: [{ capability: "booking", description: "Online booking", evidence: "Kunder ska kunna boka tid online" }],
  excluded: [], preserve: [], references: [],
};
/** The reviewer's order: a free-text request and provider references read from the text. */
const providerIntent: CustomerIntent = {
  subject: { description: "Hair salon in Lund", evidence: "Vi är en frisörsalong i Lund" },
  requested: [{ capability: "Newsletter signup via Mailchimp", description: "Newsletter signup via Mailchimp", evidence: "nyhetsbrev via Mailchimp" }],
  excluded: [], preserve: [],
  references: [
    { kind: "provider", name: "Mailchimp", evidence: "nyhetsbrev via Mailchimp" },
    { kind: "provider", name: "Clerk", evidence: "inloggning med Clerk" },
  ],
};
/** The reviewer's brief: provider prose the contracts read on `integrationContracts = keyword`. */
const providerBrief = {
  oneSentencePitch: "En frisörsalong med inloggning via Supabase, betalning med Stripe och nyhetsbrev i Mailchimp.",
  mustHave: ["Inloggning med Supabase", "Betalning med Stripe", "Nyhetsbrev via Mailchimp"],
};
const contactClick = { dossierIds: ["resend-contact-form"] };

const resolve = (input: Partial<OrchestrationInput>) => resolveOrchestrationBase({
  prompt, originalCustomerPrompt: prompt, buildIntent: "website", generationMode: "init",
  scaffoldMode: "off", embeddingScaffoldMatch: false, ...input,
}, { includeRemoteUiRecipes: false });
type Base = Awaited<ReturnType<typeof resolve>>;

/** What the build gets: injected capabilities, F2-deferred ones and every chosen dossier. */
const chosen = (base: Base) => ({
  requested: base.dossierRequestedCapabilities,
  muted: base.mutedCapabilities,
  dossiers: [...(base.dossierSelection?.selected.map(({ entry }) => entry.id) ?? []), ...(base.mutedDossierIds ?? [])],
});
const contractProviders = (base: Base) =>
  base.preGenerationContracts.contracts.integrations.map(({ providerKey, provider }) => providerKey ?? provider);
// The clicked contact form is an integration, so a first build defers it (F2).
const onlyContactForm = { requested: [], muted: ["contact-form"], dossiers: ["resend-contact-form"] };
const onlyGallery = { requested: ["gallery-lightbox"], muted: [], dossiers: ["gallery-lightbox"] };

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.stubEnv(CONTRACTS_ENV_KEY, "keyword");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(MODES)("confirmedChoicesOnly on %s", (mode) => {
  beforeEach(() => vi.stubEnv(ENV_KEY, mode));

  it("keeps only the clicked contact form when the text and the intent ask for booking", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: contactClick, customerIntent: bookingIntent,
      interpretationCandidate: { value: bookingIntent, source: "brief" },
    });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: ["contact-form"], remove: [] });
    expect(base.interpretationFallback).toBeUndefined();
    expect(chosen(base)).toEqual(onlyContactForm);
  });

  it("keeps a clicked block that is built now, and only that, when the text asks for booking", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: { dossierIds: ["gallery-lightbox"] }, customerIntent: bookingIntent,
    });
    expect(chosen(base)).toEqual(onlyGallery);
  });

  it("does not add Alina's catalog ids", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: { dossierIds: ["gallery-lightbox"] }, customerIntent: bookingIntent,
      agentCapabilityIds: ["content-comparison", "data-table"],
    });
    expect(chosen(base)).toEqual(onlyGallery);
  });

  // L2 PR C: the create route still detects keywords in the order text
  // (`detectFollowUpCapabilities`) and passes them; a confirmed start ignores them.
  it("does not add the route's keyword capabilities", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: { dossierIds: ["gallery-lightbox"] },
      requestedDossierCapabilities: ["dashboard-charts", "booking"],
      requestedCapabilityTiers: { "dashboard-charts": "specific", booking: "specific" },
    });
    expect(chosen(base)).toEqual(onlyGallery);
  });

  it("does not let provider words in the text pick dossiers", async () => {
    const base = await resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt,
      confirmedChoicesOnly: true, initBuildChoices: contactClick,
    });
    expect(chosen(base)).toEqual(onlyContactForm);
  });

  it("builds no integration contract from the brief's provider prose (F1)", async () => {
    const run = (dossierIds: string[]) => resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt, brief: providerBrief,
      customerIntent: providerIntent, confirmedChoicesOnly: true, initBuildChoices: { dossierIds },
    });
    // The clicked Clerk sign-in is the only provider contract.
    const clicked = await run(["clerk-auth", "gallery-lightbox"]);
    expect(contractProviders(clicked)).toEqual(["clerk"]);
    // Without a clicked integration the brief's providers do not make it an integration turn.
    const visual = await run(["gallery-lightbox"]);
    expect(contractProviders(visual)).toEqual([]);
    expect(visual.buildSpec.changeScope).not.toBe("integration");
  });

  it("keeps requests and references read from the text out of the customer order (F2)", async () => {
    const base = await resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt,
      customerIntent: providerIntent, confirmedChoicesOnly: true, initBuildChoices: contactClick,
    });
    const order = formatCustomerIntentForPrompt(base.customerIntent ?? null) ?? "";
    expect(order).not.toMatch(/Requested for this order|provider: |Mailchimp|Clerk/);
    expect(base.customerIntent).toMatchObject({ requested: [], references: [] });
    expect(order).toContain("Site subject: Hair salon in Lund");
  });

  // L2 PR C: a click beats a "no" in the free text, the confirmed requirements
  // included; only the basis' own deselection removes a block.
  it("keeps a clicked block that the free text says no to", async () => {
    const booking = { dossierIds: ["calcom-booking"] };
    const refusing = `${prompt}\n\nSka inte med:\n- Ingen bokning`;
    const clicked = await resolve({ confirmedChoicesOnly: true, initBuildChoices: booking });
    const refused = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: booking, prompt: refusing, originalCustomerPrompt: refusing,
    });
    expect(chosen(clicked).dossiers).toContain("calcom-booking");
    expect(chosen(refused)).toEqual(chosen(clicked));
  });

  it("builds no block the basis deselected, also when a requirement asks for it", async () => {
    const asking = `${prompt}\n\nSka med:\n- Onlinebokning`;
    const base = await resolve({
      confirmedChoicesOnly: true, prompt: asking, originalCustomerPrompt: asking,
      initBuildChoices: { dossierIds: ["gallery-lightbox"], excludedDossierIds: ["calcom-booking"] },
    });
    expect(chosen(base)).toEqual(onlyGallery);
  });

  it("adds no function and no contract for a requirement that names one (webbshop med Stripe)", async () => {
    const asking = `${prompt}\n\nSka med:\n- Webbshop med Stripe`;
    const base = await resolve({
      confirmedChoicesOnly: true, prompt: asking, originalCustomerPrompt: asking, initBuildChoices: contactClick,
    });
    expect(chosen(base)).toEqual(onlyContactForm);
    expect(contractProviders(base)).not.toContain("stripe");
    expect(JSON.stringify(base.dossierRequestedCapabilities)).not.toMatch(/ecommerce|payments/u);
  });

  it("still honors a deselection of a block the text names (init-exclusions)", async () => {
    const run = (excludedDossierIds?: string[]) => resolve({
      confirmedChoicesOnly: true, customerIntent: bookingIntent,
      initBuildChoices: { dossierIds: ["gallery-lightbox"], ...(excludedDossierIds && { excludedDossierIds }) },
    });
    const [kept, deselected] = [await run(), await run(["calcom-booking"])];
    const profile = (base: Base) => renderGenerationProfileBlock(base.buildSpec).join("\n");
    expect(profile(kept)).not.toContain("calcom-booking");
    expect(profile(deselected)).toContain("calcom-booking");
    expect(chosen(deselected)).toEqual(onlyGallery);
  });
});

describe("without confirmedChoicesOnly (today's outcome)", () => {
  it("keyword: a no in the text still removes a clicked block", async () => {
    vi.stubEnv(ENV_KEY, "keyword");
    const refusing = `${prompt}\n\nIngen bokning.`;
    const base = await resolve({
      initBuildChoices: { dossierIds: ["calcom-booking"] }, prompt: refusing, originalCustomerPrompt: refusing,
    });
    expect(chosen(base).dossiers).not.toContain("calcom-booking");
  });

  it("keyword: the intent's booking claim adds booking next to the click", async () => {
    vi.stubEnv(ENV_KEY, "keyword");
    const base = await resolve({ initBuildChoices: { dossierIds: ["gallery-lightbox"] }, customerIntent: bookingIntent });
    expect(base.interpretationDecision).toBeUndefined();
    expect(base.dossierRequestedCapabilities).toEqual(expect.arrayContaining(["booking", "gallery-lightbox"]));
  });

  it("keyword: a provider word in the text still picks its dossier", async () => {
    vi.stubEnv(ENV_KEY, "keyword");
    const base = await resolve({ prompt: providerPrompt, originalCustomerPrompt: providerPrompt, initBuildChoices: contactClick });
    expect(base.mutedCapabilities).toContain("auth");
    expect(base.mutedDossierIds).toContain("clerk-auth");
  });

  it("interpretation: the contracts still read the brief's prose on integrationContracts = keyword", async () => {
    vi.stubEnv(ENV_KEY, "interpretation");
    const base = await resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt, brief: providerBrief,
      customerIntent: providerIntent, initBuildChoices: { dossierIds: ["gallery-lightbox"] },
    });
    expect(contractProviders(base)).toEqual(expect.arrayContaining(["stripe"]));
    expect(base.buildSpec.changeScope).toBe("integration");
  });

  it("interpretation: the order keeps a free-text request and its references", async () => {
    vi.stubEnv(ENV_KEY, "interpretation");
    const base = await resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt,
      customerIntent: providerIntent, initBuildChoices: contactClick,
    });
    expect(formatCustomerIntentForPrompt(base.customerIntent ?? null)).toMatch(/provider: Mailchimp/);
  });

  it("interpretation: a failed interpretation still shows the fallback card", async () => {
    vi.stubEnv(ENV_KEY, "interpretation");
    const base = await resolve({
      initBuildChoices: contactClick,
      interpretationCandidate: { value: null, source: "brief", failure: "timeout" },
    });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: ["contact-form"] });
    expect(base.interpretationFallback).toEqual({ reason: "timeout" });
  });
});
