import { beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalModelIdToOwnModelId, LEGACY_FALLBACK_MODEL_ID } from "@/lib/models/catalog";
import * as modelManifest from "@/lib/ai-models/load-manifest";

const generateText = vi.hoisted(() => vi.fn());
const createDirectModel = vi.hoisted(() => vi.fn((modelId: string) => ({ modelId })));
const recordLlmUsage = vi.hoisted(() => vi.fn());

vi.mock("ai", () => ({ generateText }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));

import { generateQaShortCircuitText } from "./qa-short-circuit";

const modelId = canonicalModelIdToOwnModelId(LEGACY_FALLBACK_MODEL_ID);
const tokenUsage = {
  inputTokens: 20,
  outputTokens: 5,
  inputTokenDetails: { cacheReadTokens: 8, cacheWriteTokens: 2 },
  outputTokenDetails: { reasoningTokens: 3 },
};

describe("generateQaShortCircuitText", () => {
  const signal = new AbortController().signal;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("keeps the canonical model and original abort signal and records usage once", async () => {
    vi.stubEnv("OPENAI_SERVICE_TIER", "");
    vi.stubEnv("VERCEL_ENV", "production");
    generateText.mockResolvedValue({ text: "  Kort svar.  ", usage: tokenUsage });

    await expect(
      generateQaShortCircuitText({ optimizedMessage: "Hur är färgen?", signal }),
    ).resolves.toBe("Kort svar.");
    vi.unstubAllEnvs();

    expect(createDirectModel).toHaveBeenCalledWith(modelId);
    expect(generateText).toHaveBeenCalledTimes(1);
    // Fast (priority) per the manifest on a Vercel deployment: owner decisions 2026-12-10 and 2026-12-11.
    expect(generateText.mock.calls[0][0]).toMatchObject({
      model: { modelId },
      abortSignal: signal,
      maxOutputTokens: 8192,
      providerOptions: { openai: { reasoningEffort: "medium", serviceTier: "priority" } },
    });
    expect(generateText.mock.calls[0][0].abortSignal).toBe(signal);
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0].usage).toBe(tokenUsage);
    expect(recordLlmUsage.mock.calls[0][0].ok).toBeUndefined();
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      phase: "qa",
      workload: "qa_short_circuit",
      model: modelId,
    });
  });

  it("uses the QA workload model and normalizes retired IDs before selecting provider options", async () => {
    const resolveModel = vi.spyOn(modelManifest, "getWorkloadDefaultModelFromManifest")
      .mockReturnValue("gpt-4o-mini");
    generateText.mockResolvedValue({ text: "Kort svar.", usage: tokenUsage });

    await generateQaShortCircuitText({ optimizedMessage: "Hur är färgen?", signal });

    expect(resolveModel).toHaveBeenCalledWith("qa_short_circuit");
    expect(createDirectModel).toHaveBeenCalledWith("gpt-6.2-sol");
    expect(generateText.mock.calls[0][0]).toMatchObject({
      maxOutputTokens: 8192,
      providerOptions: { openai: { reasoningEffort: "medium" } },
    });
    expect(recordLlmUsage.mock.calls[0][0].model).toBe("gpt-6.2-sol");
  });

  it("falls back to Mellan's model, not the new-build default, when the manifest has no QA model (H19)", async () => {
    vi.spyOn(modelManifest, "getWorkloadDefaultModelFromManifest").mockReturnValue(undefined);
    generateText.mockResolvedValue({ text: "Kort svar.", usage: tokenUsage });

    await generateQaShortCircuitText({ optimizedMessage: "Hur är färgen?", signal });

    expect(createDirectModel).toHaveBeenCalledWith(canonicalModelIdToOwnModelId("max"));
    expect(createDirectModel).not.toHaveBeenCalledWith(canonicalModelIdToOwnModelId("premium"));
  });

  it("records one failed row with the real usage when the answer is empty", async () => {
    generateText.mockResolvedValue({ text: "  \n", usage: tokenUsage });

    await expect(
      generateQaShortCircuitText({ optimizedMessage: "Vad visar poängen?", signal }),
    ).rejects.toThrow(/empty text/);

    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0].usage).toBe(tokenUsage);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      ok: false,
      errorCode: "empty_qa_text",
      model: modelId,
    });
  });

  it("records provider usage once when the call rejects with a response", async () => {
    const error = Object.assign(new Error("rejected"), {
      name: "AI_APICallError",
      usage: tokenUsage,
    });
    generateText.mockRejectedValue(error);

    await expect(
      generateQaShortCircuitText({ optimizedMessage: "Vad visar poängen?", signal }),
    ).rejects.toBe(error);

    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0].usage).toBe(tokenUsage);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      ok: false,
      errorCode: "AI_APICallError",
    });
  });

  it("records unknown usage once when the failure has no response", async () => {
    const error = new DOMException("The operation was aborted", "AbortError");
    generateText.mockRejectedValue(error);

    await expect(
      generateQaShortCircuitText({ optimizedMessage: "Vad visar poängen?", signal }),
    ).rejects.toBe(error);

    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0].usage).toBeUndefined();
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      ok: false,
      errorCode: "AbortError",
    });
  });
});

