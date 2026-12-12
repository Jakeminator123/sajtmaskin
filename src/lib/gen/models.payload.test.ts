// @vitest-environment node
import { generateText, stepCountIs, tool } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createDirectModel } from "@/lib/builder/direct-model";
import {
  buildPromptAssistMessages,
  buildPromptAssistModelOptions,
  resolvePromptRewriteModel,
} from "@/lib/builder/prompt-assist-pre-send";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import { buildAnthropicProviderOptions } from "./engine";
import { getOpenAIModel } from "./models";

type CapturedRequest = { url: string; body: Record<string, unknown> };

function responsesApiReply(model: string) {
  return {
    id: "resp_test",
    object: "response",
    created_at: 0,
    status: "completed",
    model,
    output: [
      {
        type: "message",
        id: "msg_test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "ok", annotations: [] }],
      },
    ],
    incomplete_details: null,
    usage: {
      input_tokens: 1,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 2,
    },
  };
}

/** Real locked `@ai-sdk/openai` serialization; only the network is faked. */
function captureOpenAIRequests(): CapturedRequest[] {
  const captured: CapturedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      captured.push({ url: String(input), body });
      return new Response(JSON.stringify(responsesApiReply(String(body.model))), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return captured;
}

describe("Anthropic model selection", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    ["anthropic/claude-opus-4.8", "claude-opus-4-8"],
    ["anthropic-direct/claude-opus-4-8", "claude-opus-4-8"],
    ["anthropic-direct/claude-sonnet-4-6", "claude-opus-4-8"],
    ["anthropic-direct/claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001"],
    // #1913: anthropic-direct must never fall through to OpenAI.
    ["anthropic-direct/claude-opus-5-5", "claude-opus-5-5"],
    ["anthropic-direct/claude-fable-5-2", "claude-fable-5-2"],
    ["anthropic/claude-opus-5.5", "claude-opus-5-5"],
    ["anthropic/claude-fable-5.2", "claude-fable-5-2"],
  ])("routes %s to Anthropic with its current model ID", (requested, expected) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(createDirectModel(requested)).toMatchObject({
      provider: "anthropic.messages",
      modelId: expected,
    });
  });
});

function captureAnthropicRequests(): { url: string; headers: Headers; body: Record<string, unknown> }[] {
  const captured: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      captured.push({ url: String(input), headers: new Headers(init?.headers), body });
      return new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: String(body.model),
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
  return captured;
}

