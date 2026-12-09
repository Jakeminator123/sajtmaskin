/**
 * PR-5 (plan docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §4.2
 * rows 23–25): `integrationContracts` reads the decision that
 * `capabilityDetection = interpretation` makes, and a site analysis's seeds
 * become suggestions only (`auditCapabilities`, wired in
 * create-chat-stream-post.ts; the decision side is tested here).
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

const CAPABILITY_KEY = matchStrategyEnvKey("capabilityDetection");
const CONTRACTS_KEY = matchStrategyEnvKey("integrationContracts");

const resolve = (input: Partial<OrchestrationInput>) =>
  resolveOrchestrationBase({ prompt: input.originalCustomerPrompt ?? "", buildIntent: "website", scaffoldMode: "off", ...input },
    { includeRemoteUiRecipes: false });

function filesOf(...dossierIds: string[]): string[] {
  const dossierFiles = getAllDossiers()
    .filter(({ id }) => dossierIds.includes(id))
    .flatMap(({ files = [] }) => files.map(({ path }) => resolveDossierFilePath(path).outputPath));
  return ["app/page.tsx", "app/layout.tsx", ...dossierFiles];
}

const claim = (capability: string, evidence: string, extra: Record<string, unknown> = {}) => ({
  capability, description: capability, evidence, operation: "add", provider: null, reason: "", ...extra,
});

const answer = (parts: { requested?: unknown[]; excluded?: unknown[]; references?: unknown[]; dataMode?: string | null }) => ({
  subject: null, requested: parts.requested ?? [], excluded: parts.excluded ?? [], preserve: [],
  references: parts.references ?? [], designDecisions: [], structuralEdits: [], suggestions: [], turn: null,
  dataMode: parts.dataMode ?? null,
});

const F8_PROMPT = "Byt från Clerk till Supabase för inloggningen.";
const f8 = (): Partial<OrchestrationInput> => {
  const previousFilePaths = filesOf("clerk-auth");
  return {
    originalCustomerPrompt: F8_PROMPT, generationMode: "followUp", lifecycleStage: "integrations",
    previousFilePaths, previousFilesCount: previousFilePaths.length, existingRoutePaths: ["/"],
    followUpContract: {
      baseVersionId: null, snapshotBrief: null, scaffoldId: null, variantId: null,
      routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
      capabilities: ["auth"], removedCapabilities: [], qualityTarget: null, previewSessionId: null,
      inheritedProviderContracts: [{
        kind: "auth", providerKey: "clerk", dossierCapability: "auth", selectionSource: "explicit",
        provider: "Clerk", name: "Clerk", reason: "", status: "chosen", envVars: [],
      }],
    },
    interpretationCandidate: {
      source: "intent",
      value: answer({
        requested: [claim("auth", "Supabase för inloggningen", { operation: "modify", provider: "supabase-auth" })],
        excluded: [claim("clerk-auth", "Byt från Clerk")],
        references: [
          { kind: "provider", name: "Clerk", evidence: "Byt från Clerk" },
          { kind: "provider", name: "Supabase", evidence: "Supabase för inloggningen" },
        ],
      }),
    },
  };
};

const authProviders = (base: Awaited<ReturnType<typeof resolve>>) =>
  base.preGenerationContracts.contracts.integrations
    .filter(({ dossierCapability }) => dossierCapability === "auth")
    .map(({ providerKey, status }) => `${providerKey ?? "-"}:${status}`);

let info: MockInstance<typeof console.info>;
const diffLogs = () => info.mock.calls.filter(([message]) => message === "[interpretation] diff").map(([, payload]) => payload);

beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.stubEnv(CAPABILITY_KEY, "interpretation");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("integrationContracts = interpretation", () => {
  it("F8 end to end: the contract and the dossier follow the chosen sibling", async () => {
    vi.stubEnv(CONTRACTS_KEY, "interpretation");
    const base = await resolve(f8());
    expect(authProviders(base)).toEqual(["supabase:chosen"]);
    expect(base.dossierIntegrationDecisions?.map(({ dossierId }) => dossierId)).toEqual(["supabase-auth"]);
    expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).toContain("supabase-auth");
    expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).not.toContain("clerk-auth");
  });

  it("end to end: the customer's no stops the model's provider in the contract and the dossier (Codex P2 on #2073)", async () => {
    vi.stubEnv(CONTRACTS_KEY, "interpretation");
    const prompt = "Build login, but do not use Clerk";
    const previousFilePaths = filesOf();
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "followUp", lifecycleStage: "integrations",
      previousFilePaths, previousFilesCount: previousFilePaths.length, existingRoutePaths: ["/"],
      interpretationCandidate: {
        source: "intent",
        value: answer({ requested: [claim("auth", "Build login", { provider: "clerk-auth" })] }),
      },
    });
    expect(base.interpretationDecision?.providers).toEqual({ auth: "clerk-auth" });
    expect(authProviders(base)).toEqual(["-:unresolved"]);
    expect(base.dossierSelection?.selected.map(({ entry }) => entry.id) ?? []).not.toContain("clerk-auth");
    expect(base.preGenerationContracts.contracts.envVars.some(({ key }) => key.includes("CLERK"))).toBe(false);
  });

  it("keeps today's contracts on keyword, and shadow logs only the difference", async () => {
    const keyword = await resolve(f8());
    expect(authProviders(keyword)).not.toEqual(["supabase:chosen"]);

    vi.stubEnv(CONTRACTS_KEY, "shadow");
    const shadow = await resolve(f8());
    expect(authProviders(shadow)).toEqual(authProviders(keyword));
    expect(shadow.preGenerationContracts).toEqual(keyword.preGenerationContracts);
    expect(shadow.dossierSelection?.selected.map(({ entry }) => entry.id))
      .toEqual(keyword.dossierSelection?.selected.map(({ entry }) => entry.id));
    const [diff] = diffLogs().filter((payload) => (payload as { point: string }).point === "integrationContracts");
    expect(diff).toMatchObject({ point: "integrationContracts", source: "intent" });
    expect((diff as { interpretationOnly: string[] }).interpretationOnly).toContain("auth:supabase");
  });

  it.each([
    ["portal words", { originalCustomerPrompt: "Länka till vår portal på en annan sajt från menyn.", generationMode: "init" as const }],
    ["a provider no", { originalCustomerPrompt: "Build login, but do not use Clerk", generationMode: "init" as const }],
    ["checkout words in the brief", {
      originalCustomerPrompt: "En enkel sajt för vår butik.", generationMode: "init" as const,
      brief: { mustHave: ["Stripe checkout för onlinebetalning"], oneSentencePitch: "Spara kunddata i en portal" },
    }],
  ])("shadow keeps every contract field of keyword: %s", async (_name, input) => {
    const turn = (): Partial<OrchestrationInput> => ({
      ...input,
      interpretationCandidate: { source: "brief", value: answer({ dataMode: "persisted" }) },
    });
    vi.stubEnv(CONTRACTS_KEY, "keyword");
    const keyword = await resolve(turn());
    vi.stubEnv(CONTRACTS_KEY, "shadow");
    const shadow = await resolve(turn());
    expect(shadow.preGenerationContracts).toEqual(keyword.preGenerationContracts);
  });

  it("stays on today's path without a decision (capabilityDetection keyword)", async () => {
    vi.stubEnv(CAPABILITY_KEY, "keyword");
    vi.stubEnv(CONTRACTS_KEY, "interpretation");
    const base = await resolve(f8());
    expect(base.interpretationDecision).toBeUndefined();
    expect(authProviders(base)).not.toEqual(["supabase:chosen"]);
  });

  it("gives no database from portal words, and a database default with a grounded database claim", async () => {
    vi.stubEnv(CONTRACTS_KEY, "interpretation");
    const portal = "Länka till vår portal på en annan sajt från menyn.";
    const linked = await resolve({
      originalCustomerPrompt: portal, generationMode: "init",
      interpretationCandidate: { source: "brief", value: answer({ dataMode: "persisted" }) },
    });
    expect(linked.interpretationDecision).toMatchObject({ dataMode: null, dropped: ["data-mode:ungrounded"] });
    expect(linked.preGenerationContracts.contracts.dataMode).toBe("none");
    expect(linked.preGenerationContracts.contracts.integrations).toEqual([]);

    const order = "Spara alla bokningar i en databas.";
    const stored = await resolve({
      originalCustomerPrompt: order, generationMode: "init",
      interpretationCandidate: {
        source: "brief",
        value: answer({ requested: [claim("database", "Spara alla bokningar i en databas")], dataMode: "persisted" }),
      },
    });
    expect(stored.preGenerationContracts.contracts.dataMode).toBe("persisted");
    expect(stored.preGenerationContracts.contracts.integrations.map(({ providerKey }) => providerKey)).toContain("postgres");
  });

  it("keeps persisted on a neutral follow-up for a site that has a database (mergvakt finding 5)", async () => {
    const prompt = "Gör rubriken större.";
    const previousFilePaths = filesOf("postgres-drizzle");
    const turn = (): Partial<OrchestrationInput> => ({
      originalCustomerPrompt: prompt, generationMode: "followUp", lifecycleStage: "integrations",
      brief: { mustHave: ["Bokningar sparas i en databas"], oneSentencePitch: "Frisör med onlinebokning" },
      previousFilePaths, previousFilesCount: previousFilePaths.length, existingRoutePaths: ["/"],
      followUpContract: {
        baseVersionId: null, snapshotBrief: null, scaffoldId: null, variantId: null,
        routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
        capabilities: ["database"], removedCapabilities: [], qualityTarget: null, previewSessionId: null,
        inheritedProviderContracts: [{
          kind: "database", providerKey: "postgres", dossierCapability: "database", selectionSource: "explicit",
          provider: "Postgres", name: "Postgres", reason: "", status: "chosen", envVars: [],
        }],
      },
      interpretationCandidate: { source: "intent", value: answer({}) },
    });
    vi.stubEnv(CAPABILITY_KEY, "keyword");
    vi.stubEnv(CONTRACTS_KEY, "keyword");
    const keyword = await resolve(turn());
    vi.stubEnv(CAPABILITY_KEY, "interpretation");
    vi.stubEnv(CONTRACTS_KEY, "interpretation");
    const interpreted = await resolve(turn());
    expect(keyword.preGenerationContracts.contracts.dataMode).toBe("persisted");
    expect(interpreted.preGenerationContracts.contracts.dataMode).toBe("persisted");
  });
});

describe("auditCapabilities = interpretation (decision side)", () => {
  it("turns the analysis seeds into suggestions and selects none of them", async () => {
    const base = await resolve({
      originalCustomerPrompt: "Bygg en förbättrad sajt för exempel.se", generationMode: "init",
      interpretationSuggestions: ["contact-form", "booking", "gallery-lightbox", "map-display"],
    });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: [] });
    // Only suggestable ids, at most two (D6); contact-form is not suggestable.
    expect(base.interpretationDecision?.suggestions).toEqual(["booking", "gallery-lightbox"]);
    expect(base.dossierRequestedCapabilities).toEqual([]);
  });
});
