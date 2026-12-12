import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    const { generateSiteBriefObject, expandingSiteBriefOutputSchema } = await loadModule();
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
    // Båda texterna är korta och öppna, så anropet ber även om antaganden.
    expect(generateObjectMock.mock.calls[0][0]).toMatchObject({
      schema: expandingSiteBriefOutputSchema,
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

describe("customer intent under matching.capabilityDetection (tolkningsplanen PR-3)", () => {
  const ORIGINAL = "Byt bokningsknappen till grön.";
  const ORDER = `ORIGINAL CUSTOMER ORDER:\n${JSON.stringify(ORIGINAL)}`;
  const BOOKING_FILE = "components/booking-calendar.tsx";
  const V2_ANSWER = {
    subject: null,
    excluded: [],
    preserve: [],
    references: [],
    requested: [{
      capability: "booking",
      description: "Green booking button",
      evidence: "bokningsknappen",
      operation: "modify",
      provider: null,
      reason: "Bokningen finns och får en grön knapp.",
    }],
    suggestions: [],
    turn: null,
    dataMode: null,
  };

  const V1_ANSWER = {
    subject: null, excluded: [], preserve: [], references: [],
    requested: [{ capability: "booking", description: "Green booking button", evidence: "bokningsknappen" }],
  };
  const USAGE = { inputTokens: 1_200, outputTokens: 150, totalTokens: 1_350 };

  /** Runs one order and returns the intent, the callback mock and the calls by schema. */
  async function run(mode: string, answers: { v1: () => unknown; v2: () => unknown },
    original = ORIGINAL, files: string[] | null = [BOOKING_FILE]) {
    const previousFilePaths = files ?? undefined;
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
    vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", mode);
    const { tryGenerateCustomerIntent } = await loadModule();
    const intentModule = await import("./customer-intent");
    generateObjectMock.mockImplementation(async (call: { schema: unknown }) => ({
      object: call.schema === intentModule.customerIntentV2OutputSchema ? answers.v2() : answers.v1(),
      usage: USAGE,
    }));
    const onInterpretation = vi.fn();
    const intent = await tryGenerateCustomerIntent({
      originalCustomerPrompt: original, assistModelHint: "openai/gpt-6.2-sol", previousFilePaths, onInterpretation,
    });
    const calls = generateObjectMock.mock.calls.map(([call]) => call);
    return {
      intent, onInterpretation, calls, intentModule,
      usageRows: recordLlmUsageMock.mock.calls.map(([row]) => row),
      v1: calls.filter((call) => call.schema === intentModule.customerIntentOutputSchema),
      v2: calls.filter((call) => call.schema === intentModule.customerIntentV2OutputSchema),
    };
  }

  it("makes one call with today's request on keyword, even with files and a callback", async () => {
    const { calls, v1, onInterpretation, intent, intentModule } = await run("", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    expect(calls).toHaveLength(1);
    expect(v1[0].system).toBe(intentModule.buildCustomerIntentGuidance());
    expect(v1[0].system).not.toContain("CAPABILITY RULES");
    expect(v1[0].prompt).toBe(ORDER);
    expect(v1[0].maxOutputTokens).toBe(2_500);
    expect(onInterpretation).not.toHaveBeenCalled();
    expect(intent).toEqual(intentModule.readCustomerIntentForPrompt(V1_ANSWER, ORIGINAL));
  });

  it("keeps the same v1 call in shadow and asks for v2 in a second call of its own", async () => {
    const keyword = await run("", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    const shadow = await run("shadow", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });

    expect(shadow.calls).toHaveLength(2);
    expect(shadow.v1).toHaveLength(1);
    // Each run loads the module anew, so compare everything but the per-run
    // schema instance (matched by identity above) and the abort signal.
    const { abortSignal: _keywordSignal, schema: _keywordSchema, ...keywordCall } = keyword.v1[0];
    const { abortSignal: _shadowSignal, schema: _shadowSchema, ...shadowV1Call } = shadow.v1[0];
    expect(shadowV1Call).toEqual(keywordCall);
    expect(shadow.intent).toEqual(keyword.intent);

    expect(shadow.v2[0].system).toContain("CAPABILITY RULES");
    expect(shadow.v2[0].prompt.startsWith(`${ORDER}\n\nSITE NOW`)).toBe(true);
    expect(shadow.v2[0].prompt).toContain("booking (calcom-booking)");
    expect(shadow.v2[0].abortSignal).not.toBe(shadow.v1[0].abortSignal);
    expect(shadow.onInterpretation).toHaveBeenCalledExactlyOnceWith(V2_ANSWER);
  });

  it.each([
    ["an invalid v2 answer", () => ({ requested: "not an array" })],
    ["a throwing v2 call", () => { throw new Error("Lasse 070-123 45 67"); }],
  ])("gives today's intent in shadow despite %s, and logs only the error name", async (_name, v2) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const keyword = await run("", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    const shadow = await run("shadow", { v1: () => V1_ANSWER, v2 });
    expect(shadow.intent).toEqual(keyword.intent);
    expect(shadow.intent).not.toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Lasse");
    warn.mockRestore();
  });

  it("does not turn a kept booking into an order on today's path in shadow", async () => {
    // S1(b): v2 puts `keep` in requested; today's path must read only the v1 answer.
    const original = "Behåll bokningen men byt rubriken.";
    const v1 = () => ({
      subject: null, excluded: [], requested: [], references: [],
      preserve: [{ description: "Keep the booking", evidence: "Behåll bokningen" }],
    });
    const v2 = () => ({
      subject: null, excluded: [], preserve: [], references: [], suggestions: [], turn: null, dataMode: null,
      requested: [{ capability: "booking", description: "Keep booking", evidence: "Behåll bokningen",
        operation: "keep", provider: null, reason: "Bokningen finns kvar." }],
    });
    const shadow = await run("shadow", { v1, v2 }, original);
    expect(shadow.intent?.requested).toEqual([]);
    expect(shadow.intent?.preserve).toHaveLength(1);
    expect(shadow.onInterpretation).toHaveBeenCalledOnce();
  });

  it("sends no SITE NOW block in the shadow call when no files are known", async () => {
    const shadow = await run("shadow", { v1: () => V1_ANSWER, v2: () => V2_ANSWER }, ORIGINAL, null);
    expect(shadow.v2[0].prompt).toBe(ORDER);
  });

  it("journals the shadow call once as our own cost, never billable, next to today's row (F30)", async () => {
    // Every llm_usage row that reaches the version is priced into the
    // customer's charge (buildGenerationQuote), so the shadow's row is marked
    // `customerBillable: false`: no version id and no claim key (llm-usage.ts).
    const TODAY_ROW = {
      phase: "brief", workload: "customer_intent", model: "openai/gpt-6.2-sol", usage: USAGE, durationMs: expect.any(Number),
    };
    const SHADOW_ROW = {
      phase: "shadow", workload: "customer_interpretation_shadow", model: "openai/gpt-6.2-sol", usage: USAGE,
      providerMetadata: undefined, durationMs: expect.any(Number), customerBillable: false,
    };
    const keyword = await run("", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    expect(keyword.usageRows).toEqual([TODAY_ROW]);

    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const shadow = await run("shadow", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    expect(shadow.v2).toHaveLength(1);
    expect(shadow.usageRows).toHaveLength(2);
    expect(shadow.usageRows).toEqual(expect.arrayContaining([TODAY_ROW, SHADOW_ROW]));
    const shadowLines = info.mock.calls.filter(([message]) => message === "[customer-intent] shadow usage (not billed)");
    expect(shadowLines).toEqual([["[customer-intent] shadow usage (not billed)", {
      model: "openai/gpt-6.2-sol", ...USAGE, durationMs: expect.any(Number),
    }]]);
    expect(JSON.stringify(shadowLines)).not.toContain("bokningsknappen");
    info.mockRestore();
  });

  it("journals a failed shadow call once, as a failure of unknown cost (F30)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const shadow = await run("shadow", { v1: () => V1_ANSWER, v2: () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); } });
    const shadowRows = shadow.usageRows.filter((row) => row.phase === "shadow");
    expect(shadowRows).toEqual([expect.objectContaining({
      workload: "customer_interpretation_shadow", ok: false, errorCode: "TimeoutError", usage: undefined, customerBillable: false,
    })]);
    expect(shadow.intent).not.toBeNull();
  });

  it("keeps today's intent and the shadow's candidate when the journal write throws (F30)", async () => {
    const keyword = await run("", { v1: () => V1_ANSWER, v2: () => V2_ANSWER });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
    vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", "shadow");
    const { tryGenerateCustomerIntent } = await loadModule();
    const intentModule = await import("./customer-intent");
    recordLlmUsageMock.mockImplementation((row: { phase: string }) => {
      if (row.phase === "shadow") throw new Error("journal down");
    });
    generateObjectMock.mockImplementation(async (call: { schema: unknown }) => ({
      object: call.schema === intentModule.customerIntentV2OutputSchema ? V2_ANSWER : V1_ANSWER, usage: USAGE,
    }));
    const onInterpretation = vi.fn();
    const intent = await tryGenerateCustomerIntent({
      originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol", previousFilePaths: [BOOKING_FILE], onInterpretation,
    });
    expect(recordLlmUsageMock).toHaveBeenCalledWith(expect.objectContaining({ phase: "shadow" }));
    expect(onInterpretation).toHaveBeenCalledExactlyOnceWith(V2_ANSWER);
    expect(intent).toEqual(keyword.intent);
  });

  describe("waiting for the shadow (S1-H)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function start(v2Answer: () => Promise<unknown>) {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
      vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", "shadow");
      const mod = await loadModule();
      const intentModule = await import("./customer-intent");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      generateObjectMock.mockImplementation((call: { schema: unknown }) =>
        call.schema === intentModule.customerIntentV2OutputSchema
          ? v2Answer()
          : Promise.resolve({ object: V1_ANSWER, usage: USAGE }));
      const onInterpretation = vi.fn();
      const state = { settled: false };
      const pending = mod.tryGenerateCustomerIntent({
        originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol", onInterpretation,
      }).then((intent) => {
        state.settled = true;
        return intent;
      });
      return { pending, state, onInterpretation, waitMs: mod.SHADOW_INTERPRETATION_WAIT_MS, intentModule };
    }

    it("waits for a shadow that answers within the limit and hands over its candidate", async () => {
      const { pending, state, onInterpretation } = await start(() =>
        new Promise((resolve) => setTimeout(() => resolve({ object: V2_ANSWER, usage: USAGE }), 3_000)));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(state.settled).toBe(true);
      await pending;
      expect(onInterpretation).toHaveBeenCalledExactlyOnceWith(V2_ANSWER);
    });

    it("stops waiting at the limit for a shadow that ignores abort, and a late answer gives no candidate", async () => {
      let answerLate: (value: unknown) => void = () => undefined;
      const { pending, state, onInterpretation, waitMs, intentModule } = await start(() =>
        new Promise((resolve) => { answerLate = resolve; }));
      expect(waitMs).toBe(8_500);
      await vi.advanceTimersByTimeAsync(waitMs - 100);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(state.settled).toBe(true);
      expect(await pending).toEqual(intentModule.readCustomerIntentForPrompt(V1_ANSWER, ORIGINAL));
      answerLate({ object: V2_ANSWER, usage: USAGE });
      await vi.advanceTimersByTimeAsync(0);
      expect(onInterpretation).not.toHaveBeenCalled();
    });
  });

  it("skips the shadow call when nobody receives the interpretation", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
    vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", "shadow");
    const { tryGenerateCustomerIntent } = await loadModule();
    generateObjectMock.mockResolvedValue({ object: V1_ANSWER, usage: {} });
    await tryGenerateCustomerIntent({ originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol" });
    expect(generateObjectMock).toHaveBeenCalledOnce();
  });

  // D2 (plan §5.6): why the safe default applies, reported only on `interpretation`.
  describe("the failure reason", () => {
    const named = (name: string) => Object.assign(new Error("Lasse 070-123 45 67"), { name });

    async function fail(mode: string, error: Error) {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
      vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", mode);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { tryGenerateCustomerIntent } = await loadModule();
      const intentModule = await import("./customer-intent");
      generateObjectMock.mockImplementation(async (call: { schema: unknown }) => {
        if (call.schema === intentModule.customerIntentV2OutputSchema) throw error;
        return { object: V1_ANSWER, usage: USAGE };
      });
      const onInterpretation = vi.fn();
      const onInterpretationFailure = vi.fn();
      const intent = await tryGenerateCustomerIntent({
        originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol", onInterpretation, onInterpretationFailure,
      });
      warn.mockRestore();
      return { intent, onInterpretation, onInterpretationFailure };
    }

    it.each([
      ["TimeoutError", "timeout"],
      ["AI_NoObjectGeneratedError", "unparsed"],
      ["AI_TypeValidationError", "unparsed"],
      ["AI_JSONParseError", "unparsed"],
      ["AI_APICallError", "error"],
      ["Error", "error"],
    ])("reports %s as %s on interpretation", async (name, reason) => {
      const { intent, onInterpretation, onInterpretationFailure } = await fail("interpretation", named(name));
      expect(intent).toBeNull();
      expect(onInterpretation).not.toHaveBeenCalled();
      expect(onInterpretationFailure).toHaveBeenCalledExactlyOnceWith(reason);
    });

    it("never reports on keyword or shadow, whatever the v2 call does", async () => {
      for (const mode of ["", "shadow"]) {
        const { intent, onInterpretationFailure } = await fail(mode, named("TimeoutError"));
        expect(intent).toEqual((await import("./customer-intent")).readCustomerIntentForPrompt(V1_ANSWER, ORIGINAL));
        expect(onInterpretationFailure).not.toHaveBeenCalled();
      }
    });

    it("does not report when the turn itself was aborted", async () => {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
      vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", "interpretation");
      const { tryGenerateCustomerIntent } = await loadModule();
      const controller = new AbortController();
      generateObjectMock.mockImplementation(async () => {
        controller.abort();
        throw named("AbortError");
      });
      const onInterpretationFailure = vi.fn();
      await tryGenerateCustomerIntent({
        originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol", signal: controller.signal, onInterpretationFailure,
      });
      expect(onInterpretationFailure).not.toHaveBeenCalled();
    });

    it("reports nothing when the interpretation answers", async () => {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key");
      vi.stubEnv("SAJTMASKIN_MATCH_CAPABILITY_DETECTION", "interpretation");
      const { tryGenerateCustomerIntent } = await loadModule();
      generateObjectMock.mockResolvedValue({ object: V2_ANSWER, usage: USAGE });
      const onInterpretation = vi.fn();
      const onInterpretationFailure = vi.fn();
      await tryGenerateCustomerIntent({
        originalCustomerPrompt: ORIGINAL, assistModelHint: "openai/gpt-6.2-sol", onInterpretation, onInterpretationFailure,
      });
      expect(onInterpretation).toHaveBeenCalledExactlyOnceWith(V2_ANSWER);
      expect(onInterpretationFailure).not.toHaveBeenCalled();
    });
  });
});

describe("generateSiteBriefObject expansion", () => {
  const assumptions = [{ area: "sections", text: "Vi lade till en del om vanliga rörjobb." }];
  // Över ordgränsen (cirka 80 ord, H09) och med egna sidor och sektioner.
  const DETAILED = "Bygg en sajt för Lasses rör i Västerås med startsida, tjänster, priser och kontakt. " +
    "Startsidan ska visa jourtelefon överst, tre vanliga jobb med fasta priser och ett kort stycke om Lasse. " +
    "Tjänstesidan ska ha egna avsnitt för badrumsrenovering, byte av blandare, stopp i avlopp och installation av värmepump, " +
    "vart och ett med en kort beskrivning, ungefärlig tidsåtgång och vad kunden själv behöver förbereda före besöket. " +
    "Prissidan ska lista timpris, jourtillägg och framkörningsavgift i en enkel tabell. " +
    "Kontaktsidan ska ha telefon, e-post, adress till verkstaden och ett formulär för offertförfrågningar.";

  it("asks a short open order for conventional sections and keeps the reported assumptions", async () => {
    const mod = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: { ...MINIMAL_BRIEF, expansion: { applied: true, assumptions } }, usage: {},
    });
    const result = await mod.generateSiteBriefObject({
      prompt: "Rörmokare Lasse", normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false,
    });
    const call = generateObjectMock.mock.calls[0][0];
    expect(call.schema).toBe(mod.expandingSiteBriefOutputSchema);
    expect(call.system).toContain(mod.BRIEF_EXPANSION_GUIDANCE);
    // Påfyllnaden får inte dra in funktioner eller påhittade fakta.
    expect(mod.BRIEF_EXPANSION_GUIDANCE).toContain("Add no `requestedCapabilities`");
    expect(call.system).toContain(mod.BRIEF_NO_INVENTED_FACTS_RULE);
    expect(result.brief.expansion).toEqual({ applied: true, assumptions });
    expect(result.trace.promptHash).not.toBe(mod.buildBriefTrace({
      prompt: "Rörmokare Lasse", modelId: "openai/gpt-6.2-sol", imageGenerations: false,
      extraHashFields: { auditContext: null, variantHints: null },
    }).promptHash);
  });

  it("leaves a detailed order on the ordinary contract and ignores an unrequested report", async () => {
    const mod = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: { ...MINIMAL_BRIEF, expansion: { applied: true, assumptions } }, usage: {},
    });
    const result = await mod.generateSiteBriefObject({
      prompt: DETAILED, normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false,
    });
    const call = generateObjectMock.mock.calls[0][0];
    expect(call.schema).toBe(mod.siteBriefOutputSchema);
    expect(call.system).not.toContain(mod.BRIEF_EXPANSION_GUIDANCE);
    // H09: spärren mot påhittade uppgifter gäller även utan påfyllnad.
    expect(mod.BRIEF_NO_INVENTED_FACTS_RULE).toContain("Never invent names, addresses, phone numbers");
    expect(call.system).toContain(mod.BRIEF_NO_INVENTED_FACTS_RULE);
    expect(mod.BRIEF_EXPANSION_GUIDANCE).not.toContain(mod.BRIEF_NO_INVENTED_FACTS_RULE);
    expect(result.brief).not.toHaveProperty("expansion");
  });

  it.each([
    "Rörmokare Lasse, bara namn och telefonnummer",
    "Bygg en ensidesportfolio med exakt två sektioner: presentation och kontakt.",
  ])("passes the exact restricted order to the scope decision and preserves its result: %s", async (prompt) => {
    const mod = await loadModule();
    generateObjectMock.mockResolvedValue({
      object: { ...MINIMAL_BRIEF, expansion: { applied: false, assumptions: [] } }, usage: {},
    });
    const result = await mod.generateSiteBriefObject({
      prompt, normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false,
    });
    const call = generateObjectMock.mock.calls[0][0];
    expect(call.system).toContain("exact number of sections");
    expect(call.messages).toContainEqual({ role: "user", content: expect.stringContaining(prompt) });
    expect(result.brief).not.toHaveProperty("expansion");
  });

  it("does not expand a redesign and drops a report the model marked as not applied", async () => {
    const mod = await loadModule();
    generateObjectMock.mockResolvedValue({ object: MINIMAL_BRIEF, usage: {} });
    await mod.generateSiteBriefObject({
      prompt: "Gör den mörkare", priorDesignContext: "Prior brief: Kafé med meny och kontakt.",
      normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false,
    });
    expect(generateObjectMock.mock.calls[0][0].schema).toBe(mod.siteBriefOutputSchema);

    generateObjectMock.mockResolvedValue({
      object: { ...MINIMAL_BRIEF, expansion: { applied: false, assumptions: [] } }, usage: {},
    });
    const result = await mod.generateSiteBriefObject({
      prompt: "Ett kafé", normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false,
    });
    expect(result.brief).not.toHaveProperty("expansion");
  });
});

