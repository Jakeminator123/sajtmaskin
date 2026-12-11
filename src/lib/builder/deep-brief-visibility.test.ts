// @vitest-environment node
import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirectModel } from "./direct-model";
import { briefGenerateObjectProviderOptions } from "./site-brief-generation";
import {
  attachBriefReasoningSummary,
  buildDeepBriefVisibility,
  extractGenerateObjectReasoning,
  formatBriefAssumptions,
  formatDeepBriefBlueprint,
  mergeOpenAIBriefProviderOptions,
  omitBriefReasoningSummary,
  openaiBriefReasoningProviderOptions,
  readBriefReasoningSummary,
  readDeepBriefVisibilityFromMeta,
  supportsOpenAIReasoningSummary,
} from "./deep-brief-visibility";

describe("supportsOpenAIReasoningSummary", () => {
  it("accepts gpt-5 and o-series ids with or without provider prefix", () => {
    expect(supportsOpenAIReasoningSummary("gpt-5.6-sol")).toBe(true);
    expect(supportsOpenAIReasoningSummary("openai/gpt-5.6-sol")).toBe(true);
    expect(supportsOpenAIReasoningSummary("gpt-5.3-codex")).toBe(true);
    expect(supportsOpenAIReasoningSummary("o3")).toBe(true);
  });

  it("rejects Anthropic and non-reasoning OpenAI ids", () => {
    expect(supportsOpenAIReasoningSummary("anthropic/claude-opus-4.8")).toBe(false);
    expect(supportsOpenAIReasoningSummary("gpt-4.1")).toBe(false);
  });
});

