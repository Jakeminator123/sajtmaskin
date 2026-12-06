import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const generateObjectMock = vi.hoisted(() => vi.fn());
const createDirectModelMock = vi.hoisted(() => vi.fn());
const recordLlmUsageMock = vi.hoisted(() => vi.fn());

async function loadModule() {
  vi.resetModules();
  generateObjectMock.mockReset();
  createDirectModelMock.mockReset();
  recordLlmUsageMock.mockReset();
  createDirectModelMock.mockReturnValue({ provider: "mock-model" });
  vi.doMock("ai", () => ({ generateObject: generateObjectMock }));
  vi.doMock("./direct-model", () => ({
    createDirectModel: createDirectModelMock,
    getTemperatureConfig: () => ({}),
  }));
  vi.doMock("@/lib/observability/llm-usage", () => ({
    recordLlmUsage: recordLlmUsageMock,
  }));
  vi.doMock("@/lib/utils/debug", () => ({
    debugLog: () => undefined,
    errorLog: () => undefined,
  }));
  vi.doMock("@/lib/logging/dev-log", () => ({
    devLogAppend: () => undefined,
  }));
  return import("./site-brief-generation");
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

const MINIMAL_BRIEF = {
  projectTitle: "Kafé",
  brandName: "Kafé",
  oneSentencePitch: "Fika i Malmö.",
  pages: [],
};

describe("AI customer intent", () => {
  it("passes the original business and its outside references to the model without a preselected industry", async () => {
    const { generateSiteBriefObject } = await loadModule();
    const prompt = "Bygg en sajt för rörmokare Lasse. Länka till ett nyhetsmagasin.";
    generateObjectMock.mockResolvedValue({ object: { ...MINIMAL_BRIEF, domainProfile: "trades" }, usage: {} });
    const result = await generateSiteBriefObject({ prompt, normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false });
    const customerMessage = generateObjectMock.mock.calls[0][0].messages[0].content;
    expect(customerMessage).toContain(prompt);
    expect(customerMessage).not.toContain("Site type hint:");
    expect(result.brief.domainProfile).toBe("trades");
  });
  it("adds a grounded order to the existing structured brief without a second model call", async () => {
    const { generateSiteBriefObject, siteBriefOutputSchema } = await loadModule();
    const original = "En studio som gör ljud till film och spel. Skapa inget formulär.";
    const intent = {
      subject: { description: "Audio production studio", evidence: "studio som gör ljud till film och spel" },
      excluded: [{ capability: "contact-form", description: "No form", evidence: "Skapa inget formulär" }],
      preserve: [], requested: [], references: [],
    };
    generateObjectMock.mockResolvedValue({ object: { ...MINIMAL_BRIEF, customerIntent: intent }, usage: {} });

    const result = await generateSiteBriefObject({
      prompt: "Suggested site design includes a contact form",
      originalCustomerPrompt: original,
      normalizedModel: "openai/gpt-6.2-sol",
      imageGenerations: false,
    });
    expect(generateObjectMock).toHaveBeenCalledOnce();
    expect(generateObjectMock.mock.calls[0][0]).toMatchObject({
      schema: siteBriefOutputSchema,
      messages: [{ role: "user", content: expect.stringContaining(original) }],
    });
    expect(result.brief.customerIntent).toEqual(intent);
  });

  it("interprets an ordinary follow-up using only the original wording", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
    const { tryGenerateCustomerIntent } = await loadModule();
    const original = "Byt filtret till shadcn Tabs och bevara priserna.";
    const intent = {
      subject: null, excluded: [],
      requested: [{ capability: null, description: "Use Tabs for the filter", evidence: "Byt filtret till shadcn Tabs" }],
      preserve: [{ description: "Keep prices", evidence: "bevara priserna" }],
      references: [{ kind: "component", name: "Tabs", evidence: "shadcn Tabs" }],
    };
    generateObjectMock.mockResolvedValue({ object: intent, usage: {} });
    expect(await tryGenerateCustomerIntent({ originalCustomerPrompt: original, assistModelHint: "openai/gpt-6.2-sol" })).toEqual(intent);
    expect(generateObjectMock).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.stringContaining(original),
      maxRetries: 0,
    }));
  });
});

