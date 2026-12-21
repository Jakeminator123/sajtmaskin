// @vitest-environment node
import { register } from "tsx/cjs/api";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const streamTextMock = vi.fn();
const getOpenAIModelMock = vi.fn();
const createCodeGenSSEStreamMock = vi.fn();

async function loadEngineModule() {
  vi.resetModules();
  streamTextMock.mockReset();
  getOpenAIModelMock.mockReset();
  createCodeGenSSEStreamMock.mockReset();

  getOpenAIModelMock.mockReturnValue({ provider: "mock-model" });
  streamTextMock.mockReturnValue({
    fullStream: (async function* () {})(),
    usage: Promise.resolve({ inputTokens: 0, outputTokens: 0 }),
  });
  createCodeGenSSEStreamMock.mockReturnValue({} as ReadableStream<Uint8Array>);

  vi.doMock("ai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ai")>();
    return {
      ...actual,
      streamText: streamTextMock,
      stepCountIs: actual.stepCountIs,
    };
  });
  vi.doMock("./models", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./models")>();
    return {
      ...actual,
      DEFAULT_MODEL: "gpt-5.4",
      getOpenAIModel: getOpenAIModelMock,
    };
  });
  vi.doMock("./request-metadata", () => ({
    buildUserPromptContent: (prompt: string) => prompt,
  }));
  vi.doMock("./stream/stream-format", () => ({
    createCodeGenSSEStream: createCodeGenSSEStreamMock,
  }));
  vi.doMock("./default-thinking", () => ({
    getDefaultThinkingEnabled: () => false,
  }));
  vi.doMock("./system-prompt-assert", () => ({
    assertSystemPromptShape: () => [],
    logAndMaybeThrowOnSystemPromptAssert: () => undefined,
  }));

  return import("./engine");
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe("generateCode providerOptions", () => {
  // These cases check the effort. Code generation's Fast tier from the manifest
  // is covered in src/lib/ai-models/workload-service-tier.test.ts.
  beforeEach(() => vi.stubEnv("OPENAI_SERVICE_TIER", "default"));

  it("markerar endast det oförändrade kodregelblocket för Anthropic-cachen", async () => {
    // Next loads the server's TypeScript core loader with a lazy CommonJS require.
    const unregister = register();
    onTestFinished(unregister);
    const { generateCode } = await loadEngineModule();
    const { composeEngineSystemPrompt, SYSTEM_PROMPT_SEPARATOR } = await import("./system-prompt/compose");
    const prompt = composeEngineSystemPrompt("Kundens privata sidval");
    const options = { prompt: "Bygg en sida", systemPrompt: prompt, model: "claude-opus-4.8" };
    generateCode(options);
    const core = prompt.slice(0, prompt.indexOf(SYSTEM_PROMPT_SEPARATOR));
    expect(streamTextMock.mock.calls[0][0].system).toEqual([
      { role: "system", content: core, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } },
      { role: "system", content: SYSTEM_PROMPT_SEPARATOR + "Kundens privata sidval" },
    ]);
    const custom = "Projektspecifik inledning\n" + prompt;
    generateCode({ ...options, systemPrompt: custom });
    expect(streamTextMock.mock.calls[1][0].system).toBe(custom);
    generateCode({ ...options, model: "gpt-6-astra" });
    expect(streamTextMock.mock.calls[2][0].system).toBe(prompt);
  });
  describe("Anthropic automatic cache in the tool loop", () => {
    const executable = { lookup: { description: "lookup", execute: async () => ({ ok: true }) } };

    it("marks the request when a tool can continue the loop, and keeps the core marker and other options", async () => {
      const unregister = register();
      onTestFinished(unregister);
      const { generateCode } = await loadEngineModule();
      const { composeEngineSystemPrompt } = await import("./system-prompt/compose");
      generateCode({
        prompt: "Bygg en sida",
        systemPrompt: composeEngineSystemPrompt("Kundens privata sidval"),
        model: "claude-opus-5.5",
        thinking: true,
        reasoningEffort: "xhigh",
        tools: executable as never,
      });
      const settings = streamTextMock.mock.calls[0][0];
      expect(settings.providerOptions).toEqual({
        anthropic: {
          thinking: { type: "adaptive" },
          effort: "xhigh",
          fallbacks: [{ model: "claude-opus-4-8" }],
          cacheControl: { type: "ephemeral" },
        },
      });
      expect(settings.system[0].providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
      expect(settings.system[1].providerOptions).toBeUndefined();
    });

    it.each([
      ["no tools", {}],
      ["tools that end the loop", { tools: { ask: { description: "ask" } } }],
      ["a one-step budget", { tools: executable, maxSteps: 1 }],
      ["the planner phase", { tools: executable, usagePhase: "planner" }],
    ])("leaves an Anthropic call on the shared core with %s without the request marker", async (_label, extra) => {
      const unregister = register();
      onTestFinished(unregister);
      const { generateCode } = await loadEngineModule();
      const { composeEngineSystemPrompt } = await import("./system-prompt/compose");
      const systemPrompt = composeEngineSystemPrompt("Kundens privata sidval");
      generateCode({ prompt: "Build this", systemPrompt, model: "claude-opus-5.5", ...extra } as never);
      const settings = streamTextMock.mock.calls[0][0];
      expect(settings.system[0].providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
      expect(settings.providerOptions.anthropic).not.toHaveProperty("cacheControl");
    });

    it("leaves a prompt without the shared core unmarked even in a tool loop", async () => {
      const { generateCode } = await loadEngineModule();
      generateCode({ prompt: "Build this", systemPrompt: "System", model: "claude-opus-5.5", tools: executable as never });
      expect(streamTextMock.mock.calls[0][0].providerOptions.anthropic).not.toHaveProperty("cacheControl");
    });

    it("leaves an Anthropic plan-mode run unmarked", async () => {
      const unregister = register();
      onTestFinished(unregister);
      await loadEngineModule();
      const { computePlanModePlannerPrompts, createPlanModePipelineStream } =
        await import("@/lib/own-engine/session/own-engine-plan-mode");
      createPlanModePipelineStream({
        optimizedMessage: "Planera en sajt för en frisörsalong",
        planSystemPrompt: computePlanModePlannerPrompts({ dynamicContext: "Kontext", resolvedScaffold: null }).planSystemPrompt,
        planModel: "claude-opus-5.5",
        plannerThinking: true,
        showReasoningSummary: false,
        plannerReasoningEffort: "high",
        abortSignal: new AbortController().signal,
      });
      const settings = streamTextMock.mock.calls[0][0];
      // The planner sends executable tools with a two-step budget.
      expect(Object.values(settings.tools).some((tool) => typeof (tool as { execute?: unknown }).execute === "function"))
        .toBe(true);
      expect(settings.providerOptions.anthropic).toMatchObject({ effort: "high" });
      expect(settings.providerOptions.anthropic).not.toHaveProperty("cacheControl");
    });

    it("never marks an OpenAI call", async () => {
      const { generateCode } = await loadEngineModule();
      generateCode({ prompt: "Build this", systemPrompt: "System", model: "gpt-6.2-sol", thinking: true, tools: executable as never });
      expect(JSON.stringify(streamTextMock.mock.calls[0][0].providerOptions)).not.toContain("cacheControl");
    });

    it("sends a byte-identical first system block whatever the dynamic context", async () => {
      const unregister = register();
      onTestFinished(unregister);
      const { generateCode } = await loadEngineModule();
      const { composeEngineSystemPrompt } = await import("./system-prompt/compose");
      for (const context of ["Frisörsalong i Lund", "Advokatbyrå i Malmö, tre sidor"]) {
        generateCode({
          prompt: "Bygg",
          systemPrompt: composeEngineSystemPrompt(context),
          model: "claude-fable-5.2",
          tools: executable as never,
        });
      }
      const [first, second] = streamTextMock.mock.calls.map(([settings]) => settings.system);
      expect(JSON.stringify(first[0])).toBe(JSON.stringify(second[0]));
      expect(first[1].content).not.toBe(second[1].content);
    });
  });

  it("passes adaptive Anthropic thinking options when thinking is enabled", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "claude-opus-4.8",
      thinking: true,
      reasoningEffort: "high",
    });

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      anthropic: {
        thinking: { type: "adaptive" },
        effort: "high",
      },
    });
  });

  it("sends xhigh as is to Opus 5.5 together with the Opus 4.8 refusal fallback", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "claude-opus-5.5",
      thinking: true,
      reasoningEffort: "xhigh",
    });

    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      anthropic: {
        thinking: { type: "adaptive" },
        effort: "xhigh",
        fallbacks: [{ model: "claude-opus-4-8" }],
      },
    });
    expect(createCodeGenSSEStreamMock.mock.calls[0][1].usageMeta).toMatchObject({
      effectiveReasoningEffort: "xhigh",
      reasoningClampReason: null,
    });
  });

  it("passes OpenAI reasoning effort when thinking is enabled", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-5.4",
      thinking: true,
      reasoningEffort: "medium",
    });

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      openai: {
        reasoningEffort: "medium",
        reasoningSummary: "detailed",
      },
    });
  });

  it("passes GPT-5.6 high effort and pro reasoning mode", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-5.6-sol",
      thinking: true,
      reasoningEffort: "high",
      reasoningMode: "pro",
    });

    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      openai: {
        reasoningEffort: "high",
        reasoningSummary: "detailed",
        reasoningMode: "pro",
      },
    });
  });

  it("disables Anthropic thinking but keeps explicit effort when thinking is off", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "claude-opus-4.8",
      thinking: false,
      reasoningEffort: "medium",
    });

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      anthropic: {
        thinking: { type: "disabled" },
        effort: "medium",
      },
    });
  });

  it("runs registered OpenAI models at their lowest effort when thinking is disabled", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-6.2-sol",
      thinking: false,
    });
    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-6.1-terra",
      thinking: false,
    });

    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(streamTextMock.mock.calls[1][0].providerOptions).toEqual({
      openai: { reasoningEffort: "none" },
    });
  });

  it("aliases a retired model before clamping none and logging usage", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-5.3-codex",
      thinking: true,
      reasoningEffort: "none",
    });

    expect(getOpenAIModelMock).toHaveBeenCalledWith("gpt-6.2-sol");
    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningEffort: "low", reasoningSummary: "detailed" },
    });
    expect(createCodeGenSSEStreamMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ usageModelId: "gpt-6.2-sol" }),
    );
  });

  it("clamps an effort GPT-6.1 Sol does not accept when thinking is enabled", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-6.2-sol",
      thinking: true,
      reasoningEffort: "none",
    });

    expect(streamTextMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningEffort: "low", reasoningSummary: "detailed" },
    });
  });

  it("omits providerOptions for unregistered OpenAI models when thinking is disabled", async () => {
    const { generateCode } = await loadEngineModule();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      model: "gpt-5.4",
      thinking: false,
    });

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock.mock.calls[0][0].providerOptions).toBeUndefined();
  });

  it("reserves the final catalog-enabled step for the generated files", async () => {
    const { generateCode } = await loadEngineModule();
    generateCode({ prompt: "Build this", systemPrompt: "System", tools: { browseUiRecipes: {} } as never, maxSteps: 4 });
    const settings = streamTextMock.mock.calls[0][0];
    expect(settings.prepareStep({ stepNumber: 2 })).toEqual({});
    expect(settings.prepareStep({ stepNumber: 3 })).toEqual({ toolChoice: "none" });
  });

  it("maps the public maxSteps budget to stopWhen and keeps abortSignal", async () => {
    const { generateCode } = await loadEngineModule();
    const tools = { lookup: { description: "lookup" } };
    const abortController = new AbortController();

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      abortSignal: abortController.signal,
      tools: tools as never,
      maxSteps: 2,
    });

    const settings = streamTextMock.mock.calls[0][0];
    expect(settings.tools).toBe(tools);
    expect(settings.maxSteps).toBeUndefined();
    expect(settings.abortSignal).toBe(abortController.signal);
    expect(settings.stopWhen({ steps: [{}] })).toBe(false);
    expect(settings.stopWhen({ steps: [{}, {}] })).toBe(true);

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
      tools: tools as never,
    });
    const defaultStop = streamTextMock.mock.calls[1][0].stopWhen;
    expect(streamTextMock.mock.calls[1][0].maxSteps).toBeUndefined();
    expect(defaultStop({ steps: [{}, {}, {}] })).toBe(false);
    expect(defaultStop({ steps: [{}, {}, {}, {}] })).toBe(true);

    generateCode({
      prompt: "Build this",
      systemPrompt: "System",
    });
    expect(streamTextMock.mock.calls[2][0].stopWhen).toBeUndefined();
    expect(streamTextMock.mock.calls[2][0].maxSteps).toBeUndefined();
    expect(streamTextMock.mock.calls[2][0].abortSignal).toBeInstanceOf(AbortSignal);
  });
});

