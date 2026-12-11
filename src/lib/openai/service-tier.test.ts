// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateText } from "ai";
import { getOpenAIModel } from "@/lib/gen/models";
import { createOpenAIClient, newOpenAIClient } from "@/lib/openai/client";
import { serviceTierFromProviderMetadata } from "@/lib/observability/llm-usage";
import {
  resolveOpenAIServiceTier,
  withOpenAIServiceTier,
  withServiceTierInBody,
} from "./service-tier";

type Sent = { url: string; method: string; body: unknown };

function responsesBody(serviceTier: string) {
  return {
    id: "resp_test",
    object: "response",
    created_at: 1_765_324_800,
    status: "completed",
    model: "gpt-6.2-sol",
    output: [
      {
        type: "message",
        id: "msg_test",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "ok", annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 5,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 6,
    },
    service_tier: serviceTier,
  };
}

function stubFetch(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      sent.push({ url, method: (init?.method ?? "GET").toUpperCase(), body });
      const tier = (body as { service_tier?: string } | undefined)?.service_tier ?? "priority";
      const payload = url.endsWith("/embeddings")
        ? { object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1] }], model: "e", usage: { prompt_tokens: 1, total_tokens: 1 } }
        : url.endsWith("/chat/completions")
          ? {
              id: "chatcmpl_test",
              object: "chat.completion",
              created: 1_765_324_800,
              model: "gpt-5.5",
              choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
              usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
              service_tier: tier,
            }
          : responsesBody(tier);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return sent;
}

describe("resolveOpenAIServiceTier", () => {
  it("is default when the variable is missing or empty", () => {
    expect(resolveOpenAIServiceTier({})).toBe("default");
    expect(resolveOpenAIServiceTier({ OPENAI_SERVICE_TIER: "" })).toBe("default");
    expect(resolveOpenAIServiceTier({ OPENAI_SERVICE_TIER: "   " })).toBe("default");
  });

  it.each(["default", "auto", "flex", "priority"])("accepts %s", (tier) => {
    expect(resolveOpenAIServiceTier({ OPENAI_SERVICE_TIER: tier })).toBe(tier);
    expect(resolveOpenAIServiceTier({ OPENAI_SERVICE_TIER: ` ${tier.toUpperCase()} ` })).toBe(tier);
  });

  it.each(["fast", "ultrafast", "scale", "standard", "prio", "1"])(
    "falls back to default for the invalid value %s",
    (tier) => {
      expect(resolveOpenAIServiceTier({ OPENAI_SERVICE_TIER: tier })).toBe("default");
    },
  );
});

// Owner decision 2026-12-11: Fast for the build steps only on Vercel's
// preview and production deployments; locally the standard tier.
describe("resolveOpenAIServiceTier: the workload tier only on a Vercel deployment", () => {
  it.each(["preview", "production", " Production "])("sends the workload tier on VERCEL_ENV=%s", (vercelEnv) => {
    expect(resolveOpenAIServiceTier({ VERCEL_ENV: vercelEnv }, "priority")).toBe("priority");
  });

  it.each([
    { name: "no VERCEL_ENV (next dev, scripts, eval)", env: {} },
    { name: "VERCEL_ENV=development (a pulled Development env file)", env: { VERCEL_ENV: "development" } },
    { name: "an empty VERCEL_ENV", env: { VERCEL_ENV: "" } },
    { name: "an unknown VERCEL_ENV", env: { VERCEL_ENV: "staging" } },
  ])("sends default locally: $name", ({ env }) => {
    expect(resolveOpenAIServiceTier(env, "priority")).toBe("default");
  });

  it.each([
    { where: "locally", env: {} },
    { where: "in Development", env: { VERCEL_ENV: "development" } },
    { where: "on preview", env: { VERCEL_ENV: "preview" } },
    { where: "on production", env: { VERCEL_ENV: "production" } },
  ])("lets a valid OPENAI_SERVICE_TIER win $where", ({ env }) => {
    expect(resolveOpenAIServiceTier({ ...env, OPENAI_SERVICE_TIER: "default" }, "priority")).toBe("default");
    expect(resolveOpenAIServiceTier({ ...env, OPENAI_SERVICE_TIER: "priority" })).toBe("priority");
    expect(resolveOpenAIServiceTier({ ...env, OPENAI_SERVICE_TIER: "flex" }, "priority")).toBe("flex");
  });
});

describe("withServiceTierInBody", () => {
  it("adds the tier and keeps a tier the caller set", () => {
    expect(JSON.parse(withServiceTierInBody('{"model":"m"}', "default") ?? "")).toEqual({
      model: "m",
      service_tier: "default",
    });
    expect(withServiceTierInBody('{"model":"m","service_tier":"flex"}', "default")).toBeNull();
    expect(withServiceTierInBody("not json", "default")).toBeNull();
    expect(withServiceTierInBody("[1]", "default")).toBeNull();
  });
});

