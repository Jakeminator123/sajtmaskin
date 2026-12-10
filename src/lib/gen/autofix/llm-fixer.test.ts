import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

const streamTextMock = vi.hoisted(() => vi.fn());
const getOpenAIModelMock = vi.hoisted(() => vi.fn(() => ({ id: "mock-model" })));
const devLogAppendMock = vi.hoisted(() => vi.fn());
const recordLlmUsageMock = vi.hoisted(() => vi.fn());

vi.mock("ai", () => ({
  streamText: streamTextMock,
}));

vi.mock("../models", () => ({
  getOpenAIModel: getOpenAIModelMock,
  isAnthropicModel: (id: string) => id.startsWith("claude-"),
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: devLogAppendMock,
}));

vi.mock("@/lib/observability/llm-usage", () => ({
  recordLlmUsage: recordLlmUsageMock,
}));

import { fixerFeasibleMaxOutputTokens, runLlmFixer } from "./llm-fixer";
import { AUTOFIX_MAX_OUTPUT_TOKENS, LLM_FIXER_TIMEOUT_MS } from "../defaults";

describe("runLlmFixer merge behavior", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
    getOpenAIModelMock.mockClear();
    devLogAppendMock.mockReset();
    recordLlmUsageMock.mockReset();
    // These cases check the effort. The fixer's Fast tier from the manifest is
    // covered in src/lib/ai-models/workload-service-tier.test.ts.
    vi.stubEnv("OPENAI_SERVICE_TIER", "default");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("merges fixed files deterministically by parsed path", async () => {
    const original = [
      '```tsx file="app/page.tsx"',
      "export default function Page(){ return <div>Old</div>; }",
      "```",
      "",
      '```tsx file="app/layout.tsx"',
      "export default function Layout({ children }: { children: React.ReactNode }) {",
      "  return <html><body>{children}</body></html>;",
      "}",
      "```",
    ].join("\n");

    const llmOutput = [
      '```tsx file="app/page.tsx"',
      "export default function Page(){ return <main>New</main>; }",
      "```",
      "",
      '```ts file="lib/constants.ts"',
      "export const SITE_NAME = 'Sajtmaskin';",
      "```",
    ].join("\n");

    streamTextMock.mockReturnValue({
      text: Promise.resolve(llmOutput),
    });

    const result = await runLlmFixer(original, ["app/page.tsx:1:1 broken"], {
      requiredFiles: ["app/page.tsx"],
    });

    expect(result.success).toBe(true);
    expect(result.fixedFiles).toEqual(["app/page.tsx", "lib/constants.ts"]);
    expect(result.fixedContent).toContain('```tsx file="app/page.tsx"');
    expect(result.fixedContent).toContain("return <main>New</main>");
    expect(result.fixedContent).toContain('```tsx file="app/layout.tsx"');
    expect(result.fixedContent).toContain('```ts file="lib/constants.ts"');
  });

  it("falls back to serialized fixed files when original content is not parseable", async () => {
    const llmOutput = [
      '```tsx file="app/page.tsx"',
      "export default function Page(){ return <main />; }",
      "```",
    ].join("\n");
    streamTextMock.mockReturnValue({
      text: Promise.resolve(llmOutput),
    });

    const result = await runLlmFixer("not-a-codeproject", ["app/page.tsx:1:1 broken"]);

    expect(result.success).toBe(true);
    expect(result.fixedContent).toBe(llmOutput);
  });

  it("passes structured diagnostics and prioritized files into the fixer prompt", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve([
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <main />; }",
        "```",
      ].join("\n")),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      [
        'app/page.tsx:4:7 Expected "as" but found "{"',
        "[build] app/page.tsx:4 Build failed near unexpected token",
      ],
      {
        requiredFiles: ["app/page.tsx", "components/site-header.tsx"],
      },
    );

    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            content: expect.stringContaining("Primary blocking diagnostics:"),
          }),
        ],
      }),
    );
    const prompt = streamTextMock.mock.calls[0]?.[0]?.messages?.[0]?.content as string;
    expect(prompt).toContain('1. app/page.tsx:4:7 Expected "as" but found "{"');
    expect(prompt).toContain("Additional repair context (may explain the root cause):");
    expect(prompt).toContain("- [build] app/page.tsx:4 Build failed near unexpected token");
    expect(prompt).toContain("Files that likely need edits first:");
    expect(prompt).toContain("- app/page.tsx");
    expect(prompt).toContain("- components/site-header.tsx");
  });

  it("forces reasoningEffort none for gpt-5.6 when thinking is off", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve([
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <main />; }",
        "```",
      ].join("\n")),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
      { model: "gpt-5.6-sol", thinking: false },
    );

    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: {
          openai: { reasoningEffort: "none" },
        },
      }),
    );
  });

  it("uses low, not none, for GPT-6.1 Sol when the manifest left effort unset", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        [
          '```tsx file="app/page.tsx"',
          "export default function Page(){ return <main />; }",
          "```",
        ].join("\n"),
      ),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
      { model: "gpt-6.2-sol", thinking: false },
    );

    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerOptions: { openai: { reasoningEffort: "low" } } }),
    );
  });

  it("honors an explicit manifest effort for gpt-5.6 when thinking is off (ägarbeslut 2026-09-01)", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        [
          '```tsx file="app/page.tsx"',
          "export default function Page(){ return <main />; }",
          "```",
        ].join("\n"),
      ),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
      { model: "gpt-5.6-sol", thinking: false, reasoningEffort: "high" },
    );

    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: {
          openai: { reasoningEffort: "high" },
        },
      }),
    );
  });

  it("caps maxOutputTokens to what the fixer timeout can produce", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve([
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <main />; }",
        "```",
      ].join("\n")),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
    );

    const expected = fixerFeasibleMaxOutputTokens(AUTOFIX_MAX_OUTPUT_TOKENS);
    expect(expected).toBeLessThan(AUTOFIX_MAX_OUTPUT_TOKENS);
    expect(expected).toBeLessThanOrEqual(Math.floor((LLM_FIXER_TIMEOUT_MS / 1000) * 150));
    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: expected }),
    );
  });

  it("does not inject openai providerOptions for non-5.6 models when thinking is off", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve([
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <main />; }",
        "```",
      ].join("\n")),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
      { model: "gpt-5.4", thinking: false },
    );

    const call = streamTextMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.providerOptions).toBeUndefined();
  });

  it("aliases gpt-5.3-codex and clamps none to Sol's low before usage", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        [
          '```tsx file="app/page.tsx"',
          "export default function Page(){ return <main />; }",
          "```",
        ].join("\n"),
      ),
      usage: Promise.resolve({ inputTokens: 3, outputTokens: 4 }),
    });

    await runLlmFixer(
      [
        '```tsx file="app/page.tsx"',
        "export default function Page(){ return <div>broken</div> }",
        "```",
      ].join("\n"),
      ["app/page.tsx:1:1 broken"],
      { model: "gpt-5.3-codex", thinking: false, reasoningEffort: "none" },
    );

    expect(getOpenAIModelMock).toHaveBeenCalledWith("gpt-6.2-sol");
    expect(streamTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: { openai: { reasoningEffort: "low" } },
      }),
    );
    expect(recordLlmUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "fixer", model: "gpt-6.2-sol" }),
    );
  });

  it("rejects a copied // ... unchanged stub so merge keeps the original file", async () => {
    const originalBody = "export const keep = true;\nexport const note = 'ok';";
    const original = ['```ts file="app/page.ts"', originalBody, "```"].join("\n");
    const llmOutput = [
      '```ts file="app/page.ts"',
      originalBody,
      "// ... unchanged",
      "```",
    ].join("\n");
    streamTextMock.mockReturnValue({
      text: Promise.resolve(llmOutput),
    });

    const result = await runLlmFixer(original, ["app/page.ts:1:1 broken"]);

    expect(result.success).toBe(false);
    expect(result.incompleteFiles[0]?.reason).toBe("ellipsis_or_rest_unchanged_tail");
    expect(result.fixedContent).toContain(originalBody);
    expect(result.fixedContent).not.toContain("// ... unchanged");
  });

  it("reports incomplete repair files and keeps the original response atomic", async () => {
    const originalLong = "export const longText = `" + "a".repeat(300) + "`;";
    const original = [
      '```ts file="app/page.ts"',
      originalLong,
      "```",
    ].join("\n");
    const llmOutput = [
      '```ts file="app/page.ts"',
      "export const longText = `unclosed;",
      "```",
      '```ts file="components/new.ts"',
      "export const newComponent = true;",
      "```",
    ].join("\n");
    streamTextMock.mockReturnValue({
      text: Promise.resolve(llmOutput),
    });

    const result = await runLlmFixer(original, ["app/page.ts:1:1 broken"]);

    expect(result.success).toBe(false);
    expect(result.partial).toBe(true);
    expect(result.incompleteFiles).toHaveLength(1);
    expect(result.incompleteFiles[0]?.reason).toBe("invalid_syntax");
    expect(result.fixedFiles).toEqual([]);
    expect(result.fixedContent).toBe(original);
    expect(devLogAppendMock).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "llm_fixer_partial_response",
        totalFixedFilesAttempted: 2,
      }),
    );
  });
});
