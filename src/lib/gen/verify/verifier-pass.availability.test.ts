import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCodeProject } from "@/lib/gen/parser";
import { buildTurnSummary } from "@/lib/gen/stream/turn-summary";

const generateObject = vi.hoisted(() => vi.fn());
const recordLlmUsage = vi.hoisted(() => vi.fn());
const phaseRoutingOverride = vi.hoisted(() => ({
  modelId: null as string | null,
  thinking: null as boolean | null,
  reasoningEffort: null as "none" | "low" | "medium" | "high" | "xhigh" | "max" | null,
}));

vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));
vi.mock("@/lib/gen/models", () => ({
  getOpenAIModel: vi.fn((id: string) => id),
  isAnthropicModel: vi.fn(() => false),
}));
vi.mock("@/lib/models/phase-routing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/models/phase-routing")>(
    "@/lib/models/phase-routing",
  );
  return {
    ...actual,
    resolvePhaseModel: (...args: Parameters<typeof actual.resolvePhaseModel>) => {
      const resolved = actual.resolvePhaseModel(...args);
      if (!phaseRoutingOverride.modelId || args[1] !== "verifier") return resolved;
      return { ...resolved, modelId: phaseRoutingOverride.modelId as typeof resolved.modelId };
    },
    resolvePhaseThinking: (...args: Parameters<typeof actual.resolvePhaseThinking>) => {
      const resolved = actual.resolvePhaseThinking(...args);
      if (!phaseRoutingOverride.reasoningEffort || args[1] !== "verifier") return resolved;
      return {
        ...resolved,
        thinking: phaseRoutingOverride.thinking ?? resolved.thinking,
        reasoningEffort: phaseRoutingOverride.reasoningEffort,
      };
    },
  };
});

import { runVerifierPass } from "./verifier-pass";

function pageProject(body: string): string {
  return `\`\`\`tsx file="app/page.tsx"\n${body}\n\`\`\``;
}

const CLEAN_PAGE = pageProject(
  `export default function Page() {\n  return <main><h1>Hej</h1></main>;\n}`,
);

const FORMS_PAGE = pageProject(`"use client";
import { toast } from "sonner";

export default function Page() {
  const confirmDemo = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    toast.success("Bokningen mottagen (demo)");
  };
  return (
    <main>
      <section data-demo-only>
        <form onSubmit={confirmDemo} aria-label="Boka (demo)">
          <label>E-post <input name="email" type="email" required /></label>
          <button type="submit">Boka</button>
        </form>
        <form aria-label="Kontakta oss">
          <label>Meddelande <input name="message" required /></label>
          <button type="submit">Skicka</button>
        </form>
      </section>
      <button type="button">Se priser</button>
    </main>
  );
}`);

const DEMO_DELIVERY = {
  id: "form-delivery-not-wired",
  detail: "app/page.tsx:12:9: Form has no real delivery.",
};
const BROKEN_DELIVERY = {
  id: "form-delivery-not-wired",
  detail: "app/page.tsx:16:9: Form has no real delivery.",
};
const BROKEN_CTA = {
  id: "navigation-placeholder-actions",
  detail: 'app/page.tsx button label="Se priser" has no handler.',
};

