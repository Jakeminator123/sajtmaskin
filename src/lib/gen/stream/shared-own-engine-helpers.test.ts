import { beforeEach, describe, expect, it, vi } from "vitest";

const finalizeAndSaveVersion = vi.hoisted(() => vi.fn());
const detectIntegrations = vi.hoisted(() => vi.fn());
const MockEmptyGenerationError = vi.hoisted(
  () =>
    class EmptyGenerationError extends Error {
      readonly chatId: string;
      readonly scaffoldId: string | null;

      constructor(chatId: string, scaffoldId: string | null) {
        super("Generation produced no code output");
        this.name = "EmptyGenerationError";
        this.chatId = chatId;
        this.scaffoldId = scaffoldId;
      }
    },
);
const MockPartialFileOutputError = vi.hoisted(
  () =>
    class PartialFileOutputError extends Error {
      readonly chatId: string;
      readonly scaffoldId: string | null;
      readonly issues: string[];

      constructor(chatId: string, scaffoldId: string | null, issues: string[]) {
        super("Generation produced partial file output");
        this.name = "PartialFileOutputError";
        this.chatId = chatId;
        this.scaffoldId = scaffoldId;
        this.issues = issues;
      }
    },
);

vi.mock("@/lib/gen/detect-integrations", () => ({
  detectIntegrations,
}));

vi.mock("./finalize-version", () => ({
  finalizeAndSaveVersion,
  EmptyGenerationError: MockEmptyGenerationError,
  PartialFileOutputError: MockPartialFileOutputError,
}));

import {
  appendPreview,
  extractToolNames,
  finalizeOrHandleEmptyGeneration,
  getUnsignaledDetectedIntegrations,
  looksLikeIncompleteJson,
} from "./shared-own-engine-helpers";
import { EmptyGenerationError, PartialFileOutputError } from "./finalize-version";
import { CustomerFormReplacementScopeError, RegistryBlockUnverifiedError } from "./finalize-version/errors";