describe("Anthropic request payloads for Opus 5.5 and Fable 5.2", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends Opus 5.5 with effort xhigh, no disabled thinking and Opus 4.8 as refusal fallback", async () => {
    const captured = captureAnthropicRequests();
    await generateText({
      model: getOpenAIModel("claude-opus-5.5"),
      prompt: "hej",
      providerOptions: buildAnthropicProviderOptions({
        modelId: "claude-opus-5.5",
        thinking: false,
        effort: "xhigh",
      }),
    });

    expect(captured).toHaveLength(1);
    // ANTHROPIC_BASE_URL may point at a local proxy; fetch is stubbed either way.
    expect(captured[0].url).toMatch(/\/messages$/);
    expect(captured[0].body.model).toBe("claude-opus-5-5");
    expect(captured[0].body.output_config).toMatchObject({ effort: "xhigh" });
    expect(captured[0].body.thinking).toBeUndefined();
    expect(captured[0].body.fallbacks).toEqual([{ model: "claude-opus-4-8" }]);
    expect(captured[0].headers.get("anthropic-beta")).toContain("server-side-fallback-2026-06-01");
  });

  it("sends Fable 5.2 with adaptive thinking and the Opus 5.5 → Opus 4.8 fallback chain", async () => {
    const captured = captureAnthropicRequests();
    await generateText({
      model: getOpenAIModel("claude-fable-5.2"),
      prompt: "hej",
      providerOptions: buildAnthropicProviderOptions({
        modelId: "claude-fable-5.2",
        thinking: true,
        effort: "high",
      }),
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].body.model).toBe("claude-fable-5-2");
    expect(captured[0].body.output_config).toMatchObject({ effort: "high" });
    expect(captured[0].body.thinking).toMatchObject({ type: "adaptive" });
    expect(captured[0].body.fallbacks).toEqual([
      { model: "claude-opus-5-5" },
      { model: "claude-opus-4-8" },
    ]);
  });

  it.each([
    ["super", "claude-fable-5-2", "high", [{ model: "claude-opus-5-5" }, { model: "claude-opus-4-8" }]],
    ["ultra-opus", "claude-opus-5-5", "xhigh", [{ model: "claude-opus-4-8" }]],
  ] as const)(
    "sends the %s tier's generator call to %s at effort %s with its refusal fallbacks",
    async (tier, apiModel, effort, fallbacks) => {
      const captured = captureAnthropicRequests();
      const { modelId } = resolvePhaseModel(tier, "generator");
      const thinking = resolvePhaseThinking(tier, "generator");
      await generateText({
        model: getOpenAIModel(modelId),
        prompt: "hej",
        providerOptions: buildAnthropicProviderOptions({
          modelId,
          thinking: thinking.thinking,
          effort: thinking.reasoningEffort,
        }),
      });

      expect(captured).toHaveLength(1);
      expect(captured[0].url).toMatch(/\/messages$/);
      expect(captured[0].body.model).toBe(apiModel);
      expect(captured[0].body.output_config).toMatchObject({ effort });
      expect(captured[0].body.fallbacks).toEqual(fallbacks);
    },
  );

  it("keeps Opus 4.8 on max for xhigh and sends no fallbacks", async () => {
    const captured = captureAnthropicRequests();
    await generateText({
      model: getOpenAIModel("claude-opus-4.8"),
      prompt: "hej",
      providerOptions: buildAnthropicProviderOptions({
        modelId: "claude-opus-4.8",
        thinking: true,
        effort: "xhigh",
      }),
    });

    expect(captured[0].body.model).toBe("claude-opus-4-8");
    expect(captured[0].body.output_config).toMatchObject({ effort: "max" });
    expect(captured[0].body).not.toHaveProperty("fallbacks");
  });

  it("sends request-level cache_control on every step of a tool loop next to the core marker", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        bodies.push(body);
        const first = bodies.length === 1;
        return new Response(
          JSON.stringify({
            id: `msg_${bodies.length}`,
            type: "message",
            role: "assistant",
            model: String(body.model),
            content: first
              ? [{ type: "tool_use", id: "toolu_1", name: "lookup", input: {} }]
              : [{ type: "text", text: "ok" }],
            stop_reason: first ? "tool_use" : "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const { anthropic } = buildAnthropicProviderOptions({ modelId: "claude-opus-5.5", thinking: true, effort: "high" });

    await generateText({
      model: getOpenAIModel("claude-opus-5.5"),
      system: [
        { role: "system", content: "core", providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } },
        { role: "system", content: "request" },
      ],
      prompt: "hej",
      tools: { lookup: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true }) }) },
      stopWhen: stepCountIs(4),
      providerOptions: { anthropic: { ...anthropic, cacheControl: { type: "ephemeral" } } },
    });

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.cache_control).toEqual({ type: "ephemeral" });
      const system = body.system as Record<string, unknown>[];
      expect(system[0]).toMatchObject({ type: "text", text: "core", cache_control: { type: "ephemeral" } });
      expect(system[1]).not.toHaveProperty("cache_control");
      expect(body.output_config).toMatchObject({ effort: "high" });
    }
  });
});