describe("runVerifierPass LLM availability receipt", () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousVerifier = process.env.SAJTMASKIN_VERIFIER_PASS;

  beforeEach(() => {
    generateObject.mockReset();
    recordLlmUsage.mockReset();
    phaseRoutingOverride.modelId = null;
    phaseRoutingOverride.thinking = null;
    phaseRoutingOverride.reasoningEffort = null;
    process.env.OPENAI_API_KEY = "sk-test-verifier-availability";
    delete process.env.SAJTMASKIN_VERIFIER_PASS;
  });

  afterEach(() => {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousVerifier === undefined) delete process.env.SAJTMASKIN_VERIFIER_PASS;
    else process.env.SAJTMASKIN_VERIFIER_PASS = previousVerifier;
  });

  it("marks a completed LLM review as completed even when it found nothing", async () => {
    generateObject.mockResolvedValueOnce({
      object: { blocking: [], quality: [] },
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("completed");
    expect(result.blocking).toEqual([]);
  });

  it.each(["fidelity2", "fidelity3"])(
    "replays misleading delivery findings against the actual form and includes unresolved findings in the receipt (%s)",
    async (previewPolicy) => {
      generateObject.mockResolvedValueOnce({
        object: { blocking: [DEMO_DELIVERY, BROKEN_DELIVERY], quality: [BROKEN_CTA] },
        usage: { inputTokens: 120, outputTokens: 80 },
      });

      const result = await runVerifierPass(FORMS_PAGE, { resolvedTier: "pro", previewPolicy });
      const receipt = buildTurnSummary({
        generationMode: "init",
        files: parseCodeProject(FORMS_PAGE).files,
        unresolvedFindings: result.blocking,
      });

      expect(result.llmAvailability).toBe("completed");
      expect(result.quality).toEqual([]);
      expect(result.blocking).toContainEqual(BROKEN_DELIVERY);
      expect(result.blocking).toContainEqual(BROKEN_CTA);
      expect(receipt).toContain(BROKEN_DELIVERY.detail);
      expect(receipt).toContain(BROKEN_CTA.detail);
      if (previewPolicy === "fidelity2") {
        expect(result.blocking).toEqual([BROKEN_DELIVERY, BROKEN_CTA]);
        expect(receipt).not.toContain(DEMO_DELIVERY.detail);
        expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({
          prompt: expect.stringContaining("Verified local demo confirmation at app/page.tsx:12:9."),
        }));
      } else {
        expect(result.blocking).toEqual([DEMO_DELIVERY, BROKEN_DELIVERY, BROKEN_CTA]);
        expect(receipt).toContain(DEMO_DELIVERY.detail);
      }
    },
  );

  it.each([
    ["extra network request", FORMS_PAGE
      .replace("const confirmDemo = (", "const confirmDemo = async (")
      .replace('toast.success("Bokningen mottagen (demo)");', 'toast.success("Bokningen mottagen (demo)"); await fetch("/saknas");')],
    ["side effect in toast arguments", FORMS_PAGE.replace(
      'toast.success("Bokningen mottagen (demo)");', 'toast.success("Bokningen mottagen (demo)", fetch("/saknas"));',
    )],
    ["shadowed toast", FORMS_PAGE.replace(
      "function Page()", "function Page({ toast }: { toast: { success: (message: string) => void } })",
    )],
    ["unbound toast", FORMS_PAGE.replace('import { toast } from "sonner";', "// No toast import")],
    ["type-only toast", FORMS_PAGE.replace('import { toast } from "sonner";', 'import type { toast } from "sonner";')],
    ["server component", FORMS_PAGE.replace('"use client";', '"use strict";')],
  ])("retains the delivery finding for a marked form with %s", async (_label, project) => {
    generateObject.mockResolvedValueOnce({
      object: { blocking: [DEMO_DELIVERY], quality: [] },
      usage: { inputTokens: 120, outputTokens: 80 },
    });

    const result = await runVerifierPass(project, { resolvedTier: "pro", previewPolicy: "fidelity2" });

    expect(result.llmAvailability).toBe("completed");
    expect(result.blocking).toContainEqual(DEMO_DELIVERY);
    expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.not.stringContaining("Verified local demo confirmation"),
    }));
  });

  it("does not treat a provider/timeout failure as a clean LLM review", async () => {
    generateObject.mockRejectedValueOnce(new Error("timeout / provider error"));

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("unavailable");
    expect(result.blocking).toEqual([]);
    expect(result.quality).toEqual([]);
  });

  it("aliases gpt-5.3-codex, clamps none to low, and logs gpt-6.2-sol", async () => {
    phaseRoutingOverride.modelId = "gpt-5.3-codex";
    phaseRoutingOverride.thinking = false;
    phaseRoutingOverride.reasoningEffort = "none";
    generateObject.mockResolvedValueOnce({
      object: { blocking: [], quality: [] },
      usage: { inputTokens: 2, outputTokens: 3 },
    });

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("completed");
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: { openai: { reasoningEffort: "low" } },
      }),
    );
    expect(recordLlmUsage).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "verifier", model: "gpt-6.2-sol" }),
    );
  });

  it("skips the LLM review when the verifier kill-switch is off", async () => {
    process.env.SAJTMASKIN_VERIFIER_PASS = "0";

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("skipped");
    expect(generateObject).not.toHaveBeenCalled();
  });
});
