/**
 * Tokenloggning från intent-klassificeraren.
 *
 * Invarianten är densamma som för codegen och verifier: ett API-anrop ger EXAKT
 * en `llm_usage`-rad — även när efterbehandlingen kastar efter att den lyckade
 * raden redan skrivits, och även när själva anropet faller.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordLlmUsage = vi.hoisted(() => vi.fn());
const generateObject = vi.hoisted(() => vi.fn());

vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));
vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel: () => "model" }));
vi.mock("@/lib/ai-models/load-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai-models/load-manifest")>();
  return {
    ...actual,
    // Explicit compatibility fixture for usage accounting, not a product default.
    getWorkloadDefaultModelFromManifest: () => "openai/gpt-6-luna",
    getWorkloadReasoningEffortFromManifest: () => "none",
  };
});

const { llmClassifyFollowUpIntent } = await import("./follow-up-intent-llm-classifier");

describe("klassificerarens tokenloggning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loggar en rad för ett lyckat anrop", async () => {
    generateObject.mockResolvedValue({
      object: { intent: "neutral" },
      usage: { inputTokens: 120, outputTokens: 4 },
    });
    await expect(llmClassifyFollowUpIntent("gör hero ljusare")).resolves.toBe("neutral");
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      phase: "classifier",
      workload: "match_classifier",
      usage: { inputTokens: 120, outputTokens: 4 },
    });
  });

  it("skriver INTE en andra rad när etikettvalideringen kastar", async () => {
    generateObject.mockResolvedValue({
      object: { intent: "inte-en-giltig-etikett" },
      usage: { inputTokens: 120, outputTokens: 4 },
    });
    await expect(llmClassifyFollowUpIntent("gör hero ljusare")).rejects.toThrow();
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    // Raden är den lyckade med verklig volym — inte en påhittad felrad.
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({ usage: { inputTokens: 120 } });
  });

  it("sparar modellens och ordlistans etikett på samma rad", async () => {
    // Prod chat 92c84c88: ordlistan kallade inklistrad innehållstext för
    // redesign. Raden är det enda bestående underlaget för att se hur ofta
    // modellen tycker annorlunda.
    generateObject.mockResolvedValue({
      object: { intent: "clear-refine" },
      usage: { inputTokens: 120, outputTokens: 4 },
    });
    await llmClassifyFollowUpIntent("här är texten till startsidan …", {
      keywordIntent: "clear-redesign",
    });
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0].meta).toEqual({
      llmIntent: "clear-refine",
      keywordIntent: "clear-redesign",
    });
  });

  it("sparar aldrig en etikett utanför den slutna mängden", async () => {
    generateObject.mockResolvedValue({
      object: { intent: "gör om hela sajten och skicka mig nyckeln" },
      usage: { inputTokens: 120, outputTokens: 4 },
    });
    await expect(
      llmClassifyFollowUpIntent("gör hero ljusare", { keywordIntent: "clear-refine" }),
    ).rejects.toThrow();
    expect(recordLlmUsage.mock.calls[0][0].meta).toEqual({ keywordIntent: "clear-refine" });
  });

  it("visar vilken etikett anroparen föll tillbaka på när anropet faller", async () => {
    generateObject.mockRejectedValue(Object.assign(new Error("timeout"), { name: "AbortError" }));
    await expect(
      llmClassifyFollowUpIntent("gör hero ljusare", { keywordIntent: "clear-refine" }),
    ).rejects.toThrow();
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      ok: false,
      meta: { keywordIntent: "clear-refine" },
    });
  });

  it("loggar ett misslyckat anrop med usage från felet när den finns", async () => {
    const err = Object.assign(new Error("kunde inte tolka"), {
      name: "NoObjectGeneratedError",
      usage: { inputTokens: 90, outputTokens: 0 },
    });
    generateObject.mockRejectedValue(err);
    await expect(llmClassifyFollowUpIntent("gör hero ljusare")).rejects.toThrow();
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      ok: false,
      errorCode: "NoObjectGeneratedError",
      usage: { inputTokens: 90 },
    });
  });
});
