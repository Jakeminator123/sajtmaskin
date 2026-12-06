import { beforeEach, describe, expect, it, vi } from "vitest";
import { APIConnectionError, APIUserAbortError } from "openai";
import { AUDIT_ADVANCED_ONLY_FIELDS, resolveAuditRun } from "@/lib/audit/audit-tier";

const responsesCreate = vi.hoisted(() => vi.fn());
const openAIConstructor = vi.hoisted(() => vi.fn());
const scrapeWebsite = vi.hoisted(() => vi.fn());
// Explicit two-model fixture for fallback/usage mechanics, never product defaults.
const fallbackFixture = vi.hoisted(() => ({
  enabled: false,
  models: ["openai/gpt-6.2-astra", "openai/gpt-6.2-sol"],
}));

vi.mock("@/lib/audit/audit-tier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit/audit-tier")>();
  return {
    ...actual,
    resolveAuditRun(input: Parameters<typeof actual.resolveAuditRun>[0]) {
      const resolved = actual.resolveAuditRun(input);
      return fallbackFixture.enabled && resolved.workloadId === "audit_structured_public"
        ? { ...resolved, primaryModel: fallbackFixture.models[0], modelCandidates: fallbackFixture.models }
        : resolved;
    },
  };
});

vi.mock("openai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("openai")>();
  const MockOpenAI = Object.assign(
    function MockOpenAI(options: unknown) {
      openAIConstructor(options);
      return { responses: { create: responsesCreate } };
    },
    {
      APIConnectionError: actual.APIConnectionError,
      APIUserAbortError: actual.APIUserAbortError,
    },
  );
  return { ...actual, default: MockOpenAI };
});

vi.mock("ai", () => ({ generateText: vi.fn() }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel: vi.fn() }));
vi.mock("@/lib/webscraper", () => ({ scrapeWebsite }));
vi.mock("@/lib/config", () => ({
  FEATURES: { useResponsesApi: true },
  SECRETS: { openaiApiKey: "test-key" },
}));
const { runWebsiteAudit } = await import("./run-website-audit");

const websiteContent = {
  title: "Example",
  description: "Example description",
  text: "Example services and useful content",
  textPreview: "Example services and useful content",
  wordCount: 300,
  hasSSL: true,
  headings: ["Example", "Services"],
  meta: { viewport: "width=device-width" },
  links: { internal: 3, external: 1 },
  images: 2,
  imageCandidates: [],
  responseTime: 120,
  sampledUrls: ["https://example.com/"],
  url: "https://example.com/",
};

function successfulResponse(options?: {
  outputText?: string;
  inputTokens?: number;
  outputTokens?: number;
  webSearchCalls?: number;
  status?: string;
  error?: { code: string; message: string } | null;
  incompleteDetails?: { reason: string } | null;
}) {
  return {
    status: options?.status ?? "completed",
    error: options?.error ?? null,
    incomplete_details: options?.incompleteDetails ?? null,
    output_text:
      options?.outputText ??
      JSON.stringify({
        company: "Example",
        audit_scores: { seo: 80 },
        improvements: [{ item: "Improve headings", why: "Clarity", how: "Use H2" }],
      }),
    output: Array.from({ length: options?.webSearchCalls ?? 0 }, () => ({
      type: "web_search_call",
    })),
    usage: {
      input_tokens: options?.inputTokens ?? 10,
      output_tokens: options?.outputTokens ?? 5,
    },
  };
}

function runPublic(requestStartTime = Date.now()) {
  return runWebsiteAudit({
    normalizedUrl: "https://example.com/",
    auditMode: "basic",
    promptKind: "public",
    requestId: "responses-test",
    requestStartTime,
  });
}

function runAdvanced(requestStartTime = Date.now()) {
  return runWebsiteAudit({
    normalizedUrl: "https://example.com/",
    auditMode: "advanced",
    promptKind: "product",
    requestId: "advanced-budget-test",
    requestStartTime,
  });
}

