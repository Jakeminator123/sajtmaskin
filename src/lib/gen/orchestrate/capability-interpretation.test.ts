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
import { skipsCustomerInterpretation, type CustomerInterpretationTurn } from "./interpretation";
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

  // Contracts read the interpretation only on `integrationContracts =
  // interpretation` (contract-interpretation.test.ts); the dossier selection
  // pins the new sibling and never the vetoed one either way.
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

describe("clicks win (§5.5)", () => {
  // Finding F2 on #2068: the model's provider pinned after the click and won.
  it("F2: a clicked sibling beats the model's provider", async () => {
    const prompt = "En medlemssida för vår klätterklubb där medlemmar loggar in.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      initBuildChoices: { dossierIds: ["supabase-auth"] },
      ...candidate(answer({ requested: [claim("auth", "medlemmar loggar in", { provider: "clerk-auth" })] }), "brief"),
    });
    expect(base.interpretationDecision).toMatchObject({ add: ["auth"], providers: { auth: "supabase-auth" } });
    // A first build defers the integration; the deferred sibling is the clicked one.
    expect(base.mutedDossierIds).toEqual(["supabase-auth"]);
  });

  it("F2: a clicked sibling is not lost to the model's provider veto", async () => {
    const prompt = "En medlemssida för vår klätterklubb där medlemmar loggar in.";
    const base = await resolve({
      originalCustomerPrompt: prompt, generationMode: "init",
      initBuildChoices: { dossierIds: ["supabase-auth"] },
      ...candidate(answer({
        requested: [claim("auth", "medlemmar loggar in")],
        excluded: [claim("supabase-auth", "medlemssida för vår klätterklubb")],
      }), "brief"),
    });
    expect(base.interpretationDecision).toMatchObject({ providers: { auth: "supabase-auth" }, vetoedProviders: [] });
    expect(base.mutedDossierIds).toEqual(["supabase-auth"]);
  });
});

describe("an exclusion of a provider needs a quote (§5.5)", () => {
  // Finding F3 on #2068: a provider veto skipped the grounding check.
  it("F3: an ungrounded provider veto keeps the site's provider and is logged", async () => {
    const prompt = "Gör startsidan ljusare.";
    const base = await resolve({
      ...followUp(prompt, "clerk-auth"),
      ...candidate(answer({ excluded: [claim("clerk-auth", "byt bort Clerk")] })),
    });
    expect(base.interpretationDecision).toMatchObject({ vetoedProviders: [], remove: [] });
    expect(base.interpretationDecision?.dropped).toContain("auth:ungrounded_provider_veto");
    expect(base.removedCapabilities).not.toContain("auth");
    // The reason reaches the decision log (finding 3 on #2068, 51a151697).
    expect(decisionLogs()).toEqual([expect.objectContaining({ dropped: expect.arrayContaining(["auth:ungrounded_provider_veto"]) })]);
  });
});

describe("safe default without an interpretation (§5.6, D2, F14)", () => {
  it("adds nothing on a follow-up and removes nothing", async () => {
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

// D2: the safe default reaches the customer and the build keeps why.
describe("the safe default's reason (D2)", () => {
  const intentLogs = () => info.mock.calls.filter(([message]) => message === "[orchestrate] capability_intent").map(([, payload]) => payload);
  const failed = (failure: "timeout" | "error" | "unparsed", value: unknown = null) =>
    ({ interpretationCandidate: { value, source: "intent" as const, failure } });

  it.each(["timeout", "error", "unparsed"] as const)("keeps a reported %s", async (failure) => {
    const base = await resolve({ ...followUp("Lägg till en karta."), ...failed(failure) });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: [] });
    expect(base.interpretationFallback).toEqual({ reason: failure });
    expect(intentLogs()).toEqual([expect.objectContaining({ intent: "safe-default", fallbackReason: failure })]);
  });

  it("the call's failure wins over an earlier unreadable candidate", async () => {
    const base = await resolve({ ...followUp("Lägg till en karta."), ...failed("timeout", { nonsense: true }) });
    expect(base.interpretationFallback).toEqual({ reason: "timeout" });
  });

  it("an unreadable answer without a reported failure is unparsed, no answer at all is an error", async () => {
    const unreadable = await resolve({ ...followUp("Lägg till en karta."), ...candidate({ nonsense: true }) });
    expect(unreadable.interpretationFallback).toEqual({ reason: "unparsed" });
    const silent = await resolve({ ...followUp("Lägg till en karta.") });
    expect(silent.interpretationFallback).toEqual({ reason: "error" });
  });

  it("a first build with clicks still gets the reason", async () => {
    const base = await resolve({
      originalCustomerPrompt: "En sajt för vår yogastudio med bokning.", generationMode: "init",
      initBuildChoices: { dossierIds: ["embla-carousel"] }, ...failed("timeout"),
    });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: ["carousel"] });
    expect(base.interpretationFallback).toEqual({ reason: "timeout" });
  });

  it("a working interpretation carries no reason, even after a failed second call", async () => {
    const prompt = "Lägg till en karta.";
    const base = await resolve({
      ...followUp(prompt),
      interpretationCandidate: {
        value: answer({ requested: [claim("map-display", "Lägg till en karta")] }), source: "brief", failure: "timeout",
      },
    });
    expect(base.interpretationDecision).toMatchObject({ source: "brief", add: ["map-display"] });
    expect(base.interpretationFallback).toBeUndefined();
    expect(intentLogs()).toEqual([expect.not.objectContaining({ fallbackReason: expect.anything() })]);
  });

  it("an exempt turn gets no reason", async () => {
    const base = await resolve({ ...followUp("Lägg till en karta."), interpretationExempt: true, ...failed("timeout") });
    expect(base.interpretationFallback).toBeUndefined();
  });

  it("keyword and shadow give the same result as without a failure, and no reason", async () => {
    const strip = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) =>
      key === "interpretationCandidate" ? undefined : v));
    for (const mode of ["keyword", "shadow"]) {
      vi.stubEnv(ENV_KEY, mode);
      info.mockClear();
      const plain = await resolve({ ...followUp("Lägg till en karta och bokning.", "calcom-booking") });
      const plainLogs = intentLogs();
      info.mockClear();
      const withFailure = await resolve({ ...followUp("Lägg till en karta och bokning.", "calcom-booking"), ...failed("timeout") });
      expect(withFailure.interpretationFallback).toBeUndefined();
      expect(strip(withFailure)).toEqual(strip(plain));
      expect(intentLogs()).toEqual(plainLogs);
    }
  });
});

