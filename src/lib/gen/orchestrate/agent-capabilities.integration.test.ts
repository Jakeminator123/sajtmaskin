import { describe, expect, it, vi } from "vitest";
import type { CustomerIntent } from "@/lib/builder/customer-intent";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { resolveAgentCapabilityCandidates } from "./customer-intent";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

// B3 (ägarbeslut 2026-12-08): Alinas katalogval går in i planeraren som
// begärda kapabiliteter, med samma uteslutningar och F2-mute som kundavsikten.
const prompt = "Gör startsidan tydligare för nya kunder som jämför våra paket.";
const emptyIntent: CustomerIntent = { subject: null, requested: [], excluded: [], preserve: [], references: [] };

function resolve(extra: Partial<Parameters<typeof resolveOrchestrationBase>[0]>) {
  return resolveOrchestrationBase({
    prompt,
    originalCustomerPrompt: prompt,
    buildIntent: "website",
    generationMode: "followUp",
    scaffoldMode: "manual",
    scaffoldId: "landing-page",
    embeddingScaffoldMatch: false,
    customerIntent: emptyIntent,
    ...extra,
  }, { includeRemoteUiRecipes: false });
}

describe("Alinas kapabilitetsval i planeraren", () => {
  it("lägger till en kapabilitet som ordfiltret inte hittar", async () => {
    expect(detectFollowUpCapabilities(prompt, { mode: "followUp" }).capabilityIds).not.toContain("content-comparison");
    const without = await resolve({});
    expect(without.dossierSelection?.byCapability["content-comparison"]).toBeUndefined();
    const chosen = await resolve({ agentCapabilityIds: ["content-comparison"] });
    expect(chosen.dossierSelection?.byCapability["content-comparison"]).toEqual(["content-comparison"]);
  });

  it("låter kundens uttryckliga bortval vinna", async () => {
    const excluded = await resolve({
      agentCapabilityIds: ["content-comparison"],
      customerIntent: { ...emptyIntent, excluded: [{ capability: "content-comparison", description: "No comparison", evidence: "jämför våra paket" }] },
    });
    expect(excluded.dossierSelection?.byCapability["content-comparison"]).toBeUndefined();
  });

  it("ignoreras utan en förankrad kundavsikt", async () => {
    const fallback = await resolve({ agentCapabilityIds: ["content-comparison"], customerIntent: null });
    expect(fallback.dossierSelection?.byCapability["content-comparison"]).toBeUndefined();
  });

  it("mutar en integration i designläget i stället för att bygga den", async () => {
    const base = await resolve({ agentCapabilityIds: ["newsletter-subscribe"], lifecycleStage: "design" });
    expect(base.dossierSelection?.byCapability["newsletter-subscribe"]).toBeUndefined();
    expect(base.mutedCapabilities).toContain("newsletter-subscribe");
  });

  it("släpper aldrig 3D, okända id:n eller ett spel som kunden inte beställt", () => {
    expect(resolveAgentCapabilityCandidates(
      ["visual-3d", "physics-3d", "interactive-game", "finns-inte", "content-comparison", "booking"],
      { literalCustomerExclusions: ["booking"], orderedGame: false },
    )).toEqual(["content-comparison"]);
  });

  // Ägarbeslut 2026-12-08 (katalogval): bokning kräver kundens egna ord, som 3D.
  it("släpper inte Alinas bokningsval men behåller vanliga funktioner", () => {
    expect(resolveAgentCapabilityCandidates(
      ["booking", "data-table"],
      { literalCustomerExclusions: [], orderedGame: false },
    )).toEqual(["data-table"]);
  });
});