describe("OpenAI service tier on every text call", () => {
  const savedTier = process.env.OPENAI_SERVICE_TIER;
  const savedKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    delete process.env.OPENAI_SERVICE_TIER;
    process.env.OPENAI_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedTier === undefined) delete process.env.OPENAI_SERVICE_TIER;
    else process.env.OPENAI_SERVICE_TIER = savedTier;
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  it("AI SDK models (engine, brief, verifier, fixer, direct model) send default and report the served tier", async () => {
    const sent = stubFetch();
    const result = await generateText({ model: getOpenAIModel("gpt-6.2-sol"), prompt: "hej" });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toMatch(/\/v1\/responses$/);
    expect(sent[0]?.body).toMatchObject({ service_tier: "default" });
    expect(serviceTierFromProviderMetadata(result.providerMetadata)).toBe("default");
  });

  it("AI SDK models follow OPENAI_SERVICE_TIER and ignore an invalid value", async () => {
    const sent = stubFetch();
    process.env.OPENAI_SERVICE_TIER = "priority";
    await generateText({ model: getOpenAIModel("gpt-6.2-sol"), prompt: "hej" });
    process.env.OPENAI_SERVICE_TIER = "fast";
    await generateText({ model: getOpenAIModel("gpt-6.2-sol"), prompt: "hej" });

    expect(sent.map((call) => (call.body as { service_tier?: string }).service_tier)).toEqual([
      "priority",
      "default",
    ]);
  });

  it("raw OpenAI clients send default on Responses and Chat Completions, not on embeddings", async () => {
    const sent = stubFetch();
    const client = createOpenAIClient({ maxRetries: 0 });
    expect(client).not.toBeNull();
    const response = await client!.responses.create({ model: "gpt-6.2-sol", input: "hej" });
    await newOpenAIClient({ apiKey: "test-key", maxRetries: 0 }).chat.completions.create({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hej" }],
    });
    await client!.embeddings.create({ model: "text-embedding-3-small", input: "hej" });

    expect(response.service_tier).toBe("default");
    expect(sent.map((call) => [new URL(call.url).pathname, (call.body as { service_tier?: string }).service_tier])).toEqual([
      ["/v1/responses", "default"],
      ["/v1/chat/completions", "default"],
      ["/v1/embeddings", undefined],
    ]);
  });

  it("raw OpenAI clients follow OPENAI_SERVICE_TIER", async () => {
    const sent = stubFetch();
    process.env.OPENAI_SERVICE_TIER = "flex";
    await newOpenAIClient({ apiKey: "test-key", maxRetries: 0 }).responses.create({ model: "gpt-6.2-sol", input: "hej" });
    process.env.OPENAI_SERVICE_TIER = "nonsense";
    await newOpenAIClient({ apiKey: "test-key", maxRetries: 0 }).responses.create({ model: "gpt-6.2-sol", input: "hej" });

    expect(sent.map((call) => (call.body as { service_tier?: string }).service_tier)).toEqual(["flex", "default"]);
  });

  it("leaves non-POST requests and multipart bodies alone", async () => {
    const base = vi.fn(async () => new Response("{}"));
    const tiered = withOpenAIServiceTier(base);
    const form = new FormData();
    await tiered("https://api.openai.com/v1/responses/resp_1", { method: "GET" });
    await tiered("https://api.openai.com/v1/audio/transcriptions", { method: "POST", body: form });
    await tiered("https://api.openai.com/v1/responses", { method: "POST", body: form });

    expect(base.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { method: "GET" },
      { method: "POST", body: form },
      { method: "POST", body: form },
    ]);
  });
});

/**
 * Every OpenAI client in the app goes through the two factories above, so the
 * tier cannot be forgotten by a new call site. Embedding-only and audio-only
 * files have no tier and may build their own client.
 */
describe("OpenAI client construction stays in the tiered factories", () => {
  const ROOT = path.resolve(__dirname, "../../..");
  const NO_TIER_ENDPOINTS = new Set([
    "src/app/api/transcribe/route.ts",
    "src/lib/gen/scaffold-variants/matcher.ts",
    "src/lib/gen/scaffolds/scaffold-embeddings-core.ts",
    "src/lib/gen/scaffolds/scaffold-search.ts",
    "src/lib/templates/template-embeddings-core.ts",
    "src/lib/templates/template-search.ts",
    "scripts/scaffolds/generate-variant-embeddings.ts",
  ]);
  const FACTORIES = new Set(["src/lib/openai/client.ts", "src/lib/gen/models.ts"]);

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return name === "node_modules" ? [] : sourceFiles(full);
      return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [full] : [];
    });
  }

  it("has no other new OpenAI(...) or createOpenAI(...)", () => {
    const offenders = [...sourceFiles(path.join(ROOT, "src")), ...sourceFiles(path.join(ROOT, "scripts"))]
      .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
      .filter((rel) => !FACTORIES.has(rel))
      .filter((rel) => {
        const text = readFileSync(path.join(ROOT, rel), "utf8");
        const code = text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
        const rawClient = /new OpenAI\(/.test(code) && !NO_TIER_ENDPOINTS.has(rel);
        const aiSdkProvider = /createOpenAI\(\{(?![^}]*withOpenAIServiceTier)/.test(code);
        return rawClient || aiSdkProvider;
      });
    expect(offenders).toEqual([]);
  });

  it("embedding-only and audio-only files still only call endpoints without a tier", () => {
    for (const rel of NO_TIER_ENDPOINTS) {
      const text = readFileSync(path.join(ROOT, rel), "utf8");
      expect(text, rel).not.toMatch(/\.(responses|chat\.completions)\.(create|parse|stream)\(/);
    }
  });
});
