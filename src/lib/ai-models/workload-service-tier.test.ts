// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

describe("service tier per workload", () => {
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

  it("reads the manifest, lets a valid OPENAI_SERVICE_TIER override it and defaults to standard", () => {
    expect(resolveWorkloadServiceTier("qa_short_circuit")).toBe("priority");
    expect(resolveWorkloadServiceTier("domain_suggestions")).toBe("default");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { OPENAI_SERVICE_TIER: "default" })).toBe("default");
    expect(resolveWorkloadServiceTier("qa_short_circuit", { OPENAI_SERVICE_TIER: "fast" })).toBe("priority");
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

  it("runs only the owner-approved short workloads on Fast (decision 2026-12-10)", () => {
    // Fast costs about twice the standard price. Another workload on a
    // non-default tier needs its own owner decision in docs/decisions/README.md.
    const tiered = Object.fromEntries(
      manifest.workloads
        .filter((workload) => workload.serviceTier !== undefined)
        .map((workload) => [workload.id, workload.serviceTier]),
    );
    expect(tiered).toEqual({ prompt_rewrite: "priority", qa_short_circuit: "priority" });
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