describe("openai brief provider options", () => {
  // The brief runs on Fast (manifest serviceTier, owner decision 2026-12-10)
  // on Vercel's preview and production deployments (owner decision 2026-12-11).
  beforeEach(() => vi.stubEnv("VERCEL_ENV", "preview"));
  afterEach(() => vi.unstubAllEnvs());

  it("requests detailed summaries and canonical high for the actual Sol model", () => {
    expect(openaiBriefReasoningProviderOptions()).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", serviceTier: "priority" },
    });
  });

  it("keeps extra OpenAI options when merging", () => {
    expect(mergeOpenAIBriefProviderOptions({ openai: { strictJsonSchema: false } })).toEqual({
      openai: {
        reasoningSummary: "detailed",
        reasoningEffort: "high",
        serviceTier: "priority",
        strictJsonSchema: false,
      },
    });
  });

  it("does not fabricate effort for classic, Anthropic or unknown model capabilities", () => {
    for (const model of ["gpt-4o", "anthropic/claude-opus-4.8", "unknown-model"]) {
      expect(openaiBriefReasoningProviderOptions(model)).toEqual({ openai: { serviceTier: "priority" } });
    }
    expect(openaiBriefReasoningProviderOptions("gpt-5.3-codex")).toEqual({
      openai: { reasoningSummary: "detailed", serviceTier: "priority" },
    });
    expect(mergeOpenAIBriefProviderOptions({ openai: { reasoningEffort: "high" } })).toEqual({
      openai: { reasoningSummary: "detailed", reasoningEffort: "high", serviceTier: "priority" },
    });
  });

  it("serializes the real brief helper as Responses high plus detailed summary", async () => {
    const captured: Record<string, unknown>[] = [];
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toMatch(/\/v1\/responses$/);
      captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        id: "resp_brief_test", object: "response", created_at: 0,
        status: "completed", model: "gpt-6.2-sol", incomplete_details: null,
        output: [{
          type: "message", id: "msg_brief_test", role: "assistant", status: "completed",
          content: [{ type: "output_text", text: "ok", annotations: [] }],
        }],
        usage: {
          input_tokens: 1, input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2,
        },
      });
    }));
    try {
      await generateText({
        model: createDirectModel("openai/gpt-6.1-sol"),
        prompt: "hej", maxRetries: 0, maxOutputTokens: 8192,
        ...briefGenerateObjectProviderOptions("openai", "openai/gpt-6.1-sol", false),
      });
      expect(captured).toHaveLength(1);
      expect(captured[0].model).toBe("gpt-6.2-sol");
      expect(captured[0].reasoning).toEqual({ effort: "high", summary: "detailed" });
      expect(captured[0]).not.toHaveProperty("temperature");
      expect(captured[0]).not.toHaveProperty("top_p");
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe("extractGenerateObjectReasoning", () => {
  it("returns trimmed text and treats empty as absent", () => {
    expect(extractGenerateObjectReasoning({ reasoning: "  planera sajten  " })).toBe(
      "planera sajten",
    );
    expect(extractGenerateObjectReasoning({ reasoning: "   " })).toBeNull();
    expect(extractGenerateObjectReasoning({})).toBeNull();
  });
});

describe("brief reasoning field", () => {
  it("attaches, reads, and omits without dropping other keys", () => {
    const brief = { projectTitle: "Kafé", oneSentencePitch: "Fika i Malmö." };
    const withReasoning = attachBriefReasoningSummary(brief, "Tänker igenom sidorna.");
    expect(readBriefReasoningSummary(withReasoning)).toBe("Tänker igenom sidorna.");
    expect(omitBriefReasoningSummary(withReasoning)).toEqual(brief);
    expect(attachBriefReasoningSummary(brief, null)).toEqual(brief);
  });
});

describe("formatDeepBriefBlueprint", () => {
  it("renders pitch, pages, palette, and typography", () => {
    const text = formatDeepBriefBlueprint({
      oneSentencePitch: "Ett varmt kafé i Malmö.",
      pages: [
        {
          name: "Hem",
          path: "/",
          sections: [{ type: "hero", heading: "Välkommen" }, { type: "features" }],
        },
        { name: "Meny", path: "/meny", sections: [{ heading: "Kaffe" }] },
      ],
      visualDirection: {
        colorPalette: { primary: "#8B4513", background: "#FFF8F0", text: "#2B1B10" },
        typography: { headings: "Fraunces", body: "Source Sans 3" },
      },
    });

    expect(text).toContain("Pitch: Ett varmt kafé i Malmö.");
    expect(text).toContain("Sidor: Hem (/) — Välkommen, features; Meny (/meny) — Kaffe");
    expect(text).toContain("Palett: #8B4513 · #FFF8F0 · #2B1B10");
    expect(text).toContain("Typografi: rubriker Fraunces, brödtext Source Sans 3");
  });

  it("returns null when the brief has no visible key content", () => {
    expect(formatDeepBriefBlueprint({})).toBeNull();
    expect(formatDeepBriefBlueprint(null)).toBeNull();
  });
});

describe("buildDeepBriefVisibility", () => {
  it("prefers reasoning and falls back to the ritning", () => {
    expect(
      buildDeepBriefVisibility({
        oneSentencePitch: "Ett kafé.",
        reasoningSummary: "Jag planerar en enkelsida.",
      }),
    ).toEqual({
      reasoning: "Jag planerar en enkelsida.",
      blueprint: null,
    });

    expect(buildDeepBriefVisibility({ oneSentencePitch: "Ett kafé." })).toEqual({
      reasoning: null,
      blueprint: "Pitch: Ett kafé.",
    });

    expect(buildDeepBriefVisibility(null)).toEqual({ reasoning: null, blueprint: null });
  });
});

describe("readDeepBriefVisibilityFromMeta", () => {
  it("prefers reasoning over blueprint and ignores blanks", () => {
    expect(
      readDeepBriefVisibilityFromMeta({
        deepBriefReasoning: "  tänker  ",
        deepBriefBlueprint: "Pitch: x",
      }),
    ).toEqual({ reasoning: "tänker", blueprint: null });

    expect(
      readDeepBriefVisibilityFromMeta({
        deepBriefReasoning: "   ",
        deepBriefBlueprint: "Pitch: x",
      }),
    ).toEqual({ reasoning: null, blueprint: "Pitch: x" });
  });
});

describe("brief assumptions for a short order", () => {
  const expansion = {
    applied: true,
    assumptions: [
      { area: "sections", text: "Vi lade till en del om vanliga rörjobb." },
      { area: "copy", text: "Kontaktuppgifterna är exempel tills du ger oss dina." },
    ],
  };

  it("lists the assumptions ahead of reasoning and ritning", () => {
    const heading = "Så tolkade vi din korta beskrivning";
    const withReasoning = buildDeepBriefVisibility({ expansion, reasoningSummary: "Jag lägger hero och kontakt." });
    expect(withReasoning.blueprint).toBeNull();
    expect(withReasoning.reasoning).toMatch(new RegExp(`^${heading}[\\s\\S]*• Vi lade till en del om vanliga rörjobb\\.[\\s\\S]*Jag lägger hero och kontakt\\.$`));
    const withBlueprint = buildDeepBriefVisibility({ expansion, oneSentencePitch: "Lasse lagar rör." });
    expect(withBlueprint.reasoning).toBeNull();
    expect(withBlueprint.blueprint).toContain("• Kontaktuppgifterna är exempel tills du ger oss dina.");
    expect(withBlueprint.blueprint).toContain("Pitch: Lasse lagar rör.");
  });

  it("stays silent without an applied report", () => {
    expect(formatBriefAssumptions({ oneSentencePitch: "Lasse lagar rör." })).toBeNull();
    expect(formatBriefAssumptions({ expansion: { ...expansion, applied: false } })).toBeNull();
    expect(formatBriefAssumptions({ expansion: { applied: true, assumptions: [] } })).toBeNull();
    expect(buildDeepBriefVisibility({ oneSentencePitch: "Lasse lagar rör." }).blueprint).toBe("Pitch: Lasse lagar rör.");
  });
});
