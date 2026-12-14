// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: mocks.record }));

import {
  libraryRoundTokens,
  LIBRARY_USAGE_WORKLOAD,
  recordLibraryUsageRound,
} from "./library-usage.server";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("library usage", () => {
  it("räknar tillbaka gatewayens cacheskrivningar i prompten", () => {
    expect(libraryRoundTokens({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 150 })).toEqual({
      prompt: 130,
      completion: 20,
    });
    expect(libraryRoundTokens(null)).toEqual({ prompt: 0, completion: 0 });
  });

  it("skriver en rad som egen kostnad utan chatt, version eller session", () => {
    recordLibraryUsageRound({
      lane: "strong",
      model: "openclaw:sajtagenten",
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 150 },
      durationMs: 1200,
      ok: true,
      userId: "admin-1",
      conversationId: "alina-abc",
      round: 2,
      toolCalls: 3,
    });
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][0]).toMatchObject({
      phase: "openclaw",
      workload: LIBRARY_USAGE_WORKLOAD,
      model: "openclaw:sajtagenten",
      priceModel: "gpt-6.2-astra",
      retainWithoutTokens: true,
      userId: "admin-1",
      chatId: null,
      versionId: null,
      sessionId: null,
      ok: true,
      errorCode: null,
      usage: { prompt_tokens: 130, prompt_tokens_details: { cache_write_tokens: 30 } },
      meta: {
        ownCost: true,
        lane: "strong",
        round: 2,
        toolCalls: 3,
        conversationId: "alina-abc",
        usageReported: true,
        gatewayTotalTokens: 150,
      },
    });
  });

  it("låter aldrig loggningen fälla frågan", () => {
    mocks.record.mockImplementation(() => {
      throw new Error("db down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      recordLibraryUsageRound({
        lane: "fast",
        model: "openclaw:sajtagenten-fast",
        usage: null,
        durationMs: 10,
        ok: false,
        errorCode: "timeout",
        userId: null,
        conversationId: "alina-abc",
        round: 1,
        toolCalls: 0,
      }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