// Finding F1 on #2068: a turn that skips the customer interpretation on purpose
// (approved plan, plan continuation, preserved payload, hero, Byggblock, site
// analysis) is exempt and keeps today's capabilities; D2 is for a failed one.
const SKIPPED_TURNS: [string, CustomerInterpretationTurn][] = [
  ["approved plan (technical prompt)", { technical: true }],
  ["preserved payload without the customer's order", { preservePayload: true }],
  ["plan continuation without the customer's order", { planContinuation: true }],
  ["confirmed hero order", { confirmedHeroOrder: true }],
  ["accepted Byggblock", { acceptedRegistryBlock: true }],
  ["Byggblock reference instructions", { registryReferenceInstructions: true }],
  ["site analysis", { siteAnalysis: true }],
];

describe("turns that skip the interpretation (F1)", () => {
  it.each(SKIPPED_TURNS)("%s skips it", (_name, turn) => {
    expect(skipsCustomerInterpretation(turn)).toBe(true);
  });

  it("the customer's own order next to a rewritten prompt is interpreted", () => {
    expect(skipsCustomerInterpretation({})).toBe(false);
    expect(skipsCustomerInterpretation({ preservePayload: true, explicitOriginal: true })).toBe(false);
    expect(skipsCustomerInterpretation({ planContinuation: true, explicitOriginal: true })).toBe(false);
  });

  // The plan's brief and the caller's ids carry the functions of an approved plan.
  const planTurn = (turn: CustomerInterpretationTurn): Partial<OrchestrationInput> => ({
    originalCustomerPrompt: "Bygg den godkända planen för frisörsalongen.", generationMode: "init",
    brief: { requestedCapabilities: ["booking"] },
    requestedDossierCapabilities: ["booking", "carousel"],
    interpretationExempt: skipsCustomerInterpretation(turn),
  });

  it.each(SKIPPED_TURNS)("%s: keyword and interpretation give the same capabilities", async (_name, turn) => {
    vi.stubEnv(ENV_KEY, "keyword");
    const keyword = await resolve(planTurn(turn));
    vi.stubEnv(ENV_KEY, "interpretation");
    const interpreted = await resolve(planTurn(turn));
    expect(interpreted.interpretationDecision).toBeUndefined();
    expect(interpreted.dossierRequestedCapabilities).toEqual(keyword.dossierRequestedCapabilities);
    expect(interpreted.dossierRequestedCapabilities).toContain("booking");
    expect(interpreted.removedCapabilities).toEqual(keyword.removedCapabilities);
  });

  it("without the exemption the same turn would lose the plan's functions", async () => {
    const base = await resolve({ ...planTurn({}), interpretationExempt: false });
    expect(base.interpretationDecision).toMatchObject({ source: "fallback" });
    expect(base.dossierRequestedCapabilities).not.toContain("booking");
  });
});

describe("the switch", () => {
  it("keeps today's path for an exempt turn", async () => {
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