describe("generateSiteBriefObject reasoning", () => {
  it("requests canonical Sol high plus detailed summary and returns reasoning", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: MINIMAL_BRIEF,
      reasoning: "  Jag lägger hero och meny.  ",
      usage: {},
    });

    const result = await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "openai/gpt-6.1-sol",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expect(generateObjectMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high" },
    });
    expect(result.reasoningSummary).toBe("Jag lägger hero och meny.");
    expect(result.brief.reasoningSummary).toBe("Jag lägger hero och meny.");
    expect(result.provider).toBe("openai");
  });

  it.each(["openai/gpt-6.1-sol", "anthropic/claude-opus-4.8"])("retries a truncated full brief with bounded headroom on %s", async (normalizedModel) => {
    const { generateSiteBriefObject, siteBriefOutputSchema } = await loadModule();
    generateObjectMock.mockRejectedValueOnce({ finishReason: "length", usage: { outputTokens: 24_000 } })
      .mockResolvedValueOnce({ object: MINIMAL_BRIEF, usage: {} });
    const result = await generateSiteBriefObject({ prompt: "Ett kafé", normalizedModel, imageGenerations: false, maxTokens: 40_000 });
    expect(result.usedSimplified).toBe(false);
    expect(generateObjectMock.mock.calls.map(([call]) => [call.schema, call.maxOutputTokens]))
      .toEqual([[siteBriefOutputSchema, 24_000], [siteBriefOutputSchema, 40_000]]);
    expect(recordLlmUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      ok: false, meta: { schema: "full", outcome: "retried_full_with_more_tokens" },
    }));
  });

  it("honors an explicit low limit and accounts for a failed second attempt", async () => {
    const { generateSiteBriefObject, simplifiedBriefSchema } = await loadModule();
    generateObjectMock.mockRejectedValueOnce({ finishReason: "length" }).mockRejectedValueOnce(new Error("retry failed"));
    await expect(generateSiteBriefObject({ prompt: "Ett kafé", normalizedModel: "openai/gpt-6.2-sol",
      imageGenerations: false, maxTokens: 2_000 })).rejects.toThrow("retry failed");
    expect(generateObjectMock).toHaveBeenCalledTimes(2);
    expect(generateObjectMock.mock.calls[1][0]).toMatchObject({ schema: simplifiedBriefSchema, maxOutputTokens: 2_000 });
    expect(recordLlmUsageMock).toHaveBeenCalledTimes(2);
    expect(recordLlmUsageMock).toHaveBeenLastCalledWith(expect.objectContaining({
      ok: false, meta: { schema: "simplified", outcome: "gave_up" },
    }));
  });

  it("does not send OpenAI reasoning options to Anthropic", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: MINIMAL_BRIEF,
      usage: {},
    });

    const result = await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "anthropic/claude-opus-4.8",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    expect(generateObjectMock.mock.calls[0][0].providerOptions).toBeUndefined();
    expect(result.reasoningSummary).toBeNull();
    expect(result.brief.reasoningSummary).toBeUndefined();
    expect(result.provider).toBe("anthropic");
  });

  it("treats missing generateObject.reasoning as absent", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: MINIMAL_BRIEF,
      usage: {},
    });

    const result = await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "openai/gpt-5.6-sol",
      imageGenerations: false,
    });

    expect(result.reasoningSummary).toBeNull();
    expect(result.brief.oneSentencePitch).toBe("Fika i Malmö.");
  });
});

function expectSystemOptionWithoutSystemMessage(call: {
  system?: unknown;
  messages?: Array<{ role?: string }>;
}) {
  expect(typeof call.system).toBe("string");
  expect(String(call.system).length).toBeGreaterThan(40);
  expect(call.messages?.some((message) => message.role === "system")).toBe(false);
  expect(call.messages?.[0]?.role).toBe("user");
}

describe("generateSiteBriefObject system option", () => {
  it("sends the system prompt via system, not as a system-role message", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: MINIMAL_BRIEF,
      usage: {},
    });

    await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "openai/gpt-5.6-sol",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expectSystemOptionWithoutSystemMessage(generateObjectMock.mock.calls[0][0]);
  });

  it("keeps simplified fallback on the system option with explicit high and non-strict schema", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock
      .mockRejectedValueOnce(new Error("schema parse failed"))
      .mockResolvedValueOnce({
        object: MINIMAL_BRIEF,
        usage: {},
      });

    const result = await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "openai/gpt-6.1-sol",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    expect(result.usedSimplified).toBe(true);
    expect(generateObjectMock).toHaveBeenCalledTimes(2);
    expectSystemOptionWithoutSystemMessage(generateObjectMock.mock.calls[0][0]);
    expectSystemOptionWithoutSystemMessage(generateObjectMock.mock.calls[1][0]);
    expect(generateObjectMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high" },
    });
    expect(generateObjectMock.mock.calls[1][0].providerOptions).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", strictJsonSchema: false },
    });
    expect(String(generateObjectMock.mock.calls[1][0].system)).toContain(
      "Keep your response concise",
    );
  });

  it("uses the system option on the Anthropic path", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: MINIMAL_BRIEF,
      usage: {},
    });

    await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "anthropic/[REDACTED]",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expectSystemOptionWithoutSystemMessage(generateObjectMock.mock.calls[0][0]);
  });

  it("does not leave a system-role message in the brief generateObject owner", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "site-brief-generation.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/role:\s*["']system["']/);
    expect(source).toMatch(/system:\s*`\$\{BRIEF_SYSTEM_PROMPT\}/);
    expect(source).toMatch(/system:\s*`\$\{BRIEF_SIMPLIFIED_SYSTEM_PROMPT\}/);
  });
});
