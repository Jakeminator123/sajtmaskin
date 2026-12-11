import { describe, expect, it, vi } from "vitest";

import {
  buildPromptAssistMessages,
  buildPromptAssistModelOptions,
  isPromptAssistRewriteOverCharLimit,
  parsePromptAssistResponse,
  PROMPT_REWRITE_MAX_CHARS,
  PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
  resolvePromptRewriteModel,
} from "./prompt-assist-pre-send";

describe("prompt-assist-pre-send", () => {
  it("prefers the rewrite env over the Deep Brief assist slot", () => {
    expect(
      resolvePromptRewriteModel({
        SAJTMASKIN_PROMPT_REWRITE_MODEL: "openai/gpt-5.6-terra",
        SAJTMASKIN_ASSIST_MODEL: "openai/gpt-5.2",
      }),
    ).toBe("openai/gpt-5.6-terra");
  });

  it("asks for natural language, not a site brief", () => {
    const { system } = buildPromptAssistMessages("hej");
    expect(system).toMatch(/natural|voice|language/i);
    expect(system).toMatch(/Do not turn the draft into a spec/);
    expect(system).toContain("do not fill gaps with new requirements");
    expect(system).toContain("Preserve the user's intent and explicit constraints");
    expect(system).toContain(`${PROMPT_REWRITE_MAX_CHARS} characters`);
  });

  it("reads JSON text and accepts raw prose", () => {
    expect(parsePromptAssistResponse('{"text":"En café-sajt i Malmö"}')).toBe(
      "En café-sajt i Malmö",
    );
    expect(parsePromptAssistResponse("En café-sajt i Malmö")).toBe("En café-sajt i Malmö");
    expect(parsePromptAssistResponse('{"text":"   "}')).toBeNull();
    expect(parsePromptAssistResponse("")).toBeNull();
  });

  it("unwraps fenced JSON and rejects broken JSON wrappers", () => {
    expect(
      parsePromptAssistResponse('```json\n{"text":"En café-sajt i Malmö"}\n```'),
    ).toBe("En café-sajt i Malmö");
    expect(parsePromptAssistResponse('{"text":')).toBeNull();
    expect(parsePromptAssistResponse("```\nEn café-sajt i Malmö\n```")).toBe(
      "En café-sajt i Malmö",
    );
  });

  it("extracts JSON after a preamble and keeps prose that only has braces", () => {
    expect(
      parsePromptAssistResponse(
        'Här är det rättade utkastet:\n{"text":"En café-sajt i Malmö"}',
      ),
    ).toBe("En café-sajt i Malmö");
    expect(
      parsePromptAssistResponse("En sajt med {namn} i titeln"),
    ).toBe("En sajt med {namn} i titeln");
    expect(
      parsePromptAssistResponse('Förklaring:\n```js\nconsole.log(1)\n```\noch en kontaktform'),
    ).toBe("Förklaring:\n```js\nconsole.log(1)\n```\noch en kontaktform");
    expect(parsePromptAssistResponse('Här är JSON:\n{"text":')).toBeNull();
  });

  it("does not silently clamp an oversized finished rewrite", () => {
    const prefix = "a".repeat(PROMPT_REWRITE_MAX_CHARS - 1);
    const oversized = `${prefix}😀tail`;
    const parsed = parsePromptAssistResponse(JSON.stringify({ text: oversized }));

    expect(parsed).toBe(oversized);
    expect(parsed).toContain("😀");
    expect(isPromptAssistRewriteOverCharLimit(parsed!)).toBe(true);
  });

  it("keeps normal rewrites unchanged at and below the writeback boundary", () => {
    const atBoundary = "ö".repeat(PROMPT_REWRITE_MAX_CHARS);
    expect(parsePromptAssistResponse(JSON.stringify({ text: atBoundary }))).toBe(atBoundary);
    expect(isPromptAssistRewriteOverCharLimit(atBoundary)).toBe(false);
    expect(parsePromptAssistResponse('{"text":"En vanlig rättning"}')).toBe("En vanlig rättning");
  });

  it("caps provider output at 8192 and uses the prompt_rewrite workload effort and Fast tier", () => {
    vi.stubEnv("OPENAI_SERVICE_TIER", "");
    vi.stubEnv("VERCEL_ENV", "production");
    try {
      expect(PROMPT_REWRITE_MAX_CHARS).toBe(8_000);
      expect(PROMPT_REWRITE_MAX_OUTPUT_TOKENS).toBe(8_192);
      // Fast (priority) per the manifest (owner decision 2026-12-10), on a
      // Vercel deployment only (owner decision 2026-12-11).
      expect(buildPromptAssistModelOptions("openai/gpt-6.2-sol")).toEqual({
        maxOutputTokens: PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
        providerOptions: { openai: { reasoningEffort: "low", serviceTier: "priority" } },
      });
      // Explicit registered overrides keep the workload effort, not the model minimum.
      expect(buildPromptAssistModelOptions("openai/gpt-6-luna")).toEqual({
        maxOutputTokens: PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
        providerOptions: { openai: { reasoningEffort: "low", serviceTier: "priority" } },
      });
      expect(buildPromptAssistModelOptions("openai/gpt-5.6-terra")).toEqual({
        maxOutputTokens: PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
        providerOptions: { openai: { reasoningEffort: "low", serviceTier: "priority" } },
      });
      // Unregistered legacy ids stay without an effort field; the tier still goes.
      expect(buildPromptAssistModelOptions("openai/gpt-5.4")).toEqual({
        maxOutputTokens: PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
        providerOptions: { openai: { serviceTier: "priority" } },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets a set OPENAI_SERVICE_TIER switch the prompt_rewrite Fast choice off", () => {
    vi.stubEnv("OPENAI_SERVICE_TIER", "default");
    try {
      expect(buildPromptAssistModelOptions("openai/gpt-6.2-sol")).toEqual({
        maxOutputTokens: PROMPT_REWRITE_MAX_OUTPUT_TOKENS,
        providerOptions: { openai: { reasoningEffort: "low" } },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
