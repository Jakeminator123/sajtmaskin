import { afterEach, describe, expect, it, vi } from "vitest";

const generateObjectMock = vi.hoisted(() => vi.fn());
const recordLlmUsageMock = vi.hoisted(() => vi.fn());

async function loadModule() {
  vi.resetModules();
  generateObjectMock.mockReset();
  vi.doMock("ai", () => ({ generateObject: generateObjectMock }));
  vi.doMock("./direct-model", () => ({
    createDirectModel: () => ({ provider: "mock-model" }),
    getTemperatureConfig: () => ({}),
  }));
  recordLlmUsageMock.mockReset();
  vi.doMock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: recordLlmUsageMock }));
  vi.doMock("@/lib/utils/debug", () => ({ debugLog: () => undefined, errorLog: () => undefined }));
  vi.doMock("@/lib/logging/dev-log", () => ({ devLogAppend: () => undefined }));
  return import("./site-brief-generation");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

const MINIMAL_BRIEF = { projectTitle: "Ateljé", brandName: "Ateljé", oneSentencePitch: "Keramik i Lund.", pages: [] };
const STARTER = { scaffoldId: "portfolio", variantId: null, reason: "Verken ska synas först." };
const INPUT = {
  prompt: "En sajt för min keramikateljé",
  normalizedModel: "openai/gpt-6.2-sol",
  imageGenerations: false,
};

const BYGGVAL = "- Build intent (user choice): website";
const HINTS = `${BYGGVAL}\n\nCompare these design directions…\n- variant:corporate-grid · Corporate grid (light)`;

type Call = { schema: { shape: Record<string, unknown> }; system: string; messages: unknown; maxOutputTokens: number };
const calls = () => generateObjectMock.mock.calls.map(([call]) => call as Call);
const isStarterOnly = (call: Call) => Object.keys(call.schema.shape).join() === "starter";

/** Answers the starter-only call with STARTER and every brief call with `brief`. */
function answer(brief: Record<string, unknown>) {
  generateObjectMock.mockImplementation(async (call: Call) =>
    isStarterOnly(call) ? { object: { starter: STARTER }, usage: {} } : { object: brief, usage: {} });
}

function setStarterModes(scaffold: string, variant: string) {
  vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", scaffold);
  vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", variant);
}