describe("OpenAI request payloads for the GPT-6 models", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends GPT-6.2 Sol to /responses with explicit effort and no temperature", async () => {
    const captured = captureOpenAIRequests();

    await generateText({
      model: getOpenAIModel("gpt-6.2-sol"),
      prompt: "hej",
      temperature: 0.3,
      providerOptions: { openai: { reasoningEffort: "low" } },
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toMatch(/\/v1\/responses$/);
    expect(captured[0].body.model).toBe("gpt-6.2-sol");
    expect(captured[0].body.reasoning).toEqual({ effort: "low" });
    expect(captured[0].body).not.toHaveProperty("temperature");
  });

  it("serializes prompt-assist as Sol 6.2 low on Fast with an 8192 cap and no sampling", async () => {
    const previous = process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
    delete process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
    vi.stubEnv("OPENAI_SERVICE_TIER", "");
    vi.stubEnv("VERCEL_ENV", "preview");
    const captured = captureOpenAIRequests();
    try {
      const modelId = resolvePromptRewriteModel();
      const messages = buildPromptAssistMessages("cafe malmo");
      await generateText({
        model: createDirectModel(modelId),
        messages: [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
        ...buildPromptAssistModelOptions(modelId),
      });

      expect(modelId).toBe("openai/gpt-6.2-sol");
      expect(captured).toHaveLength(1);
      expect(captured[0].url).toMatch(/\/v1\/responses$/);
      expect(captured[0].body.model).toBe("gpt-6.2-sol");
      expect(captured[0].body.reasoning).toEqual({ effort: "low" });
      expect(captured[0].body.max_output_tokens).toBe(8192);
      // Owner decisions 2026-12-10 and 2026-12-11: the pre-send rewrite runs on Fast on a Vercel deployment.
      expect(captured[0].body.service_tier).toBe("priority");
      expect(captured[0].body).not.toHaveProperty("temperature");
      expect(captured[0].body).not.toHaveProperty("top_p");
      expect(captured[0].body.reasoning).not.toEqual({ effort: "none" });
    } finally {
      vi.unstubAllEnvs();
      if (previous === undefined) delete process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
      else process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL = previous;
    }
  });

  it.each(["openai/gpt-5.6-terra", "openai/gpt-4o-mini", "openai/gpt-4.1", "openai/gpt-6-luna"])("sends explicit rewrite override %s at its resolved workload effort", async (override) => {
    const previous = process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
    process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL = override;
    const expectedModel = override === "openai/gpt-5.6-terra" ? "gpt-5.6-terra" : "gpt-6.2-sol";
    const captured = captureOpenAIRequests();
    try {
      const modelId = resolvePromptRewriteModel();
      expect(modelId).toBe(`openai/${expectedModel}`);
      await generateText({
        model: createDirectModel(modelId),
        prompt: "hej",
        ...buildPromptAssistModelOptions(modelId),
      });

      expect(captured).toHaveLength(1);
      expect(captured[0].body.model).toBe(expectedModel);
      expect(captured[0].body.reasoning).toEqual({ effort: "low" });
      expect(captured[0].body.max_output_tokens).toBe(8192);
      expect(captured[0].body).not.toHaveProperty("temperature");
      expect(captured[0].body).not.toHaveProperty("top_p");
    } finally {
      if (previous === undefined) delete process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
      else process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL = previous;
    }
  });

  it("does not substitute another model when the provider fails", async () => {
    const previous = process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
    delete process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
    const captured: CapturedRequest[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        captured.push({ url: String(input), body });
        return new Response(JSON.stringify({ error: { message: "provider down" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    try {
      const modelId = resolvePromptRewriteModel();
      await expect(
        generateText({
          model: createDirectModel(modelId),
          prompt: "hej",
          maxRetries: 0,
          ...buildPromptAssistModelOptions(modelId),
        }),
      ).rejects.toThrow();
      expect(captured.length).toBeGreaterThan(0);
      expect(captured.map((request) => request.body.model)).toEqual(["gpt-6.2-sol"]);
    } finally {
      if (previous === undefined) delete process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL;
      else process.env.SAJTMASKIN_PROMPT_REWRITE_MODEL = previous;
    }
  });
});
