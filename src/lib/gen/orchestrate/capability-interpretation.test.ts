/**
 * PR-4 (plan docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.1,
 * §5.5, §5.6, D1, D2): on matching.capabilityDetection = `interpretation` the
 * validated interpretation is the only source of capability ids in
 * resolveOrchestrationBase. Words never add; without an interpretation the
 * safe default adds nothing and removes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";
import { getAllDossiers } from "../dossiers/registry";
import { resolveDossierFilePath } from "../dossiers/output-path";
import { resolveOrchestrationBase } from "./resolve-base";
import type { OrchestrationInput } from "./types";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const ENV_KEY = matchStrategyEnvKey("capabilityDetection");

const resolve = (input: Partial<OrchestrationInput>) =>
  resolveOrchestrationBase({ prompt: input.originalCustomerPrompt ?? "", buildIntent: "website", scaffoldMode: "off", ...input },
    { includeRemoteUiRecipes: false });

/** The version's files: ordinary pages plus every file of the named dossiers. */
function filesOf(...dossierIds: string[]): string[] {
  const dossierFiles = getAllDossiers()
    .filter(({ id }) => dossierIds.includes(id))
    .flatMap(({ files = [] }) => files.map(({ path }) => resolveDossierFilePath(path).outputPath));
  return ["app/page.tsx", "app/layout.tsx", ...dossierFiles];
}

const followUp = (prompt: string, ...dossierIds: string[]): Partial<OrchestrationInput> => {
  const previousFilePaths = filesOf(...dossierIds);
  return {
    originalCustomerPrompt: prompt, generationMode: "followUp",
    previousFilePaths, previousFilesCount: previousFilePaths.length, existingRoutePaths: ["/"],
  };
};

const claim = (capability: string, evidence: string, extra: Record<string, unknown> = {}) => ({
  capability, description: capability, evidence, operation: "add", provider: null, reason: "", ...extra,
});

const answer = (parts: { requested?: unknown[]; excluded?: unknown[]; suggestions?: unknown[]; turn?: unknown }) => ({
  subject: null, requested: parts.requested ?? [], excluded: parts.excluded ?? [], preserve: [], references: [],
  designDecisions: [], structuralEdits: [], suggestions: parts.suggestions ?? [], turn: parts.turn ?? null, dataMode: null,
});

const candidate = (value: unknown, source: "brief" | "intent" | "agent" = "intent") => ({ interpretationCandidate: { value, source } });

let info: MockInstance<typeof console.info>;
const decisionLogs = () => info.mock.calls.filter(([message]) => message === "[interpretation] decision").map(([, payload]) => payload);

beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.stubEnv(ENV_KEY, "interpretation");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("interpretation decides capabilities (D1)", () => {
  it("selects a grounded claim and nothing a vocabulary word would add", async () => {
    const prompt = "Vi är en frisörsalong. Kunder ska kunna boka tid online. Vi har ett konto hos banken.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      ...candidate(answer({ requested: [claim("booking", "Kunder ska kunna boka tid online")] }), "brief"),
    });
    expect(base.interpretationDecision).toMatchObject({ source: "brief", add: ["booking"] });
    expect(base.dossierRequestedCapabilities).toContain("booking");
    expect(base.dossierRequestedCapabilities).not.toContain("auth");
    expect(decisionLogs()).toEqual([expect.objectContaining({ source: "brief", add: ["booking"] })]);
  });

  it("keeps topic words from opening 3D (F3) and leaves an ungrounded 3D claim as a suggestion", async () => {
    const prompt = "Vi säljer och servar 3D-skrivare i Göteborg.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      ...candidate(answer({ requested: [claim("visual-3d", "en snurrande 3D-modell")] }), "brief"),
    });
    expect(base.interpretationDecision?.add).toEqual([]);
    expect(base.interpretationDecision?.dropped).toContain("visual-3d:ungrounded");
    expect(base.dossierRequestedCapabilities).not.toContain("visual-3d");
    expect(base.capabilities.needs3D).toBe(false);
  });

  it("ignores Alina's catalog ids as a second channel", async () => {
    const prompt = "Gör sajten tydligare.";
    const base = await resolve({
      ...followUp(prompt), agentCapabilityIds: ["newsletter-subscribe"],
      ...candidate(answer({})),
    });
    expect(base.dossierRequestedCapabilities).not.toContain("newsletter-subscribe");
  });

  it("does not let a word fragment ground a claim (S3)", async () => {
    const prompt = "Vi säljer kartonger och emballage.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      ...candidate(answer({ requested: [claim("map-display", "kart")] }), "brief"),
    });
    expect(base.interpretationDecision?.add).toEqual([]);
    expect(base.dossierRequestedCapabilities).not.toContain("map-display");
  });
});

