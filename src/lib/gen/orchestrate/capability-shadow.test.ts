/**
 * PR-3 (plan docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord): the
 * capabilityDetection shadow in resolveOrchestrationBase. `keyword` behaves
 * exactly as before; `shadow` keeps today's selection and only logs ids.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";
import type { CustomerIntent } from "@/lib/builder/customer-intent";
import { loggableInterpretationIds, logCapabilityInterpretationShadow } from "./interpretation";
import { resolveOrchestrationBase } from "./resolve-base";
import type { OrchestrationInput } from "./types";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const ENV_KEY = matchStrategyEnvKey("capabilityDetection");
const BOOKING_FILE = "components/booking-calendar.tsx";

const resolve = (input: Partial<OrchestrationInput>) =>
  resolveOrchestrationBase({ prompt: input.originalCustomerPrompt ?? "", buildIntent: "website", scaffoldMode: "off", ...input },
    { includeRemoteUiRecipes: false });

/** The parts of the base the capability decision drives. */
const selection = (base: Awaited<ReturnType<typeof resolve>>) => ({
  dossiers: base.dossierSelection?.selected.map(({ entry }) => entry.id).sort() ?? null,
  requested: base.dossierRequestedCapabilities,
  removed: base.removedCapabilities ?? null,
  fileEvidence: base.fileEvidenceCapabilities ?? null,
  capabilities: base.capabilities,
  routes: base.routePlan.routes.map(({ path }) => path),
  contracts: base.preGenerationContracts.contracts,
  customerIntent: base.customerIntent ?? null,
  buildSpec: base.buildSpec,
});

const followUpOrder = "Ändra bokningsformuläret så att man väljer frisör. Lägg till en karta till salongen.";
const followUpIntent: CustomerIntent = {
  subject: null,
  requested: [{ capability: "booking", description: "Let visitors pick a hairdresser", evidence: "Ändra bokningsformuläret så att man väljer frisör" }],
  excluded: [], preserve: [], references: [],
};
// Raw model answer: the map line quotes text the customer never wrote, so
// today's reader would drop the whole answer; the validator drops one line.
const rawCandidate = {
  ...followUpIntent,
  requested: [
    { ...followUpIntent.requested[0], operation: "modify", provider: null, reason: "Bokningen finns redan." },
    { capability: "map-display", operation: "add", provider: null, reason: "Visa vägen.", description: "Map", evidence: "karta med vägbeskrivning" },
  ],
  suggestions: [], turn: null, dataMode: null,
};

const cases: { name: string; input: Partial<OrchestrationInput> }[] = [
  {
    name: "follow-up that edits the existing booking",
    input: {
      originalCustomerPrompt: followUpOrder, generationMode: "followUp", previousFilesCount: 3,
      previousFilePaths: [BOOKING_FILE, "app/page.tsx"], existingRoutePaths: ["/"],
      customerIntent: followUpIntent,
    },
  },
  {
    name: "first build with an exclusion",
    input: {
      originalCustomerPrompt: "En studio som gör ljud till film och spel. Skapa inget formulär.",
      generationMode: "init",
      customerIntent: {
        subject: { description: "Audio studio", evidence: "En studio som gör ljud till film och spel" },
        requested: [], preserve: [], references: [],
        excluded: [{ capability: "contact-form", description: "No form", evidence: "Skapa inget formulär" }],
      },
    },
  },
];

let info: MockInstance<typeof console.info>;
const diffLogs = () => info.mock.calls.filter(([message]) => message === "[interpretation] diff").map(([, payload]) => payload);

beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("capabilityDetection: keyword is unchanged", () => {
  it.each(cases)("$name: same selection with or without a candidate, and no diff log", async ({ input }) => {
    const before = selection(await resolve(input));
    const withCandidate = selection(await resolve({ ...input, interpretationCandidate: { value: rawCandidate, source: "intent" } }));
    expect(withCandidate).toEqual(before);
    expect(diffLogs()).toEqual([]);
  });

  it("logs no diff on interpretation, where the decision line replaces it", async () => {
    vi.stubEnv(ENV_KEY, "interpretation");
    await resolve(cases[0]!.input);
    expect(diffLogs()).toEqual([]);
  });
});