describe("generateCode reference pictures", () => {
  it("puts the campaign draft's picture into the user message the code model gets", async () => {
    await loadEngineModule();
    // The real vision formatting this time, with every other stub kept.
    vi.doMock("./request-metadata", async (importOriginal) => importOriginal<typeof import("./request-metadata")>());
    vi.resetModules();
    const { generateCode } = await import("./engine");
    const { CAMPAIGN_DRAFT_REFERENCE_PURPOSE } = await import("./request-metadata");
    const url = "data:image/jpeg;base64,RFJBRlQ=";

    generateCode({
      prompt: "Bygg sajten",
      systemPrompt: "System",
      model: "gpt-6-astra",
      referenceAttachments: [{ type: "image", url, filename: "draft-first-screen.jpg", mimeType: "image/jpeg", purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE }],
    });

    const messages = streamTextMock.mock.calls[0][0].messages as Array<{ role: string; content: unknown }>;
    const user = messages.at(-1);
    expect(user?.role).toBe("user");
    const parts = user?.content as Array<{ type: string; image?: unknown; text?: string }>;
    expect(parts.filter((part) => part.type === "image")).toHaveLength(1);
    expect(String(parts.find((part) => part.type === "image")?.image)).toContain("RFJBRlQ=");
    expect(parts.some((part) => part.type === "text" && part.text?.includes("The draft the company saw"))).toBe(true);
  });
});