describe("follow-up claims read the site's files", () => {
  it("F1: modifying the booking keeps its dossier and marks it as a modify hint", async () => {
    const prompt = "Ändra bokningsformuläret så att man väljer frisör först.";
    const base = await resolve({
      ...followUp(prompt, "calcom-booking"),
      ...candidate(answer({ requested: [claim("booking", "Ändra bokningsformuläret", { operation: "modify" })] })),
    });
    expect(base.interpretationDecision?.modify).toEqual(["booking"]);
    expect(base.dossierRequestedCapabilities).toContain("booking");
    expect(base.capabilityModifyHint?.capabilityIds).toEqual(["booking"]);
  });

  it("F9: a grounded removal removes the present map", async () => {
    const base = await resolve({
      ...followUp("Ta bort kartan.", "maplibre-map"),
      ...candidate(answer({ excluded: [claim("map-display", "Ta bort kartan")] })),
    });
    expect(base.removedCapabilities).toContain("map-display");
    expect(base.dossierRequestedCapabilities).not.toContain("map-display");
  });

  // The provider contract still follows the project's files until contracts
  // read the interpretation (PR-5, `integrationContracts`); the dossier
  // selection already pins the new sibling and never the vetoed one.
  it("F8: a provider switch pins the new sibling and does not remove the capability", async () => {
    const prompt = "Byt från Clerk till Supabase för inloggningen.";
    const base = await resolve({
      ...followUp(prompt, "clerk-auth"),
      lifecycleStage: "integrations",
      ...candidate(answer({
        requested: [claim("auth", "Supabase för inloggningen", { operation: "modify", provider: "supabase-auth" })],
        excluded: [claim("clerk-auth", "Byt från Clerk")],
      })),
    });
    expect(base.interpretationDecision).toMatchObject({ providers: { auth: "supabase-auth" }, vetoedProviders: ["clerk-auth"], remove: [] });
    expect(base.removedCapabilities).not.toContain("auth");
    expect(base.dossierRequestedCapabilities).toEqual(["auth"]);
    expect(base.dossierIntegrationDecisions?.map(({ dossierId }) => dossierId)).toEqual(["supabase-auth"]);
    expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).not.toContain("clerk-auth");
  });
});

describe("safe default without an interpretation (§5.6, D2, F14)", () => {
  it("adds nothing on a follow-up and keeps what the files carry", async () => {
    const prompt = "Lägg till en karta och ett nyhetsbrev.";
    const base = await resolve({ ...followUp(prompt, "calcom-booking") });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: [], remove: [] });
    expect(base.dossierRequestedCapabilities).not.toContain("map-display");
    expect(base.dossierRequestedCapabilities).not.toContain("newsletter-subscribe");
    expect(base.removedCapabilities).toEqual([]);
    expect(base.uiRecipeDiscovery).toBeUndefined();
  });

  it("selects only clicks on a first build", async () => {
    const prompt = "En sajt för vår yogastudio med bokning och inloggning för medlemmar.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      initBuildChoices: { dossierIds: ["embla-carousel"] },
    });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: ["carousel"] });
    expect(base.dossierRequestedCapabilities).toEqual(["carousel"]);
  });

  it("an unparsed answer is the same safe default", async () => {
    const base = await resolve({ ...followUp("Lägg till en karta."), ...candidate({ nonsense: true }) });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", dropped: ["*:unparsed"] });
    expect(base.dossierRequestedCapabilities).not.toContain("map-display");
  });
});

describe("the switch", () => {
  it("keeps today's path for an exempt turn (site analysis until PR-5)", async () => {
    const prompt = "Lägg till en karta.";
    const base = await resolve({ ...followUp(prompt), interpretationExempt: true });
    expect(base.interpretationDecision).toBeUndefined();
    expect(decisionLogs()).toEqual([]);
  });

  it("keyword and shadow never carry a decision", async () => {
    for (const mode of ["keyword", "shadow"]) {
      vi.stubEnv(ENV_KEY, mode);
      const base = await resolve({ ...followUp("Lägg till en karta."), ...candidate(answer({})) });
      expect(base.interpretationDecision).toBeUndefined();
    }
    expect(decisionLogs()).toEqual([]);
  });

  it("the decision log carries ids only", async () => {
    const secret = "Ring Lasse på 070-123 45 67";
    await resolve({
      ...followUp(`${secret}. Lägg till en karta.`),
      ...candidate(answer({ requested: [claim(secret, secret), claim("map-display", "Lägg till en karta")] })),
    });
    const line = JSON.stringify(decisionLogs());
    expect(line).toContain("map-display");
    for (const fragment of ["Lasse", "070", "Ring"]) expect(line).not.toContain(fragment);
  });
});