describe("capabilityDetection: shadow keeps today's selection and logs ids only", () => {
  it.each(cases)("$name: the selection equals keyword", async ({ input }) => {
    const keyword = selection(await resolve(input));
    vi.stubEnv(ENV_KEY, "shadow");
    expect(selection(await resolve({ ...input, interpretationCandidate: { value: rawCandidate, source: "intent" } }))).toEqual(keyword);
    expect(diffLogs()).toHaveLength(1);
  });

  it("grades the raw follow-up answer per claim with the version's files", async () => {
    vi.stubEnv(ENV_KEY, "shadow");
    await resolve({ ...cases[0]!.input, interpretationCandidate: { value: rawCandidate, source: "intent" } });
    const [diff] = diffLogs();
    expect(diff).toMatchObject({
      point: "capabilityDetection",
      source: "intent",
      dropped: ["map-display:ungrounded"],
    });
    expect(diff?.agreed).toContain("booking");
  });

  it("falls back to the grounded intent when no raw answer was threaded", async () => {
    vi.stubEnv(ENV_KEY, "shadow");
    await resolve(cases[1]!.input);
    expect(diffLogs()[0]).toMatchObject({ source: "intent", interpretationOnly: [], dropped: [] });
  });
});

describe("the shadow log never carries customer text", () => {
  const secret = "Ring Lasse på 070-123 45 67 eller lasse@example.com";
  const hostile = {
    subject: { description: secret, evidence: secret },
    requested: [
      { capability: secret, operation: "add", provider: "lasse@example.com", reason: secret, description: secret, evidence: secret },
      { capability: "contact-form", operation: "add", provider: secret, reason: secret, description: secret, evidence: secret },
    ],
    excluded: [{ capability: "lasse", description: secret, evidence: secret }],
    preserve: [], references: [],
    suggestions: [{ capability: secret, reason: secret }],
    turn: null, dataMode: null,
  };

  it("drops model strings that are not catalog ids before logging", () => {
    const log = vi.fn();
    const diff = logCapabilityInterpretationShadow({
      candidate: { value: hostile, source: "intent" },
      originalCustomerPrompt: secret,
      presentCapabilities: [],
      clickedCapabilities: [],
      keyword: ["contact-form", secret, "lasse@example.com", "booking:ungrounded"],
    }, { mode: () => "shadow", log });
    expect(log).toHaveBeenCalledOnce();
    const line = JSON.stringify(log.mock.calls[0]);
    for (const fragment of ["Lasse", "lasse", "070", "example.com", "Ring"]) expect(line).not.toContain(fragment);
    expect(diff).toMatchObject({ keywordOnly: ["contact-form"], interpretationOnly: [], dropped: ["contact-form:provider_mismatch", "unknown:unknown_id"] });
  });

  it("keeps only catalog ids, and reasons only where asked", () => {
    expect(loggableInterpretationIds(["booking", "visual-3d", "Boka tid", "booking:ungrounded", "x-y-z"])).toEqual(["booking", "visual-3d"]);
    expect(loggableInterpretationIds(["booking:ungrounded", "unknown:unknown_id", "*:unparsed", "booking", "Lasse:ungrounded"], { withReason: true }))
      .toEqual(["booking:ungrounded", "unknown:unknown_id", "*:unparsed"]);
  });

  it("keeps the validator's data-mode reason, never a bare data-mode (mergvakt finding 3 on #2073)", () => {
    expect(loggableInterpretationIds(["data-mode:ungrounded", "data-mode"], { withReason: true })).toEqual(["data-mode:ungrounded"]);
    expect(loggableInterpretationIds(["data-mode", "data-mode:ungrounded"])).toEqual([]);
  });

  it("logs nothing outside shadow and survives a validator failure", () => {
    const log = vi.fn();
    expect(logCapabilityInterpretationShadow({
      candidate: null, originalCustomerPrompt: "x", presentCapabilities: [], clickedCapabilities: [], keyword: [],
    }, { mode: () => "keyword", log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const throwing = { [Symbol.iterator]: () => { throw new Error(secret); } } as Iterable<string>;
    expect(logCapabilityInterpretationShadow({
      candidate: null, originalCustomerPrompt: "x", presentCapabilities: [], clickedCapabilities: throwing, keyword: throwing,
    }, { mode: () => "shadow", log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Lasse");
  });
});