describe("brief starter (tolkningsplanen PR-7)", () => {
  it("in interpretation adds `starter` to the brief call's schema and the catalog to its system prompt", async () => {
    setStarterModes("interpretation", "keyword");
    const { generateSiteBriefObject } = await loadModule();
    answer({ ...MINIMAL_BRIEF, starter: STARTER });

    const result = await generateSiteBriefObject({ ...INPUT, requestStarter: true });

    expect(generateObjectMock).toHaveBeenCalledOnce();
    const [call] = calls();
    expect(Object.keys(call.schema.shape)).toContain("starter");
    expect(call.system).toContain("STARTER CATALOG");
    expect(result.brief.starter).toEqual(STARTER);
  });

  it("gives the same brief in shadow as in keyword for the same input; the starter comes from its own call", async () => {
    const { generateSiteBriefObject } = await loadModule();
    answer(MINIMAL_BRIEF);
    const keyword = await generateSiteBriefObject({ ...INPUT, variantHints: HINTS });
    const [keywordCall] = calls();

    setStarterModes("shadow", "shadow");
    answer(MINIMAL_BRIEF);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const shadow = await generateSiteBriefObject({
      ...INPUT, variantHints: HINTS, requestStarter: true, starterVariantHints: BYGGVAL,
    });

    const shadowBriefCall = calls().slice(1).find((call) => !isStarterOnly(call));
    const starterCall = calls().slice(1).find(isStarterOnly);
    // The brief call is byte-for-byte today's: same system prompt, messages, schema and cap.
    expect(shadowBriefCall?.system).toBe(keywordCall.system);
    expect(shadowBriefCall?.system).not.toContain("STARTER");
    expect(shadowBriefCall?.messages).toEqual(keywordCall.messages);
    expect(shadowBriefCall?.schema).toBe(keywordCall.schema);
    expect(shadowBriefCall?.maxOutputTokens).toBe(keywordCall.maxOutputTokens);
    // So is the brief, apart from the recorded starter.
    const { starter, ...shadowBrief } = shadow.brief;
    expect(shadowBrief).toEqual(keyword.brief);
    expect(starter).toEqual(STARTER);
    // The starter call sees the same order and Byggval, but not the keyword shortlist.
    const starterMessage = JSON.stringify(starterCall?.messages);
    expect(starterMessage).toContain("keramikateljé");
    expect(starterMessage).toContain("Build intent (user choice): website");
    expect(starterMessage).not.toContain("variant:corporate-grid");
    expect(JSON.stringify(keywordCall.messages)).toContain("variant:corporate-grid");
    expect(starterCall?.system).toContain("STARTER CATALOG");
    expect(starterCall?.system).not.toContain("visualDirection` coherent");
  });

  it("keeps the brief when the separate starter call fails, without a starter", async () => {
    setStarterModes("shadow", "shadow");
    const { generateSiteBriefObject } = await loadModule();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    generateObjectMock.mockImplementation(async (call: Call) => {
      if (isStarterOnly(call)) throw new Error("provider down");
      return { object: MINIMAL_BRIEF, usage: {} };
    });

    const result = await generateSiteBriefObject({ ...INPUT, requestStarter: true });

    expect(result.brief.starter).toBeUndefined();
    expect(result.brief.projectTitle).toBe("Ateljé");
  });

  it("journals the separate starter call once as our own cost, unknown when it reports no usage (F30)", async () => {
    setStarterModes("shadow", "shadow");
    const { generateSiteBriefObject } = await loadModule();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    answer(MINIMAL_BRIEF);

    await generateSiteBriefObject({ ...INPUT, requestStarter: true });

    const shadowRows = recordLlmUsageMock.mock.calls.map(([row]) => row).filter((row) => row.phase === "shadow");
    // `usage: {}`: no token counts, which the journal stores as unknown cost (llm-usage.ts).
    expect(shadowRows).toEqual([expect.objectContaining({
      workload: "brief_starter_shadow", model: "openai/gpt-6.2-sol", usage: {}, customerBillable: false,
    })]);
    expect(shadowRows[0]).not.toHaveProperty("ok");
  });

  it("keeps the starter and the brief when the starter's journal write throws (F30)", async () => {
    setStarterModes("shadow", "shadow");
    const { generateSiteBriefObject } = await loadModule();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    recordLlmUsageMock.mockImplementation((row: { phase: string }) => {
      if (row.phase === "shadow") throw new Error("journal down");
    });
    answer(MINIMAL_BRIEF);

    const result = await generateSiteBriefObject({ ...INPUT, requestStarter: true });

    expect(recordLlmUsageMock).toHaveBeenCalledWith(expect.objectContaining({ phase: "shadow" }));
    expect(result.brief.starter).toEqual(STARTER);
    expect(result.brief.projectTitle).toBe("Ateljé");
  });

  it("keeps today's schema and prompt unchanged without the request", async () => {
    const { generateSiteBriefObject, siteBriefOutputSchema, expandingSiteBriefOutputSchema } = await loadModule();
    answer(MINIMAL_BRIEF);

    await generateSiteBriefObject(INPUT);

    expect(generateObjectMock).toHaveBeenCalledOnce();
    const [call] = calls();
    expect([siteBriefOutputSchema, expandingSiteBriefOutputSchema]).toContain(call.schema);
    expect(call.system).not.toContain("STARTER");
  });

  it("gives a starter brief its own cache identity", async () => {
    const { briefStarterCacheExtras } = await loadModule();
    expect(briefStarterCacheExtras(false)).toEqual({});
    expect(briefStarterCacheExtras(undefined)).toEqual({});
    expect(briefStarterCacheExtras(true)).toEqual({ briefStarter: expect.any(String) });
  });
});
