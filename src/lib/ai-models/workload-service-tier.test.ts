// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { generateText } from "ai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The manifest asks for Fast on one workload and Flex on another.
vi.mock("../../../config/ai_models/manifest.json", async (importOriginal) => {
  const actual = await importOriginal<{ default: { workloads: Array<Record<string, unknown>> } }>();
  return {
    default: {
      ...actual.default,
      workloads: actual.default.workloads.map((workload) =>
        workload.id === "qa_short_circuit"
          ? { ...workload, serviceTier: "priority" }
          : workload.id === "text_analyze"
            ? { ...workload, serviceTier: "flex" }
            : workload,
      ),
    },
  };
});

const { getOpenAIModel } = await import("@/lib/gen/models");
const {
  resolveWorkloadServiceTier,
  workloadChatReasoningEffort,
  workloadOpenAIProviderOptions,
  workloadResponsesReasoning,
} = await import("@/lib/ai-models/workload-reasoning");

const ROOT = path.resolve(__dirname, "../../..");

// The manifest's tier is sent only on Vercel's preview and production
// deployments (owner decision 2026-12-11), so these tests run as on preview
// unless a test says otherwise.
describe("service tier per workload", () => {
  const savedTier = process.env.OPENAI_SERVICE_TIER;
  const savedKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    delete process.env.OPENAI_SERVICE_TIER;
    process.env.OPENAI_API_KEY = "test-key";
    vi.stubEnv("VERCEL_ENV", "preview");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (savedTier === undefined) delete process.env.OPENAI_SERVICE_TIER;
    else process.env.OPENAI_SERVICE_TIER = savedTier;
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  it("reads the manifest, lets a valid OPENAI_SERVICE_TIER override it and defaults to standard", () => {
    expect(resolveWorkloadServiceTier("qa_short_circuit")).toBe("priority");
    expect(resolveWorkloadServiceTier("domain_suggestions")).toBe("default");
    const preview = { VERCEL_ENV: "preview" };
    expect(resolveWorkloadServiceTier("qa_short_circuit", { ...preview, OPENAI_SERVICE_TIER: "default" })).toBe("default");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { ...preview, OPENAI_SERVICE_TIER: "fast" })).toBe("priority");
  });

  it("sends the manifest's priority only on preview and production, default locally (2026-12-11)", () => {
    expect(resolveWorkloadServiceTier("qa_short_circuit", {})).toBe("default");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { VERCEL_ENV: "development" })).toBe("default");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { VERCEL_ENV: "preview" })).toBe("priority");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { VERCEL_ENV: "production" })).toBe("priority");
    // OPENAI_SERVICE_TIER wins in all three.
    for (const env of [{}, { VERCEL_ENV: "preview" }, { VERCEL_ENV: "production" }]) {
      expect(resolveWorkloadServiceTier("qa_short_circuit", { ...env, OPENAI_SERVICE_TIER: "default" })).toBe("default");
      expect(resolveWorkloadServiceTier("domain_suggestions", { ...env, OPENAI_SERVICE_TIER: "priority" })).toBe("priority");
    }
  });

  it("puts the tier in every spread only when it differs from the global one", () => {
    expect(workloadOpenAIProviderOptions("qa_short_circuit", "gpt-6.2-sol")).toEqual({
      providerOptions: { openai: { reasoningEffort: "medium", serviceTier: "priority" } },
    });
    expect(workloadResponsesReasoning("text_analyze", "gpt-6.2-sol")).toEqual({
      reasoning: { effort: "medium" },
      service_tier: "flex",
    });
    expect(workloadChatReasoningEffort("text_analyze", "gpt-6.2-sol")).toEqual({
      reasoning_effort: "medium",
      service_tier: "flex",
    });
    expect(workloadOpenAIProviderOptions("domain_suggestions", "gpt-6.2-sol")).toEqual({
      providerOptions: { openai: { reasoningEffort: "low" } },
    });
    process.env.OPENAI_SERVICE_TIER = "default";
    expect(workloadOpenAIProviderOptions("qa_short_circuit", "gpt-6.2-sol")).toEqual({
      providerOptions: { openai: { reasoningEffort: "medium" } },
    });
  });

  it("reaches the wire: the AI SDK sends the workload tier and the fetch wrapper keeps it", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        return new Response(
          JSON.stringify({
            id: "resp_test",
            object: "response",
            created_at: 0,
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
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            service_tier: body.service_tier,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const model = getOpenAIModel("gpt-6.2-sol");
    await generateText({ model, prompt: "hej", ...workloadOpenAIProviderOptions("qa_short_circuit", "gpt-6.2-sol") });
    await generateText({ model, prompt: "hej", ...workloadOpenAIProviderOptions("domain_suggestions", "gpt-6.2-sol") });

    expect(bodies.map((body) => body.service_tier)).toEqual(["priority", "default"]);

    // Locally (no Vercel deployment) the same workload goes on the standard tier.
    vi.stubEnv("VERCEL_ENV", "development");
    await generateText({ model, prompt: "hej", ...workloadOpenAIProviderOptions("qa_short_circuit", "gpt-6.2-sol") });
    expect(bodies.at(-1)?.service_tier).toBe("default");
  });
});