describe("generateSiteBriefObject reasoning", () => {
  // Fast for the brief only on a Vercel deployment (owner decision 2026-12-11).
  beforeEach(() => vi.stubEnv("VERCEL_ENV", "preview"));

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
    // Fast for the brief (manifest serviceTier, owner decisions 2026-12-10 and 2026-12-11).
    expect(generateObjectMock.mock.calls[0][0].providerOptions).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", serviceTier: "priority" },
    });
    expect(result.reasoningSummary).toBe("Jag lägger hero och meny.");
    expect(result.brief.reasoningSummary).toBe("Jag lägger hero och meny.");
    expect(result.provider).toBe("openai");
  });

  it.each(["openai/gpt-6.1-sol", "anthropic/claude-opus-4.8"])("retries a truncated full brief with bounded headroom on %s", async (normalizedModel) => {
    const { generateSiteBriefObject, expandingSiteBriefOutputSchema } = await loadModule();
    generateObjectMock.mockRejectedValueOnce({ finishReason: "length", usage: { outputTokens: 24_000 } })
      .mockResolvedValueOnce({ object: MINIMAL_BRIEF, usage: {} });
    const result = await generateSiteBriefObject({ prompt: "Ett kafé", normalizedModel, imageGenerations: false, maxTokens: 40_000 });
    expect(result.usedSimplified).toBe(false);
    // "Ett kafé" är en kort öppen order: båda försöken behåller det utökade kontraktet.
    expect(generateObjectMock.mock.calls.map(([call]) => [call.schema, call.maxOutputTokens]))
      .toEqual([[expandingSiteBriefOutputSchema, 24_000], [expandingSiteBriefOutputSchema, 40_000]]);
    expect(recordLlmUsageMock).toHaveBeenCalledWith(expect.objectContaining({
      ok: false, meta: { schema: "full", outcome: "retried_full_with_more_tokens" },
    }));
  });

  it("honors an explicit low limit and accounts for a failed second attempt", async () => {
    const { generateSiteBriefObject, expandingSimplifiedBriefSchema } = await loadModule();
    generateObjectMock.mockRejectedValueOnce({ finishReason: "length" }).mockRejectedValueOnce(new Error("retry failed"));
    await expect(generateSiteBriefObject({ prompt: "Ett kafé", normalizedModel: "openai/gpt-6.2-sol",
      imageGenerations: false, maxTokens: 2_000 })).rejects.toThrow("retry failed");
    expect(generateObjectMock).toHaveBeenCalledTimes(2);
    expect(generateObjectMock.mock.calls[1][0]).toMatchObject({ schema: expandingSimplifiedBriefSchema, maxOutputTokens: 2_000 });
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
  beforeEach(() => vi.stubEnv("VERCEL_ENV", "preview"));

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
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", serviceTier: "priority" },
    });
    expect(generateObjectMock.mock.calls[1][0].providerOptions).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", serviceTier: "priority", strictJsonSchema: false },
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

  it("ORDTRUBB: the map rule asks for an explicit map and does not name 'hitta hit' as a reason", async () => {
    const { generateSiteBriefObject } = await loadModule();
    generateObjectMock.mockResolvedValue({ object: MINIMAL_BRIEF, usage: {} });

    await generateSiteBriefObject({
      prompt: "Ett kafé",
      normalizedModel: "openai/gpt-5.6-sol",
      imageGenerations: false,
      source: "dynamic_instructions",
    });

    const system = String(generateObjectMock.mock.calls[0][0].system);
    const start = system.indexOf("Add `map-display`");
    const end = system.indexOf("Use `physics-3d`", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const mapRule = system.slice(start, end);
    expect(mapRule).not.toMatch(/hitta\s+hit/i);
    expect(mapRule).toContain("customer asks for a map");
    expect(mapRule).toContain("a location heading or an address alone is NOT enough");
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
