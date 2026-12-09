import { afterEach, describe, expect, it, vi } from "vitest";

const generateObjectMock = vi.hoisted(() => vi.fn());

async function loadModule() {
  vi.resetModules();
  generateObjectMock.mockReset();
  vi.doMock("ai", () => ({ generateObject: generateObjectMock }));
  vi.doMock("./direct-model", () => ({
    createDirectModel: () => ({ provider: "mock-model" }),
    getTemperatureConfig: () => ({}),
  }));
  vi.doMock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));
  vi.doMock("@/lib/utils/debug", () => ({ debugLog: () => undefined, errorLog: () => undefined }));
  vi.doMock("@/lib/logging/dev-log", () => ({ devLogAppend: () => undefined }));
  return import("./site-brief-generation");
}

afterEach(() => {
  vi.resetModules();
});

const MINIMAL_BRIEF = { projectTitle: "Ateljé", brandName: "Ateljé", oneSentencePitch: "Keramik i Lund.", pages: [] };
const STARTER = { scaffoldId: "portfolio", variantId: null, reason: "Verken ska synas först." };

describe("brief starter (tolkningsplanen PR-7)", () => {
  it("adds `starter` to the same call's schema and the catalog to its system prompt when asked", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({ object: { ...MINIMAL_BRIEF, starter: STARTER }, usage: {} });

    const result = await generateSiteBriefObject({
      prompt: "En sajt för min keramikateljé",
      normalizedModel: "openai/gpt-6.2-sol",
      imageGenerations: false,
      requestStarter: true,
    });

    expect(generateObjectMock).toHaveBeenCalledOnce();
    const call = generateObjectMock.mock.calls[0][0];
    expect(Object.keys(call.schema.shape)).toContain("starter");
    expect(call.system).toContain("STARTER CATALOG");
    expect(result.brief.starter).toEqual(STARTER);
  });

  it("keeps today's schema and prompt unchanged without the request", async () => {
    const { generateSiteBriefObject, siteBriefOutputSchema, expandingSiteBriefOutputSchema } = await loadModule();
    generateObjectMock.mockResolvedValue({ object: MINIMAL_BRIEF, usage: {} });

    await generateSiteBriefObject({
      prompt: "En sajt för min keramikateljé",
      normalizedModel: "openai/gpt-6.2-sol",
      imageGenerations: false,
    });

    const call = generateObjectMock.mock.calls[0][0];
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