// Fast for the build steps (owner decision 2026-12-10), only on Vercel's
// preview and production deployments (owner decision 2026-12-11).
describe("build steps on Fast on preview and production", () => {
  const savedTier = process.env.OPENAI_SERVICE_TIER;
  const savedKey = process.env.OPENAI_API_KEY;
  let bodies: Array<Record<string, unknown>>;
  let engine: typeof import("@/lib/gen/engine");
  let llmFixer: typeof import("@/lib/gen/autofix/llm-fixer");
  let verifierPass: typeof import("@/lib/gen/verify/verifier-pass");
  let deepBrief: typeof import("@/lib/builder/deep-brief-visibility");
  let siteBrief: typeof import("@/lib/builder/site-brief-generation");

  // The engine and brief modules are heavy; a cold import on a busy machine
  // took longer than the 15 s test timeout, so load them once up front.
  beforeAll(async () => {
    [engine, llmFixer, verifierPass, deepBrief, siteBrief] = await Promise.all([
      import("@/lib/gen/engine"),
      import("@/lib/gen/autofix/llm-fixer"),
      import("@/lib/gen/verify/verifier-pass"),
      import("@/lib/builder/deep-brief-visibility"),
      import("@/lib/builder/site-brief-generation"),
    ]);
  }, 120_000);

  beforeEach(() => {
    delete process.env.OPENAI_SERVICE_TIER;
    process.env.OPENAI_API_KEY = "test-key";
    vi.stubEnv("VERCEL_ENV", "production");
    bodies = [];
    // Records the request body and refuses the call (400 is not retried).
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ error: { message: "test stop", type: "invalid_request_error" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (savedTier === undefined) delete process.env.OPENAI_SERVICE_TIER;
    else process.env.OPENAI_SERVICE_TIER = savedTier;
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
  });

  async function sendWith(options: object): Promise<unknown> {
    await generateText({ model: getOpenAIModel("gpt-6.2-sol"), prompt: "hej", maxRetries: 0, ...options }).catch(() => null);
    return bodies.at(-1)?.service_tier;
  }

  it("code generation sends priority, plan mode keeps the standard tier", async () => {
    const { generateCode } = engine;
    for (const usagePhase of ["codegen", "planner"] as const) {
      const stream = generateCode({
        prompt: "Bygg en sida",
        systemPrompt: "Du bygger hemsidor.",
        model: "gpt-6.2-astra",
        thinking: false,
        usagePhase,
      });
      await new Response(stream).text();
    }
    expect(bodies.map((body) => body.service_tier)).toEqual(["priority", "default"]);
  });

  it("the fixer sends priority in finalize and in the server repair loop", async () => {
    const { runLlmFixer } = llmFixer;
    for (const workload of ["autofix_llm", "server_verify_repair_llm"] as const) {
      await runLlmFixer("// FILE: app/page.tsx\nexport default 1", ["syntax error"], { model: "gpt-6.2-sol", workload });
    }
    await runLlmFixer("// FILE: app/page.tsx\nexport default 1", ["syntax error"], { model: "gpt-6.2-sol" });
    expect(bodies.map((body) => body.service_tier)).toEqual(["priority", "priority", "priority"]);
  });

  it("the verifier, the brief and the customer interpretation send priority", async () => {
    const { resolveVerifierProviderOptions } = verifierPass;
    const { openaiBriefReasoningProviderOptions } = deepBrief;
    const { interpretationProviderOptions } = siteBrief;

    for (const thinking of [false, true]) {
      const verifier = resolveVerifierProviderOptions({ modelId: "gpt-6.2-sol", thinking });
      expect(await sendWith({ providerOptions: verifier })).toBe("priority");
    }
    expect(await sendWith({ providerOptions: openaiBriefReasoningProviderOptions("gpt-6.2-sol") })).toBe("priority");
    expect(interpretationProviderOptions("openai", "gpt-6.2-sol")).toEqual({
      providerOptions: { openai: { reasoningEffort: "low", serviceTier: "priority" } },
    });
    expect(await sendWith(interpretationProviderOptions("openai", "gpt-6.2-sol"))).toBe("priority");
    expect(interpretationProviderOptions("anthropic", "claude-opus-5.5")).toEqual({});
  });

  it("an Alina workload sends the same standard tier as before", async () => {
    expect(resolveWorkloadServiceTier("openclaw_source_answer")).toBe("default");
    expect(workloadResponsesReasoning("openclaw_source_answer", "gpt-6.2-sol")).toEqual({
      reasoning: { effort: "medium" },
    });
    expect(await sendWith(workloadOpenAIProviderOptions("openclaw_source_answer", "gpt-6.2-sol"))).toBe("default");
  });

  it("a set OPENAI_SERVICE_TIER still overrides the build steps", async () => {
    process.env.OPENAI_SERVICE_TIER = "default";
    const { interpretationProviderOptions } = siteBrief;
    expect(await sendWith(interpretationProviderOptions("openai", "gpt-6.2-sol"))).toBe("default");
  });

  it("locally every build step sends the standard tier, unless OPENAI_SERVICE_TIER says otherwise", async () => {
    vi.stubEnv("VERCEL_ENV", "development");
    const { runLlmFixer } = llmFixer;
    const { resolveVerifierProviderOptions } = verifierPass;
    const { openaiBriefReasoningProviderOptions } = deepBrief;
    const { interpretationProviderOptions } = siteBrief;

    const stream = engine.generateCode({
      prompt: "Bygg en sida",
      systemPrompt: "Du bygger hemsidor.",
      model: "gpt-6.2-astra",
      thinking: false,
      usagePhase: "codegen",
    });
    await new Response(stream).text();
    await runLlmFixer("// FILE: app/page.tsx\nexport default 1", ["syntax error"], { model: "gpt-6.2-sol" });
    expect(await sendWith({ providerOptions: resolveVerifierProviderOptions({ modelId: "gpt-6.2-sol", thinking: false }) })).toBe("default");
    expect(await sendWith({ providerOptions: openaiBriefReasoningProviderOptions("gpt-6.2-sol") })).toBe("default");
    expect(await sendWith(interpretationProviderOptions("openai", "gpt-6.2-sol"))).toBe("default");
    expect(bodies.map((body) => body.service_tier)).toEqual(["default", "default", "default", "default", "default"]);

    process.env.OPENAI_SERVICE_TIER = "priority";
    expect(await sendWith(interpretationProviderOptions("openai", "gpt-6.2-sol"))).toBe("priority");
  });
});

describe("service tier wiring", () => {
  const WIRING_RE =
    /workloadOpenAIProviderOptions|workloadResponsesReasoning|workloadChatReasoningEffort|workloadOpenAIServiceTierOption|resolve_service_tier/;
  const manifest = JSON.parse(
    readFileSync(path.join(ROOT, "config/ai_models/manifest.json"), "utf8"),
  ) as { workloads: Array<{ id: string; codeEntry: string[]; serviceTier?: string }> };

  function wired(workload: { codeEntry: string[] }): boolean {
    return workload.codeEntry.some((file) => {
      try {
        return WIRING_RE.test(readFileSync(path.join(ROOT, file), "utf8"));
      } catch {
        return false;
      }
    });
  }

  it("a manifest serviceTier is only set on workloads whose code passes it on", () => {
    const byId = new Map(manifest.workloads.map((workload) => [workload.id, workload]));
    // The scan itself works: these call sites pass the tier.
    for (const id of ["qa_short_circuit", "live_review", "prompt_rewrite", "audit_structured_public", "brief_structured"]) {
      expect(wired(byId.get(id)!), id).toBe(true);
    }
    for (const workload of manifest.workloads) {
      if (workload.serviceTier !== undefined) expect(wired(workload), workload.id).toBe(true);
    }
  });

  it("runs only the owner-approved workloads on Fast (decisions 2026-12-10)", () => {
    // Fast costs about twice the standard price. Another workload on a
    // non-default tier needs its own owner decision in docs/decisions/README.md.
    // Short answers («Fast för korta arbetslaster») and the build steps between
    // click and saved version («Mellan + Fast»). Alina's workloads stay standard.
    const tiered = Object.fromEntries(
      manifest.workloads
        .filter((workload) => workload.serviceTier !== undefined)
        .map((workload) => [workload.id, workload.serviceTier]),
    );
    expect(tiered).toEqual({
      prompt_rewrite: "priority",
      qa_short_circuit: "priority",
      brief_structured: "priority",
      own_engine_codegen: "priority",
      autofix_llm: "priority",
      server_verify_repair_llm: "priority",
      post_generation_verifier: "priority",
    });
  });

  it("no call site passes the AI SDK spread as the providerOptions value", () => {
    const files = manifest.workloads.flatMap((workload) => workload.codeEntry);
    const misuse = [...new Set(files)].filter((file) => {
      try {
        return /providerOptions:\s*workloadOpenAIProviderOptions\(/.test(
          readFileSync(path.join(ROOT, file), "utf8"),
        );
      } catch {
        return false;
      }
    });
    expect(misuse).toEqual([]);
  });
});
