/**
 * L3 K (kontrakt LEVERANS-3-5 §6): with `confirmedChoicesOnly` only the
 * customer's confirmed clicks count, in every matching mode. Words in the
 * text, the brief's or the intent's claims, Alina's catalog ids and provider
 * words in the text add nothing, and the customer gets no fallback card.
 * Without the flag every mode keeps today's outcome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerIntent } from "@/lib/builder/customer-intent";
import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";
import { renderGenerationProfileBlock } from "../system-prompt/sections/session-contracts";
import { resolveOrchestrationBase } from "./resolve-base";
import type { OrchestrationInput } from "./types";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const ENV_KEY = matchStrategyEnvKey("capabilityDetection");
const MODES = ["keyword", "shadow", "interpretation"] as const;

const prompt = "Vi är en frisörsalong i Lund. Kunder ska kunna boka tid online och skriva till oss.";
const providerPrompt = `${prompt} Vi vill ha nyhetsbrev via Mailchimp, bokning via Cal.com och inloggning med Clerk.`;
const bookingIntent: CustomerIntent = {
  subject: null,
  requested: [{ capability: "booking", description: "Online booking", evidence: "Kunder ska kunna boka tid online" }],
  excluded: [], preserve: [], references: [],
};
const contactClick = { dossierIds: ["resend-contact-form"] };

const resolve = (input: Partial<OrchestrationInput>) => resolveOrchestrationBase({
  prompt, originalCustomerPrompt: prompt, buildIntent: "website", generationMode: "init",
  scaffoldMode: "off", embeddingScaffoldMatch: false, ...input,
}, { includeRemoteUiRecipes: false });

/** What the build gets: injected capabilities, F2-deferred ones and every chosen dossier. */
const chosen = (base: Awaited<ReturnType<typeof resolve>>) => ({
  requested: base.dossierRequestedCapabilities,
  muted: base.mutedCapabilities,
  dossiers: [...(base.dossierSelection?.selected.map(({ entry }) => entry.id) ?? []), ...(base.mutedDossierIds ?? [])],
});
// The clicked contact form is an integration, so a first build defers it (F2).
const onlyContactForm = { requested: [], muted: ["contact-form"], dossiers: ["resend-contact-form"] };

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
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

  it("does not add Alina's catalog ids", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true, initBuildChoices: contactClick, customerIntent: bookingIntent,
      agentCapabilityIds: ["content-comparison", "data-table"],
    });
    expect(chosen(base)).toEqual(onlyContactForm);
  });

  it("does not let provider words in the text pick dossiers", async () => {
    const base = await resolve({
      prompt: providerPrompt, originalCustomerPrompt: providerPrompt,
      confirmedChoicesOnly: true, initBuildChoices: contactClick,
    });
    expect(chosen(base)).toEqual(onlyContactForm);
  });

  it("still honors a deselection (init-exclusions)", async () => {
    const base = await resolve({
      confirmedChoicesOnly: true,
      initBuildChoices: { ...contactClick, excludedDossierIds: ["gallery-lightbox"] },
      brief: { requestedCapabilities: ["gallery-lightbox"], pages: [{ path: "/", sections: [{ type: "hero" }, { type: "gallery" }] }] },
    });
    expect(chosen(base)).toEqual(onlyContactForm);
    expect(base.buildSpec.initBuildChoices).toMatchObject({ excludedDossierIds: ["gallery-lightbox"] });
    expect(renderGenerationProfileBlock(base.buildSpec).join("\n")).toContain("gallery-lightbox");
    expect(base.effectiveBrief?.pages).toEqual([{ path: "/", sections: [{ type: "hero" }] }]);
  });
});

describe("without confirmedChoicesOnly (today's outcome)", () => {
  it("keyword: the intent's booking claim adds booking next to the click", async () => {
    vi.stubEnv(ENV_KEY, "keyword");
    const base = await resolve({ initBuildChoices: contactClick, customerIntent: bookingIntent });
    expect(base.interpretationDecision).toBeUndefined();
    expect(base.dossierRequestedCapabilities).toEqual(["booking"]);
    expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).toEqual(["calcom-booking"]);
  });

  it("keyword: a provider word in the text still picks its dossier", async () => {
    vi.stubEnv(ENV_KEY, "keyword");
    const base = await resolve({ prompt: providerPrompt, originalCustomerPrompt: providerPrompt, initBuildChoices: contactClick });
    expect(base.mutedCapabilities).toContain("auth");
    expect(base.mutedDossierIds).toContain("clerk-auth");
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