function useFakeResponsesTimeouts() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-02T16:30:00.000Z"));
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((timeoutMs) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException("The operation timed out", "TimeoutError")),
      timeoutMs,
    );
    return controller.signal;
  });
}

function rejectOnResponsesAbort(_body: unknown, options: { signal: AbortSignal }) {
  return new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new APIUserAbortError()), { once: true });
  });
}

beforeEach(() => {
  fallbackFixture.enabled = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
  responsesCreate.mockReset();
  openAIConstructor.mockReset();
  scrapeWebsite.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  scrapeWebsite.mockResolvedValue(websiteContent);
  responsesCreate.mockResolvedValue(successfulResponse());
});

describe("runWebsiteAudit Responses fallback", () => {
  it("compares the frozen advanced input through the same prompt/schema/model with only low verbosity added", async () => {
    const onResponsesAttempt = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const input = {
      normalizedUrl: "https://example.com/", auditMode: "advanced", promptKind: "product",
      requestId: "frozen-comparison", requestStartTime: Date.now(),
    } as const;
    await runWebsiteAudit(input, { frozenWebsiteContent: websiteContent, onResponsesAttempt, logger });
    const current = responsesCreate.mock.calls[0][0];
    expect(current.text).not.toHaveProperty("verbosity");
    await runWebsiteAudit(input, { frozenWebsiteContent: websiteContent, responsesTextVerbosity: "low", onResponsesAttempt, logger });
    const low = responsesCreate.mock.calls[1][0];
    expect(low).toEqual({ ...current, text: { ...current.text, verbosity: "low" } });
    expect(scrapeWebsite).not.toHaveBeenCalled();
    expect(onResponsesAttempt).toHaveBeenCalledTimes(2);
    expect(onResponsesAttempt.mock.calls[0][0]).toMatchObject({ scrapeElapsedMs: 0, outcome: "completed" });
    expect(onResponsesAttempt.mock.calls[0][0]).toEqual(logger.info.mock.calls.find(([message]) => String(message).includes("attempt receipt"))?.[1]);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    { promptKind: "public", auditMode: "basic" },
    { promptKind: "public", auditMode: "advanced" },
    { promptKind: "product", auditMode: "basic" },
  ] as const)("refuses a low verbosity experiment for $promptKind/$auditMode before any work", async (tier) => {
    await expect(runWebsiteAudit({
      ...tier, normalizedUrl: "https://example.com/", requestId: "wrong-tier", requestStartTime: Date.now(),
    }, { responsesTextVerbosity: "low" })).rejects.toThrow(/product\/advanced/);
    expect(scrapeWebsite).not.toHaveBeenCalled();
    expect(responsesCreate).not.toHaveBeenCalled();
  });

  it("records latency and token breakdown without recording response or customer text", async () => {
    const outputText = JSON.stringify({ company: "Private customer marker", audit_scores: { seo: 80 } });
    const response = successfulResponse({ outputText, inputTokens: 400, outputTokens: 150, webSearchCalls: 2 });
    responsesCreate.mockResolvedValueOnce({
      ...response,
      usage: {
        ...response.usage,
        input_tokens_details: { cached_tokens: 300 },
        output_tokens_details: { reasoning_tokens: 50 },
      },
    });
    expect((await runAdvanced()).ok).toBe(true);
    const receipt = vi.mocked(console.info).mock.calls.find(
      ([message]) => String(message).includes("Audit Responses attempt receipt"),
    )?.[1];
    expect(receipt).toMatchObject({
      outcome: "completed", scrapeElapsedMs: expect.any(Number),
      inputTokens: 400, cachedInputTokens: 300, outputTokens: 150,
      reasoningTokens: 50, outputTextChars: outputText.length, webSearchCalls: 2,
    });
    expect(JSON.stringify(receipt)).not.toContain("Private customer marker");
    expect(JSON.stringify(receipt)).not.toContain("example.com");
    expect(receipt).not.toHaveProperty("response");
    expect(receipt).not.toHaveProperty("usage");
  });

  it("does not report missing provider usage as measured zero tokens", async () => {
    responsesCreate.mockResolvedValueOnce({ ...successfulResponse(), usage: undefined });
    await runPublic();
    const receipt = vi.mocked(console.info).mock.calls.find(
      ([message]) => String(message).includes("Audit Responses attempt receipt"),
    )?.[1];
    expect(receipt).toMatchObject({ inputTokens: null, cachedInputTokens: null, outputTokens: null, reasoningTokens: null });
  });

  it.each([
    { promptKind: "product", auditMode: "basic" },
    { promptKind: "product", auditMode: "advanced" },
    { promptKind: "public", auditMode: "basic" },
    { promptKind: "public", auditMode: "advanced" },
  ] as const)("applies the resolved $promptKind/$auditMode tier through the real pipeline", async (input) => {
    const tier = resolveAuditRun(input);
    const advancedFields = {
      business_profile: { industry: "Design" },
      market_context: { primary_geography: "Sweden" },
      customer_segments: { primary_segment: "Small businesses" },
      competitive_landscape: { positioning: "Local specialist" },
      competitor_insights: { industry_standards: "Accessible websites" },
    };
    responsesCreate.mockResolvedValueOnce(successfulResponse({
      outputText: JSON.stringify({ company: "Example", ...advancedFields }),
    }));

    const result = await runWebsiteAudit({
      ...input,
      normalizedUrl: "https://example.com/",
      requestId: "tier-behavior",
      requestStartTime: Date.now(),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected a successful audit");
    expect(scrapeWebsite).toHaveBeenCalledWith("https://example.com/", { maxPages: tier.maxPages });
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    const request = responsesCreate.mock.calls[0][0];
    expect(request.model).toBe(tier.modelCandidates[0].replace(/^openai\//, ""));
    expect(request.text.format.schema).toEqual(tier.schema);
    expect(request.tools).toEqual(tier.allowWebSearch
      ? [{ type: "web_search_preview", search_context_size: "low" }]
      : undefined);
    expect(request.input[0].content).toContain(websiteContent.description);
    expect(result.result.audit_mode).toBe(tier.mode);
    expect(result.result.company).toBe("Example");
    for (const field of AUDIT_ADVANCED_ONLY_FIELDS) {
      if (tier.schemaKind === "core") expect(result.result).not.toHaveProperty(field);
      else expect(result.result[field]).toEqual(advancedFields[field]);
    }
    const costLine = vi.mocked(console.info).mock.calls
      .map(([message]) => String(message))
      .find((message) => message.includes("Audit cost summary:"));
    expect(costLine).toContain(`mode=${tier.mode}`);
    expect(costLine).toContain(`pages=${tier.maxPages}`);
    expect(costLine).toContain(`web_search=${tier.allowWebSearch}`);
    expect(costLine).toContain(`model=${result.usedModel}`);
  });

  it("uses SDK retries zero and gives the single manifest model the remaining deadline", async () => {
    const result = await runPublic();
    const candidates = resolveAuditRun({
      promptKind: "public",
      auditMode: "basic",
    }).modelCandidates;

    expect(result.ok).toBe(true);
    expect(openAIConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "test-key", maxRetries: 0 }),
    );
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ model: candidates[0].replace(/^openai\//, "") }),
    );
    expect(responsesCreate.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        maxRetries: 0,
        timeout: expect.any(Number),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(responsesCreate.mock.calls[0]?.[1].timeout).toBeGreaterThan(260_000);
    expect(responsesCreate.mock.calls[0]?.[1].timeout).toBeLessThanOrEqual(270_000);
  });

  it("caps each request by the remaining 270 second total deadline", async () => {
    const result = await runPublic(Date.now() - 260_000);
    expect(result.ok).toBe(true);
    expect(responsesCreate.mock.calls[0]?.[1].timeout).toBeGreaterThan(8_000);
    expect(responsesCreate.mock.calls[0]?.[1].timeout).toBeLessThanOrEqual(10_000);
  });

  it("lets the real advanced primary complete after 220 seconds within the original route deadline", async () => {
    const timeoutSpy = useFakeResponsesTimeouts();
    scrapeWebsite.mockImplementationOnce(() =>
      new Promise((resolve) => setTimeout(() => resolve(websiteContent), 3_500)),
    );
    responsesCreate.mockImplementationOnce(
      (_body: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          const successTimer = setTimeout(() => resolve(successfulResponse()), 220_000);
          options.signal.addEventListener("abort", () => {
            clearTimeout(successTimer);
            reject(new APIUserAbortError());
          }, { once: true });
        }),
    );

    const pending = runAdvanced(Date.now());
    await vi.advanceTimersByTimeAsync(3_500);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate.mock.calls[0][1].timeout).toBe(266_500);
    expect(timeoutSpy).toHaveBeenCalledWith(266_500);
    await vi.advanceTimersByTimeAsync(220_000);

    expect(await pending).toMatchObject({ ok: true, usedModel: "openai/gpt-6.2-astra" });
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate.mock.calls[0][0]).toMatchObject({
      model: "gpt-6.2-astra", reasoning: { effort: "high" },
    });
    vi.clearAllTimers();
  });

  it("ends a hanging advanced primary at the original route deadline without another provider call", async () => {
    const timeoutSpy = useFakeResponsesTimeouts();
    scrapeWebsite.mockImplementationOnce(() =>
      new Promise((resolve) => setTimeout(() => resolve(websiteContent), 3_500)),
    );
    responsesCreate.mockImplementation(rejectOnResponsesAbort);
    const startedAt = Date.now();
    const pending = runAdvanced(startedAt);

    await vi.advanceTimersByTimeAsync(3_500);
    await vi.advanceTimersByTimeAsync(266_499);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate.mock.calls[0][1].signal.aborted).toBe(false);
    expect(responsesCreate.mock.calls.map(([body]) => body.model)).toEqual([
      "gpt-6.2-astra",
    ]);
    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toEqual([266_500]);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(Date.now() - startedAt).toBe(270_000);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    vi.clearAllTimers();
  });

  it("gives the last advanced candidate all remaining time after an early error and Retry-After", async () => {
    useFakeResponsesTimeouts();
    responsesCreate
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        setTimeout(() => reject(Object.assign(new Error("rate limited"), {
          status: 429,
          headers: { "retry-after": "2" },
        })), 5_000);
      }))
      .mockImplementationOnce(rejectOnResponsesAbort);
    const startedAt = Date.now();
    const pending = runAdvanced(startedAt);

    await vi.advanceTimersByTimeAsync(0);
    expect(responsesCreate.mock.calls[0][1].timeout).toBe(270_000);
    await vi.advanceTimersByTimeAsync(6_999);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
    expect(responsesCreate.mock.calls[1][1].timeout).toBe(263_000);
    await vi.advanceTimersByTimeAsync(263_000);

    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(Date.now() - startedAt).toBe(270_000);
    vi.clearAllTimers();
  });

  it("deducts earlier route work from an advanced primary without renewing the deadline", async () => {
    const timeoutSpy = useFakeResponsesTimeouts();
    responsesCreate.mockImplementation(rejectOnResponsesAbort);
    const startedAt = Date.now() - 170_000;
    const pending = runAdvanced(startedAt);

    await vi.advanceTimersByTimeAsync(0);
    expect(responsesCreate.mock.calls[0][1].timeout).toBe(100_000);
    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toEqual([100_000]);
    await vi.advanceTimersByTimeAsync(100_000);

    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(Date.now() - startedAt).toBe(270_000);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    vi.clearAllTimers();
  });

  it("uses only the remaining time when a long advanced primary returns a transient incomplete response", async () => {
    const timeoutSpy = useFakeResponsesTimeouts();
    responsesCreate
      .mockImplementationOnce(() => new Promise((resolve) => {
        setTimeout(() => resolve(successfulResponse({
          status: "incomplete",
          incompleteDetails: { reason: "max_output_tokens" },
        })), 220_000);
      }))
      .mockResolvedValueOnce(successfulResponse());
    const pending = runAdvanced(Date.now());

    await vi.advanceTimersByTimeAsync(220_000);

    expect(await pending).toMatchObject({ ok: true, usedModel: "openai/gpt-6.2-sol" });
    expect(responsesCreate).toHaveBeenCalledTimes(2);
    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toEqual([270_000, 50_000]);
    expect(responsesCreate.mock.calls[1][1].timeout).toBe(50_000);
    vi.clearAllTimers();
  });

  it("lets the real single-candidate public policy complete after 100 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T16:30:00.000Z"));
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((timeoutMs) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("The operation timed out", "TimeoutError")),
        timeoutMs,
      );
      return controller.signal;
    });
    responsesCreate.mockImplementationOnce(
      (_body: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          const successTimer = setTimeout(() => resolve(successfulResponse()), 100_000);
          options.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(successTimer);
              reject(new APIUserAbortError());
            },
            { once: true },
          );
        }),
    );

    const pending = runPublic(Date.now());
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100_000);

    expect(await pending).toMatchObject({ ok: true });
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy.mock.calls[0]?.[0]).toBeGreaterThan(260_000);
    const receipt = vi.mocked(console.info).mock.calls.find(
      ([message]) => String(message).includes("Audit Responses attempt receipt"),
    )?.[1];
    expect(receipt).toMatchObject({
      attemptIndex: 1,
      candidateCount: 1,
      workloadId: "audit_structured_public",
      model: "gpt-6.2-sol",
      reasoningEffort: "medium",
      outcome: "completed",
      elapsedMs: 100_000,
      totalElapsedMs: 100_000,
      signalReason: null,
      errorClass: null,
    });
    expect(receipt).not.toHaveProperty("prompt");
    expect(receipt).not.toHaveProperty("url");
    expect(receipt).not.toHaveProperty("headers");
    expect(receipt).not.toHaveProperty("error");
    expect(JSON.stringify(receipt)).not.toContain("example.com");
    vi.clearAllTimers();
  });

  it("aborts one hanging public attempt at the total deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T16:30:00.000Z"));
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((timeoutMs) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("The operation timed out", "TimeoutError")),
        timeoutMs,
      );
      return controller.signal;
    });
    responsesCreate.mockImplementationOnce(
      (_body: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            "abort",
            () => reject(new APIUserAbortError()),
            { once: true },
          );
        }),
    );

    const pending = runPublic(Date.now());
    await vi.advanceTimersByTimeAsync(0);
    const timeoutMs = Number(timeoutSpy.mock.calls[0]?.[0]);
    expect(timeoutMs).toBeGreaterThan(260_000);
    expect(timeoutMs).toBeLessThanOrEqual(270_000);
    await vi.advanceTimersByTimeAsync(timeoutMs);

    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    const receipt = vi.mocked(console.info).mock.calls.find(
      ([message]) => String(message).includes("Audit Responses attempt receipt"),
    )?.[1];
    expect(receipt).toMatchObject({
      attemptIndex: 1,
      candidateCount: 1,
      outcome: "timeout",
      signalReason: "TimeoutError",
      errorClass: "APIUserAbortError",
      elapsedMs: timeoutMs,
      totalElapsedMs: timeoutMs,
    });
    vi.clearAllTimers();
  });

  it("does not call a provider when scraping has consumed the total deadline", async () => {
    const result = await runPublic(Date.now() - 270_001);

    expect(result).toEqual(expect.objectContaining({ ok: false, status: 502 }));
    expect(responsesCreate).not.toHaveBeenCalled();
  });

  it("real public policy preserves Sol medium", async () => {
    expect(resolveAuditRun({ promptKind: "public", auditMode: "basic" }).modelCandidates)
      .toEqual(["openai/gpt-6.2-sol"]);
    expect((await runPublic()).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(responsesCreate.mock.calls[0][0]).toMatchObject({
      model: "gpt-6.2-sol", reasoning: { effort: "medium" },
    });
  });

  it.each(["transient provider error", "empty completed output"])(
    "real public Sol-only policy does not add a model for %s",
    async (failure) => {
      if (failure === "transient provider error") {
        responsesCreate.mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }));
      } else {
        responsesCreate.mockResolvedValueOnce(successfulResponse({ outputText: "" }));
      }
      responsesCreate.mockResolvedValueOnce(successfulResponse());
      expect(await runPublic()).toMatchObject({ ok: false, status: 502 });
      expect(responsesCreate).toHaveBeenCalledTimes(1);
      expect(responsesCreate.mock.calls[0][0].model).toBe("gpt-6.2-sol");
    },
  );

  describe("explicit two-candidate fixture, not public defaults", () => {
  beforeEach(() => { fallbackFixture.enabled = true; });

  it("deduplicates retired aliases before retrying or charging for an audit", async () => {
    const original = fallbackFixture.models;
    fallbackFixture.models = ["openai/gpt-6.1-sol", "gpt-6.2-sol", "openai/gpt-6.2-sol"];
    responsesCreate.mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }));
    try {
      expect(await runPublic()).toMatchObject({ ok: false });
      expect(responsesCreate).toHaveBeenCalledTimes(1);
      expect(responsesCreate.mock.calls[0][0].model).toBe("gpt-6.2-sol");
    } finally {
      fallbackFixture.models = original;
    }
  });

  it("falls back across exactly the two declared fixture candidates for a transient error", async () => {
    responsesCreate
      .mockRejectedValueOnce(Object.assign(new Error("rate limited"), { status: 429 }))
      .mockResolvedValueOnce(successfulResponse());
    const candidates = resolveAuditRun({
      promptKind: "public",
      auditMode: "basic",
    }).modelCandidates;

    const result = await runPublic();

    expect(candidates).toHaveLength(2);
    expect(result).toEqual(expect.objectContaining({ ok: true, usedModel: candidates[1] }));
    expect(responsesCreate).toHaveBeenCalledTimes(2);
    expect(responsesCreate.mock.calls.map((call) => call[0].model)).toEqual(
      candidates.map((candidate) => candidate.replace(/^openai\//, "")),
    );
  });

  it.each([
    Object.assign(new Error("request timeout"), { status: 408 }),
    Object.assign(new Error("socket reset"), { code: "ECONNRESET" }),
  ])("falls back for classified timeout/reset failures", async (error) => {
    responsesCreate.mockRejectedValueOnce(error).mockResolvedValueOnce(successfulResponse());

    expect((await runPublic()).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("falls back for explicit model_not_found", async () => {
    responsesCreate
      .mockRejectedValueOnce(
        Object.assign(new Error("missing model"), { status: 404, code: "model_not_found" }),
      )
      .mockResolvedValueOnce(successfulResponse());

    const result = await runPublic();
    expect(result.ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, "invalid_json_schema"],
    [400, "context_length_exceeded"],
    [400, "content_policy_violation"],
    [401, "invalid_api_key"],
    [402, "billing_required"],
    [403, "permission_denied"],
    [404, "resource_not_found"],
  ])("does not fallback for non-transient status %s code %s", async (status, code) => {
    responsesCreate.mockRejectedValue(Object.assign(new Error(code), { status, code }));

    await expect(runPublic()).rejects.toMatchObject({ status, code });
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });

  it.each(["insufficient_quota", "billing_hard_limit_reached"])(
    "does not fallback for hard 429 quota code %s",
    async (code) => {
      responsesCreate.mockRejectedValue(Object.assign(new Error(code), { status: 429, code }));

      await expect(runPublic()).rejects.toMatchObject({ status: 429, code });
      expect(responsesCreate).toHaveBeenCalledTimes(1);
    },
  );

  it("honors Retry-After before trying the second model", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-02T12:00:00.000Z"));
    responsesCreate
      .mockRejectedValueOnce(
        Object.assign(new Error("rate limited"), {
          status: 429,
          headers: new Headers({ "retry-after": "2" }),
        }),
      )
      .mockResolvedValueOnce(successfulResponse());

    const pending = runPublic(Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect((await pending).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not retry before a Retry-After that exceeds the remaining total budget", async () => {
    responsesCreate.mockRejectedValue(
      Object.assign(new Error("rate limited"), {
        status: 429,
        headers: { "retry-after": "300" },
      }),
    );

    const result = await runPublic();
    expect(result).toEqual(expect.objectContaining({ ok: false, status: 502 }));
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });

  it("falls back when the SDK wraps the owned body-timeout signal", async () => {
    const controllers: AbortController[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      controllers.push(controller);
      return controller.signal;
    });
    responsesCreate
      .mockImplementationOnce(
        (_body: unknown, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              "abort",
              () => reject(new APIUserAbortError()),
              { once: true },
            );
          }),
      )
      .mockResolvedValueOnce(successfulResponse());

    const pending = runPublic(Date.now() - 260_000);
    await vi.waitFor(() => expect(responsesCreate).toHaveBeenCalledTimes(1));
    const firstOptions = responsesCreate.mock.calls[0]?.[1] as {
      timeout: number;
      signal: AbortSignal;
    };
    expect(firstOptions.signal).toBe(controllers[0].signal);
    expect(timeoutSpy).toHaveBeenNthCalledWith(1, firstOptions.timeout);
    controllers[0].abort(new DOMException("The operation timed out", "TimeoutError"));

    expect((await pending).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("falls back for a native AbortError only when the owned timeout expired", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    responsesCreate
      .mockImplementationOnce(
        (_body: unknown, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              "abort",
              () => reject(Object.assign(new Error("body aborted"), { name: "AbortError" })),
              { once: true },
            );
          }),
      )
      .mockResolvedValueOnce(successfulResponse());

    const pending = runPublic(Date.now() - 260_000);
    await vi.waitFor(() => expect(responsesCreate).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException("The operation timed out", "TimeoutError"));

    expect((await pending).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("does not fallback when an SDK abort wrapper has no expired owned signal", async () => {
    const error = new APIUserAbortError();
    responsesCreate.mockRejectedValue(error);

    await expect(runPublic()).rejects.toBe(error);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });

  it("does not fallback when the attempt signal was cancelled for a non-timeout reason", async () => {
    const controller = new AbortController();
    const error = new APIUserAbortError();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    responsesCreate.mockImplementationOnce(
      (_body: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(error), { once: true });
        }),
    );

    const pending = runPublic();
    await vi.waitFor(() => expect(responsesCreate).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException("Caller cancelled", "AbortError"));

    await expect(pending).rejects.toBe(error);
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });

  it("falls back for the SDK's generic connection wrapper", async () => {
    responsesCreate
      .mockRejectedValueOnce(new APIConnectionError({}))
      .mockResolvedValueOnce(successfulResponse());

    expect((await runPublic()).ok).toBe(true);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("returns 502 after both transient candidates are exhausted", async () => {
    responsesCreate.mockRejectedValue(Object.assign(new Error("upstream failed"), { status: 503 }));

    const result = await runPublic();
    expect(result).toEqual({
      ok: false,
      status: 502,
      error: "Auditens modellkedja kunde inte generera ett svar.",
    });
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("falls back on an empty primary and aggregates completed-response usage by model", async () => {
    responsesCreate
      .mockResolvedValueOnce(
        successfulResponse({
          outputText: "",
          inputTokens: 100,
          outputTokens: 50,
          webSearchCalls: 1,
        }),
      )
      .mockResolvedValueOnce(
        successfulResponse({ inputTokens: 200, outputTokens: 100, webSearchCalls: 2 }),
      );
    const candidates = resolveAuditRun({
      promptKind: "public",
      auditMode: "basic",
    }).modelCandidates;

    const result = await runPublic();
    if (!result.ok) throw new Error("expected success");

    expect(result.usedModel).toBe(candidates[1]);
    // 100 input + 50 output on Astra, then 200 input + 100 output on Sol.
    expect(result.result.cost).toEqual({ tokens: 450, usd: 0.0042, sek: 0.05 });
    expect(result.result.scrape_summary?.web_search_calls).toBe(3);
    expect(responsesCreate).toHaveBeenCalledTimes(2);
  });

  it("does not accept parsable partial JSON from an incomplete response", async () => {
    responsesCreate
      .mockResolvedValueOnce(
        successfulResponse({
          status: "incomplete",
          incompleteDetails: { reason: "max_output_tokens" },
          inputTokens: 100,
          outputTokens: 50,
        }),
      )
      .mockResolvedValueOnce(successfulResponse({ inputTokens: 20, outputTokens: 10 }));
    const candidates = resolveAuditRun({
      promptKind: "public",
      auditMode: "basic",
    }).modelCandidates;

    const result = await runPublic();
    if (!result.ok) throw new Error("expected fallback candidate success");

    expect(responsesCreate).toHaveBeenCalledTimes(2);
    expect(result.usedModel).toBe(candidates[1]);
    expect(result.result.cost.tokens).toBe(180);
  });

  it.each(["server_error", "rate_limit_exceeded"])(
    "tries the second model for terminal transient response error %s",
    async (code) => {
      responsesCreate
        .mockResolvedValueOnce(
          successfulResponse({
            status: "failed",
            error: { code, message: "transient provider failure" },
          }),
        )
        .mockResolvedValueOnce(successfulResponse());

      expect((await runPublic()).ok).toBe(true);
      expect(responsesCreate).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ["failed", { code: "invalid_prompt", message: "bad prompt" }, null],
    ["failed", { code: "bio_policy", message: "policy" }, null],
    ["incomplete", null, { reason: "content_filter" }],
  ])(
    "fails without another model for permanent provider response status %s",
    async (status, error, incompleteDetails) => {
      responsesCreate.mockResolvedValue(
        successfulResponse({ status, error, incompleteDetails }),
      );

      expect(await runPublic()).toEqual(expect.objectContaining({ ok: false, status: 502 }));
      expect(responsesCreate).toHaveBeenCalledTimes(1);
      const receipt = vi.mocked(console.info).mock.calls.find(
        ([message]) => String(message).includes("Audit Responses attempt receipt"),
      )?.[1];
      expect(receipt).toMatchObject({
        responseLifecycle: "permanent", responseStatus: status, errorCode: error?.code ?? null,
      });
    },
  );

  it.each(["in_progress", "queued", "cancelled", "future_status"])(
    "fails closed without a second paid call for uncertain status %s",
    async (status) => {
      responsesCreate.mockResolvedValue(successfulResponse({ status }));

      expect(await runPublic()).toEqual(expect.objectContaining({ ok: false, status: 502 }));
      expect(responsesCreate).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed when the provider response has no explicit status", async () => {
    const responseWithoutStatus: Partial<ReturnType<typeof successfulResponse>> =
      successfulResponse();
    delete responseWithoutStatus.status;
    responsesCreate.mockResolvedValue(responseWithoutStatus);

    expect(await runPublic()).toEqual(expect.objectContaining({ ok: false, status: 502 }));
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });

  it("uses deterministic fallback for invalid JSON without another paid call", async () => {
    responsesCreate.mockResolvedValue(successfulResponse({ outputText: "not-json" }));

    const result = await runPublic();
    expect(result).toEqual(expect.objectContaining({ ok: true, usedFallback: true }));
    expect(responsesCreate).toHaveBeenCalledTimes(1);
  });
  });
});