describe("shared-own-engine-helpers", () => {
  beforeEach(() => {
    finalizeAndSaveVersion.mockReset();
    detectIntegrations.mockReset();
  });

  it("appends and trims preview text to the requested max length", () => {
    expect(appendPreview("abc", "def", 5)).toBe("bcdef");
  });

  it("recognizes incomplete json-like strings", () => {
    expect(looksLikeIncompleteJson('{"a":')).toBe(true);
    expect(looksLikeIncompleteJson("plain text")).toBe(false);
  });

  it("extracts and de-duplicates tool names from ui parts", () => {
    const toolNames = extractToolNames([
      { type: "tool-call", toolName: "search" },
      { type: "tool-result", name: "search" },
      { type: "tool-call", toolName: "save" },
      { type: "text" },
    ]);

    expect(toolNames).toEqual(["search", "save"]);
  });

  it("filters out integrations already signaled by tools", () => {
    detectIntegrations.mockReturnValue([
      { key: "supabase", envVars: ["SUPABASE_URL"] },
      { key: "stripe", envVars: ["STRIPE_SECRET_KEY"] },
    ]);

    const result = getUnsignaledDetectedIntegrations(
      "code",
      new Set(["supabase"]),
    );

    expect(result).toEqual([{ key: "stripe", envVars: ["STRIPE_SECRET_KEY"] }]);
  });

  it("dedupes detected integrations against normalized tool provider keys", () => {
    detectIntegrations.mockReturnValue([
      {
        key: "google-analytics",
        provider: "google-analytics",
        envVars: ["NEXT_PUBLIC_GA_ID"],
      },
      {
        key: "stripe",
        provider: "stripe",
        envVars: ["STRIPE_SECRET_KEY"],
      },
    ]);

    const result = getUnsignaledDetectedIntegrations(
      "code",
      new Set(["GoogleAnalytics", "stripe"]),
    );

    expect(result).toEqual([]);
  });

  it("matches camelCase brands against canonical single-token keys (OpenAI ≡ openai)", () => {
    // Vercel Agent-fynd PR #375: hyphenerad slug gjorde "OpenAI" → "open-ai"
    // som inte matchade "openai" → dubbla integration-kort.
    detectIntegrations.mockReturnValue([
      { key: "openai", provider: "openai", envVars: ["OPENAI_API_KEY"] },
    ]);

    const result = getUnsignaledDetectedIntegrations("code", new Set(["OpenAI"]));

    expect(result).toEqual([]);
  });

  it("returns the finalized result on success", async () => {
    finalizeAndSaveVersion.mockResolvedValue({ version: { id: "ver_1" } });

    const result = await finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content",
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: 0,
      },
      emptyGenerationReason: "empty",
      handleEmptyGeneration: vi.fn(),
      handlePartialFileOutput: vi.fn(),
    });

    expect(result).toEqual({ version: { id: "ver_1" } });
  });

  it("handles EmptyGenerationError via callback and returns null", async () => {
    const handleEmptyGeneration = vi.fn().mockResolvedValue(undefined);
    finalizeAndSaveVersion.mockRejectedValue(
      new EmptyGenerationError("chat_1", null),
    );

    const result = await finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content",
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: 0,
      },
      emptyGenerationReason: "done_empty_output",
      handleEmptyGeneration,
      handlePartialFileOutput: vi.fn(),
    });

    expect(result).toBeNull();
    expect(handleEmptyGeneration).toHaveBeenCalledWith(
      "done_empty_output",
      expect.any(EmptyGenerationError),
    );
  });

  it("handles PartialFileOutputError via callback and returns null", async () => {
    const handlePartialFileOutput = vi.fn().mockResolvedValue(undefined);
    finalizeAndSaveVersion.mockRejectedValue(
      new PartialFileOutputError("chat_1", null, ["app/page.tsx: partial snippet"]),
    );

    const result = await finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content",
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: 0,
      },
      emptyGenerationReason: "done_empty_output",
      handleEmptyGeneration: vi.fn(),
      handlePartialFileOutput,
    });

    expect(result).toBeNull();
    expect(handlePartialFileOutput).toHaveBeenCalledWith(
      expect.any(PartialFileOutputError),
    );
  });

  it("reports an unresolved exclusive form scope without a saved version", async () => {
    const handleCustomerFormScopeError = vi.fn().mockResolvedValue(undefined);
    const error = new CustomerFormReplacementScopeError();
    finalizeAndSaveVersion.mockRejectedValue(error);
    const result = await finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content", chatId: "chat_1", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: 0,
      },
      emptyGenerationReason: "done_empty_output",
      handleEmptyGeneration: vi.fn(),
      handlePartialFileOutput: vi.fn(),
      handleCustomerFormScopeError,
    });
    expect(result).toBeNull();
    expect(handleCustomerFormScopeError).toHaveBeenCalledWith(error);
  });

  // SM-214: the registry block's two finalize checks are typed like the form
  // scope, so the stream can end them as the model's refused delivery.
  it.each(["section", "result"] as const)("hands an unverified registry block (%s) to its handler", async (check) => {
    const handleRegistryBlockUnverified = vi.fn().mockResolvedValue(undefined);
    const error = new RegistryBlockUnverifiedError(check);
    finalizeAndSaveVersion.mockRejectedValue(error);
    const result = await finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content", chatId: "chat_1", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: 0,
      },
      emptyGenerationReason: "done_empty_output",
      handleEmptyGeneration: vi.fn(),
      handlePartialFileOutput: vi.fn(),
      handleRegistryBlockUnverified,
    });
    expect(result).toBeNull();
    expect(handleRegistryBlockUnverified).toHaveBeenCalledWith(error);
  });

  it("rethrows an unverified registry block when the caller has no handler", async () => {
    finalizeAndSaveVersion.mockRejectedValue(new RegistryBlockUnverifiedError("result"));
    await expect(finalizeOrHandleEmptyGeneration({
      finalizeParams: {
        accumulatedContent: "content", chatId: "chat_1", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: 0,
      },
      emptyGenerationReason: "done_empty_output",
      handleEmptyGeneration: vi.fn(),
      handlePartialFileOutput: vi.fn(),
    })).rejects.toBeInstanceOf(RegistryBlockUnverifiedError);
  });
});
