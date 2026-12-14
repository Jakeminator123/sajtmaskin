import { describe, expect, it, vi } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, jsonSchema, stepCountIs, streamText, tool } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV3 } from "ai/test";

import {
  STREAM_INCOMPLETE_CODE,
  STREAM_INCOMPLETE_SV,
} from "@/lib/providers/own-engine/provider-error-messages";
import { runWithGenerationWork } from "./generation-work";
import { createPlanModeStream } from "./plan-mode-stream";
import { parseSSEBuffer } from "./sse-parser";
import { computeStreamPhaseTiming, createCodeGenSSEStream } from "./stream-format";

type StreamPart = {
  type: string;
  text?: string;
  textDelta?: string;
  reasoning?: string;
  reasoningDelta?: string;
  error?: unknown;
  toolName?: string;
  toolCallId?: string;
  id?: string;
  delta?: string;
  args?: Record<string, unknown>;
  input?: unknown;
  inputText?: string;
  inputTextDelta?: string;
  finishReason?: string | null;
  usage?: { inputTokens: number | undefined; outputTokens: number | undefined };
};

function createResult(parts: StreamPart[]) {
  return {
    fullStream: (async function* () {
      for (const part of parts) {
        yield part;
      }
    })(),
    usage: Promise.resolve({ inputTokens: 11, outputTokens: 7 }),
  };
}

async function collectFromReadableStream(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<{ event: string; data: unknown }> = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSSEBuffer(buffer);
    events.push(...parsed.events);
    buffer = parsed.remaining;
  }

  if (buffer.trim()) {
    const parsed = parseSSEBuffer(`${buffer}\n`);
    events.push(...parsed.events);
  }

  return events;
}

async function collectEvents(parts: StreamPart[], options?: { thinking?: boolean }) {
  const stream = createCodeGenSSEStream(createResult(parts), {
    meta: { chatId: "chat_test" },
    thinking: options?.thinking,
  });
  return collectFromReadableStream(stream);
}

function generationDonePayload(events: Array<{ event: string; data: unknown }>) {
  const generationDoneProgress = events.find(
    (event) =>
      event.event === "progress" &&
      typeof event.data === "object" &&
      event.data !== null &&
      (event.data as Record<string, unknown>).step === "generation" &&
      (event.data as Record<string, unknown>).phase === "done",
  );
  return generationDoneProgress?.data as Record<string, unknown> | undefined;
}

describe("createCodeGenSSEStream", () => {
  it.each([true, false])("preserves SDK 6 plan input with final tool-call=%s", async (withFinalCall) => {
    const plan = { title: "Plan", steps: [{ title: "Build", description: "Keep this step" }] };
    const parts: StreamPart[] = [
      { type: "tool-input-start", id: "call_plan", toolName: "emitPlanArtifact" },
      { type: "tool-input-delta", id: "call_plan", delta: JSON.stringify(plan) },
      { type: "tool-input-end", id: "call_plan" },
      ...(withFinalCall ? [{ type: "tool-call", toolCallId: "call_plan", toolName: "emitPlanArtifact", input: plan }] : []),
      { type: "finish", finishReason: "tool-calls" },
    ];
    const persistAssistantSummary = vi.fn().mockResolvedValue(undefined);
    const stream = createPlanModeStream({
      pipelineStream: createCodeGenSSEStream(createResult(parts)),
      meta: {},
      resolvePlanArtifact: (_text, artifact) => artifact,
      persistAssistantSummary,
      buildDonePayload: () => ({}),
      commitCredits: async () => undefined,
    });
    const events = await collectFromReadableStream(stream);
    const calls = events.filter((event) => event.event === "tool-call");
    expect(calls).toHaveLength(1);
    expect(calls[0].data).toMatchObject({ toolCallId: "call_plan", args: plan });
    expect(persistAssistantSummary.mock.calls[0]?.[0]).toEqual(plan);
  });

  it("keeps interleaved SDK 6 tool buffers separate", async () => {
    const events = await collectEvents([
      { type: "tool-input-start", id: "a", toolName: "inspect" },
      { type: "tool-input-start", id: "b", toolName: "inspect" },
      { type: "tool-input-delta", id: "a", delta: '{"path":"a"}' },
      { type: "tool-input-delta", id: "b", delta: '{"path":"b"}' },
      { type: "tool-call", toolCallId: "a", toolName: "inspect", input: { path: "a" } },
    ]);
    expect(events.filter((event) => event.event === "tool-call").map((event) => event.data))
      .toEqual([
        { toolName: "inspect", toolCallId: "a", args: { path: "a" } },
        { toolName: "inspect", toolCallId: "b", args: { path: "b" } },
      ]);
  });

  it("does not expose an unmapped provider diagnostic in SSE", async () => {
    const events = await collectEvents([{ type: "error", error: new Error("Failed query: secret-prompt sk-proj-secret0123456789") }]);
    const errors = events.filter((event) => event.event === "error");
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toMatch(/secret-prompt|sk-proj/);
    expect(errors[0].data).toMatchObject({ message: "Stream error" });
  });
  it("propagates consumer cancellation through abort controller", async () => {
    const abortController = new AbortController();
    const stream = createCodeGenSSEStream(createResult([{ type: "start" }]), {
      abortController,
    });

    const reader = stream.getReader();
    await reader.cancel("test-cancel");

    expect(abortController.signal.aborted).toBe(true);
  });

  it("rebuilds streamed tool input into a tool-call event", async () => {
    const events = await collectEvents([
      {
        type: "tool-input-start",
        toolName: "suggestIntegration",
        toolCallId: "tool-1",
      },
      {
        type: "tool-input-delta",
        toolName: "suggestIntegration",
        toolCallId: "tool-1",
        inputTextDelta: '{"name":"Supabase","provider":"supabase",',
      },
      {
        type: "tool-input-delta",
        toolName: "suggestIntegration",
        toolCallId: "tool-1",
        inputTextDelta:
          '"envVars":["SUPABASE_URL","SUPABASE_ANON_KEY"],"reason":"Store leads"}',
      },
      {
        type: "tool-call",
        toolName: "suggestIntegration",
        toolCallId: "tool-1",
      },
    ]);

    const toolEvent = events.find((event) => event.event === "tool-call");
    expect(toolEvent).toBeTruthy();
    expect(toolEvent?.data).toEqual({
      toolName: "suggestIntegration",
      toolCallId: "tool-1",
      args: {
        name: "Supabase",
        provider: "supabase",
        envVars: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
        reason: "Store leads",
      },
    });
  });

  it("flushes buffered tool input even if the tool-call event never arrives", async () => {
    const events = await collectEvents([
      {
        type: "tool-input-start",
        toolName: "requestEnvVar",
        toolCallId: "tool-2",
      },
      {
        type: "tool-input-delta",
        toolName: "requestEnvVar",
        toolCallId: "tool-2",
        inputTextDelta: '{"key":"SUPABASE_SERVICE_ROLE_KEY","description":"Admin writes"}',
      },
    ]);

    const toolEvent = events.find((event) => event.event === "tool-call");
    expect(toolEvent?.data).toEqual({
      toolName: "requestEnvVar",
      toolCallId: "tool-2",
      args: {
        key: "SUPABASE_SERVICE_ROLE_KEY",
        description: "Admin writes",
      },
    });

    const doneEvent = events.at(-1);
    expect(doneEvent?.event).toBe("done");
  });

  it("uses monotonic fallback keys for tool calls without toolCallId", async () => {
    const events = await collectEvents([
      {
        type: "tool-input-start",
        toolName: "requestEnvVar",
      },
      {
        type: "tool-input-delta",
        toolName: "requestEnvVar",
        inputTextDelta: '{"key":"FIRST"}',
      },
      {
        type: "tool-call",
        toolName: "requestEnvVar",
      },
      {
        type: "tool-input-start",
        toolName: "requestEnvVar",
      },
      {
        type: "tool-input-delta",
        toolName: "requestEnvVar",
        inputTextDelta: '{"key":"SECOND"}',
      },
      {
        type: "tool-call",
        toolName: "requestEnvVar",
      },
    ]);

    const toolEvents = events.filter((event) => event.event === "tool-call");
    expect(toolEvents).toHaveLength(2);
    expect(toolEvents[0]?.data).toEqual({
      toolName: "requestEnvVar",
      toolCallId: "tool:requestEnvVar:1",
      args: {
        key: "FIRST",
      },
    });
    expect(toolEvents[1]?.data).toEqual({
      toolName: "requestEnvVar",
      toolCallId: "tool:requestEnvVar:2",
      args: {
        key: "SECOND",
      },
    });
  });

  it("emits progress and an explicit silent-output error when no text events arrive", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "reasoning-start" },
      { type: "reasoning-end" },
      { type: "finish" },
    ]);

    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).step === "generation" &&
          (event.data as Record<string, unknown>).phase === "start",
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).phase === "empty-output",
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.event === "error" &&
          typeof event.data === "object" &&
          event.data !== null &&
          String((event.data as Record<string, unknown>).message).includes("no text events"),
      ),
    ).toBe(true);
    expect(events.at(-1)?.event).toBe("done");
  });

  // Prod 2026-07-28: a revoked OPENAI_API_KEY surfaced as a bare message
  // string, so nothing downstream could tell an account failure apart from a
  // model that answered nothing — and the user was charged for it.
  it("forwards the provider's verdict (code + fault) on an error part, not just a message", async () => {
    const apiError = Object.assign(new Error("Incorrect API key provided: sk-proj-***abcd"), {
      statusCode: 401,
    });

    const events = await collectEvents([
      { type: "start" },
      { type: "error", error: apiError },
      { type: "finish" },
    ]);

    const errorEvent = events.find(
      (event) =>
        event.event === "error" &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as Record<string, unknown>).providerFault === true,
    );

    expect(errorEvent).toBeDefined();
    const data = errorEvent?.data as Record<string, unknown>;
    expect(String(data.message)).toMatch(/hos Sajtmaskin, inte hos dig/);
    expect(data.permanent).toBe(true);
    // The raw provider text echoes the key's tail — it must not reach the chat.
    expect(String(data.message)).not.toMatch(/sk-proj/);
  });

  // Codex P1 on #641: the diagnosis above is worthless if the generic
  // empty-output error follows it. The client keeps only the LAST error event
  // and throws it on the versionless `done`, so a trailing generic line
  // silently replaces "your API key is invalid" with "no text events".
  it("does not bury the provider diagnosis under the generic empty-output error", async () => {
    const apiError = Object.assign(new Error("Incorrect API key provided"), { statusCode: 401 });

    const events = await collectEvents([
      { type: "start" },
      { type: "error", error: apiError },
      { type: "finish" },
    ]);

    const errorEvents = events.filter((event) => event.event === "error");
    expect(errorEvents).toHaveLength(1);

    const last = errorEvents.at(-1)?.data as Record<string, unknown>;
    expect(String(last.message)).toMatch(/hos Sajtmaskin, inte hos dig/);
    expect(String(last.message)).not.toMatch(/no text events/i);

    // The phase itself is still reported — only the competing error is gone.
    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          (event.data as Record<string, unknown>).phase === "empty-output",
      ),
    ).toBe(true);
  });

  // A `done` after a provider abort/error let the caller persist partial
  // output as a normal version; without it the caller's no-done fallback
  // stores it as failed verification (`recoveredAfterStreamAbort`).
  it("ends without done after a provider abort mid-content", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "text-delta", textDelta: "<main>Hel" },
      { type: "abort" },
    ]);

    expect(events.some((event) => event.event === "error")).toBe(true);
    expect(events.some((event) => event.event === "done")).toBe(false);
  });

  it("ends without done after a provider error without a clean finish", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "text-delta", textDelta: "<main>Hel" },
      { type: "error", error: new Error("upstream reset") },
      { type: "finish", finishReason: "error" },
    ]);

    expect(events.some((event) => event.event === "error")).toBe(true);
    expect(events.some((event) => event.event === "done")).toBe(false);
  });

  it.each([
    ["abort", [{ type: "start" }, { type: "abort" }]],
    [
      "provider error without clean finish",
      [
        { type: "start" },
        { type: "error", error: new Error("upstream reset") },
        { type: "finish", finishReason: "error" },
      ],
    ],
  ])("keeps done after an empty %s so empty-generation handling still runs", async (_name, parts) => {
    const events = await collectEvents(parts as StreamPart[]);

    expect(events.some((event) => event.event === "error")).toBe(true);
    expect(events.at(-1)?.event).toBe("done");
  });

  it("keeps done when the run finishes cleanly after a provider error", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "error", error: new Error("transient upstream blip") },
      { type: "text-delta", textDelta: "<main>Hello</main>" },
      { type: "finish", finishReason: "stop" },
    ]);

    expect(events.at(-1)?.event).toBe("done");
  });

  it("prefers aggregate totalUsage for done tokens and falls back to the last step", async () => {
    const stream = createCodeGenSSEStream(
      {
        fullStream: (async function* () {
          yield { type: "text-delta", text: "ok" };
          yield { type: "finish", finishReason: "stop" };
        })(),
        usage: Promise.resolve({ inputTokens: 20, outputTokens: 6 }),
        totalUsage: Promise.resolve({ inputTokens: 30, outputTokens: 10 }),
      },
      { meta: { chatId: "chat_test" } },
    );
    const preferred = await collectFromReadableStream(stream);
    expect(preferred.find((event) => event.event === "done")?.data).toEqual({
      promptTokens: 30,
      completionTokens: 10,
    });

    const fallback = await collectEvents([
      { type: "text-delta", text: "ok" },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(fallback.find((event) => event.event === "done")?.data).toEqual({
      promptTokens: 11,
      completionTokens: 7,
    });
  });

  it("still explains a genuinely silent stream when no provider error was seen", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "reasoning-start" },
      { type: "reasoning-end" },
      { type: "finish" },
    ]);

    const errorEvents = events.filter((event) => event.event === "error");
    expect(errorEvents).toHaveLength(1);
    expect(String((errorEvents[0]?.data as Record<string, unknown>).message)).toMatch(
      /no text events/i,
    );
  });

  it("emits generation done progress with stream timing metrics", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "reasoning-start" },
      { type: "reasoning-delta", reasoningDelta: "thinking..." },
      { type: "text-start" },
      { type: "text-delta", textDelta: "<main>Hello</main>" },
      { type: "finish" },
    ]);

    const payload = generationDonePayload(events);
    expect(payload).toBeTruthy();
    expect(typeof payload?.durationMs).toBe("number");
    expect(typeof payload?.waitMs).toBe("number");
    expect(typeof payload?.reasoningMs).toBe("number");
    expect(typeof payload?.outputMs).toBe("number");
    expect(Number(payload?.durationMs ?? -1)).toBeGreaterThanOrEqual(0);
    expect(Number(payload?.waitMs ?? -1)).toBeGreaterThanOrEqual(0);
    expect(Number(payload?.reasoningMs ?? -1)).toBeGreaterThanOrEqual(0);
    expect(Number(payload?.outputMs ?? -1)).toBeGreaterThanOrEqual(0);
  });

  it("keeps wait + reasoning + output within a small tolerance of durationMs", async () => {
    const stream = createCodeGenSSEStream(
      {
        fullStream: (async function* () {
          yield { type: "start" };
          await new Promise((resolve) => setTimeout(resolve, 40));
          yield { type: "reasoning-start" };
          yield { type: "reasoning-delta", reasoningDelta: "plan" };
          await new Promise((resolve) => setTimeout(resolve, 40));
          yield { type: "text-start" };
          yield { type: "text-delta", textDelta: "<main>Hello</main>" };
          await new Promise((resolve) => setTimeout(resolve, 30));
          yield { type: "finish" };
        })(),
        usage: Promise.resolve({ inputTokens: 11, outputTokens: 7 }),
      },
      { meta: { chatId: "chat_test" }, thinking: true },
    );
    const events = await collectFromReadableStream(stream);
    const payload = generationDonePayload(events);
    const durationMs = Number(payload?.durationMs ?? -1);
    const waitMs = Number(payload?.waitMs ?? -1);
    const reasoningMs = Number(payload?.reasoningMs ?? -1);
    const outputMs = Number(payload?.outputMs ?? -1);
    expect(waitMs).toBeGreaterThanOrEqual(20);
    expect(reasoningMs).toBeGreaterThanOrEqual(20);
    expect(outputMs).toBeGreaterThanOrEqual(10);
    expect(Math.abs(waitMs + reasoningMs + outputMs - durationMs)).toBeLessThan(40);
  });

  it("reports reasoningMs as 0 when the stream has no reasoning tokens", async () => {
    const stream = createCodeGenSSEStream(
      {
        fullStream: (async function* () {
          yield { type: "start" };
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield { type: "text-start" };
          yield { type: "text-delta", textDelta: "<main>Hello</main>" };
          await new Promise((resolve) => setTimeout(resolve, 30));
          yield { type: "finish" };
        })(),
        usage: Promise.resolve({ inputTokens: 11, outputTokens: 7 }),
      },
      { meta: { chatId: "chat_test" } },
    );
    const events = await collectFromReadableStream(stream);
    const payload = generationDonePayload(events);
    const durationMs = Number(payload?.durationMs ?? -1);
    const waitMs = Number(payload?.waitMs ?? -1);
    const reasoningMs = Number(payload?.reasoningMs ?? -1);
    const outputMs = Number(payload?.outputMs ?? -1);
    expect(reasoningMs).toBe(0);
    expect(waitMs).toBeGreaterThanOrEqual(30);
    expect(outputMs).toBeGreaterThanOrEqual(10);
    expect(Math.abs(waitMs + reasoningMs + outputMs - durationMs)).toBeLessThan(40);
  });

  it("strips leaked leading thinking blocks when thinking is disabled", async () => {
    const events = await collectEvents(
      [
        { type: "start" },
        { type: "text-start" },
        { type: "text-delta", textDelta: "<Thinking>\nprivate chain" },
        {
          type: "text-delta",
          textDelta: " details</Thinking>\n```tsx file=\"app/page.tsx\"\nexport default function Page() { return null; }\n```",
        },
        { type: "finish" },
      ],
      { thinking: false },
    );

    const contentText = events
      .filter((event) => event.event === "content")
      .map((event) =>
        typeof event.data === "object" && event.data !== null
          ? String((event.data as Record<string, unknown>).text ?? "")
          : "",
      )
      .join("");

    expect(contentText).not.toContain("<Thinking>");
    expect(contentText).not.toContain("private chain");
    expect(contentText).toContain("```tsx file=\"app/page.tsx\"");
  });

  it("invokes onAccumulatedThinking with the joined reasoning text before stream end", async () => {
    let captured: string | null | undefined = undefined;
    let capturedBeforeDone = false;
    const stream = createCodeGenSSEStream(
      createResult([
        { type: "start" },
        { type: "reasoning-start" },
        { type: "reasoning-delta", reasoningDelta: "First, " },
        { type: "reasoning-delta", reasoningDelta: "second." },
        { type: "text-start" },
        { type: "text-delta", textDelta: "ok" },
        { type: "finish" },
      ]),
      {
        thinking: true,
        meta: { chatId: "chat_test" },
        onAccumulatedThinking: (text) => {
          captured = text;
          capturedBeforeDone = true;
        },
      },
    );

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sawDone = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSSEBuffer(buffer);
      buffer = parsed.remaining;
      for (const evt of parsed.events) {
        if (evt.event === "done") {
          sawDone = true;
          // The producer must have already invoked the callback by the
          // time consumers see `done`, otherwise downstream finalize
          // would persist `null` for thinking.
          expect(captured).toBe("First, second.");
        }
      }
    }
    expect(sawDone).toBe(true);
    expect(capturedBeforeDone).toBe(true);
    expect(captured).toBe("First, second.");
  });

  it("invokes onAccumulatedThinking with null when the user hides the summary, even if the provider sends one", async () => {
    let captured: string | null | undefined = "untouched";
    const stream = createCodeGenSSEStream(
      createResult([
        { type: "start" },
        { type: "reasoning-delta", reasoningDelta: "Provider summary." },
        { type: "text-start" },
        { type: "text-delta", textDelta: "ok" },
        { type: "finish" },
      ]),
      {
        thinking: false,
        meta: { chatId: "chat_test" },
        onAccumulatedThinking: (text) => {
          captured = text;
        },
      },
    );
    const reader = stream.getReader();
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
    expect(captured).toBeNull();
  });

  it("keeps leading thinking-tagged text when thinking is enabled", async () => {
    const events = await collectEvents(
      [
        { type: "start" },
        { type: "text-start" },
        {
          type: "text-delta",
          textDelta: "<Thinking>\nprivate chain</Thinking>\nVisible output",
        },
        { type: "finish" },
      ],
      { thinking: true },
    );

    const contentText = events
      .filter((event) => event.event === "content")
      .map((event) =>
        typeof event.data === "object" && event.data !== null
          ? String((event.data as Record<string, unknown>).text ?? "")
          : "",
      )
      .join("");

    expect(contentText).toContain("<Thinking>");
    expect(contentText).toContain("Visible output");
  });

  it("surfaces a length-truncated stream as output_truncated and skips normal finalization", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "finish", finishReason: "length" },
    ]);

    const truncationError = events.find(
      (event) =>
        event.event === "error" &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as Record<string, unknown>).code === "output_truncated",
    );
    expect(truncationError).toBeTruthy();
    expect((truncationError?.data as Record<string, unknown>).finishReason).toBe("length");

    const truncatedProgress = events.find(
      (event) =>
        event.event === "progress" &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as Record<string, unknown>).phase === "truncated-output",
    );
    expect(truncatedProgress).toBeTruthy();
    expect((truncatedProgress?.data as Record<string, unknown>).finishReason).toBe("length");

    // The truncation path returns early: no normal success/done finalization.
    expect(events.some((event) => event.event === "done")).toBe(false);
    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).phase === "done",
      ),
    ).toBe(false);
  });

  it("runs the normal success path for a non-truncated stream (no false-positive output_truncated)", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "text-start" },
      { type: "text-delta", textDelta: "<main>Hello</main>" },
      { type: "finish", finishReason: "stop" },
    ]);

    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).step === "generation" &&
          (event.data as Record<string, unknown>).phase === "done",
      ),
    ).toBe(true);
    expect(events.at(-1)?.event).toBe("done");

    expect(
      events.some(
        (event) =>
          event.event === "error" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).code === "output_truncated",
      ),
    ).toBe(false);
    expect(
      events.some(
        (event) =>
          event.event === "progress" &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as Record<string, unknown>).phase === "truncated-output",
      ),
    ).toBe(false);
  });

  it("prefers the truncation path when a stream has content but finishReason=length", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "text-start" },
      { type: "text-delta", textDelta: "<main>partial output" },
      { type: "finish", finishReason: "length" },
    ]);

    const truncationError = events.find(
      (event) =>
        event.event === "error" &&
        typeof event.data === "object" &&
        event.data !== null &&
        (event.data as Record<string, unknown>).code === "output_truncated",
    );
    expect(truncationError).toBeTruthy();
    expect((truncationError?.data as Record<string, unknown>).finishReason).toBe("length");
    expect(events.some((event) => event.event === "done")).toBe(false);
  });
});

describe("computeStreamPhaseTiming", () => {
  it("assigns the long gap before first token to waitMs so phases sum to duration", () => {
    // Prod 2026-08-14: 337 s stream reported as reasoning 0.3s + output 0.4s.
    const timing = computeStreamPhaseTiming({
      streamStartedAt: 0,
      firstReasoningTokenAt: 336_300,
      firstContentTokenAt: 336_600,
      streamEndedAt: 337_000,
    });
    expect(timing).toEqual({
      waitMs: 336_300,
      reasoningMs: 300,
      outputMs: 400,
      durationMs: 337_000,
    });
    expect(timing.waitMs + timing.reasoningMs + timing.outputMs).toBe(timing.durationMs);
    // The old two-phase calculator would have reported 700 ms of 337 s.
    expect(timing.reasoningMs + timing.outputMs).toBe(700);
    expect(timing.waitMs).toBeGreaterThan(timing.reasoningMs + timing.outputMs);
  });

  it("keeps reasoningMs at 0 when thinking produced no reasoning tokens", () => {
    const timing = computeStreamPhaseTiming({
      streamStartedAt: 0,
      firstReasoningTokenAt: null,
      firstContentTokenAt: 50_000,
      streamEndedAt: 80_000,
    });
    expect(timing.reasoningMs).toBe(0);
    expect(timing.waitMs).toBe(50_000);
    expect(timing.outputMs).toBe(30_000);
    expect(timing.waitMs + timing.reasoningMs + timing.outputMs).toBe(timing.durationMs);
  });

  it("gives the whole stream to waitMs when no tokens arrived", () => {
    const timing = computeStreamPhaseTiming({
      streamStartedAt: 1_000,
      firstReasoningTokenAt: null,
      firstContentTokenAt: null,
      streamEndedAt: 6_000,
    });
    expect(timing).toEqual({
      waitMs: 5_000,
      reasoningMs: 0,
      outputMs: 0,
      durationMs: 5_000,
    });
  });

  it("counts leftover stream as reasoning when content never started", () => {
    const timing = computeStreamPhaseTiming({
      streamStartedAt: 0,
      firstReasoningTokenAt: 1_000,
      firstContentTokenAt: null,
      streamEndedAt: 10_000,
    });
    expect(timing).toEqual({
      waitMs: 1_000,
      reasoningMs: 9_000,
      outputMs: 0,
      durationMs: 10_000,
    });
  });
});


describe("provider execution cancellation", () => {
  it("keeps execution pending after cancel until the provider iterator actually exits", async () => {
    let finishProvider!: () => void;
    const provider = new Promise<void>((resolve) => { finishProvider = resolve; });
    const abortController = new AbortController();
    const executionFinished = vi.fn();
    await runWithGenerationWork(async (completion) => {
      const stream = createCodeGenSSEStream({
        fullStream: (async function* () {
          await provider;
          yield { type: "abort" };
        })(),
        usage: Promise.resolve({ inputTokens: 11, outputTokens: 7 }),
      }, { abortController });
      const execution = completion()!.then(executionFinished);
      await stream.cancel("client disconnected");
      expect(abortController.signal.aborted).toBe(true);
      expect(executionFinished).not.toHaveBeenCalled();
      finishProvider();
      await execution;
      expect(executionFinished).toHaveBeenCalledOnce();
    });
  });
});

// Granskningsfynd N1 på #2115: when OpenAI answers 429 or 5xx as the stream
// starts, the AI SDK tries three times and leaves an `AI_RetryError` without
// `cause` or status. The attempts sit in `lastError` and `errors`.
describe("createCodeGenSSEStream with a real streamText that exhausts its retries", () => {
  it.each([
    [503, "Service Unavailable"],
    [429, "Rate limit reached"],
  ])("marks %i on every attempt as a provider fault", async (statusCode, message) => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        throw new APICallError({
          message,
          url: "https://api.openai.com/v1/responses",
          requestBodyValues: {},
          statusCode,
          isRetryable: true,
          responseHeaders: { "retry-after-ms": "1" },
        });
      },
    });
    const result = streamText({ model, prompt: "x", onError: () => {} });
    const events = await collectFromReadableStream(
      createCodeGenSSEStream(result, { meta: { chatId: "chat_test" } }),
    );
    expect(calls).toBe(3);
    const faults = events.filter(
      (event) => event.event === "error" && (event.data as Record<string, unknown>).providerFault === true,
    );
    expect(faults).toHaveLength(1);
    expect(String((faults[0].data as Record<string, unknown>).message)).toMatch(/hos Sajtmaskin, inte hos dig/);
  });
});

// Granskningsfynd P1 på #2120: the formatter tells our network apart from the
// customer's turn with its own flag; `providerFault` (and so the credits) is
// unchanged.
describe("createCodeGenSSEStream flags our network on an error event", () => {
  it("fetch failed as the stream starts carries infrastructureFault, not providerFault", async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => {
        throw new APICallError({
          message: "Cannot connect to API: fetch failed", url: "https://api.openai.com/v1/responses",
          requestBodyValues: {}, isRetryable: true,
          cause: new TypeError("fetch failed", {
            cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
          }),
          responseHeaders: { "retry-after-ms": "1" },
        });
      },
    });
    const result = streamText({ model, prompt: "x", onError: () => {} });
    const events = await collectFromReadableStream(
      createCodeGenSSEStream(result, { meta: { chatId: "chat_test" } }),
    );
    const errors = events.filter((event) => event.event === "error").map((event) => event.data as Record<string, unknown>);
    expect(errors.some((data) => data.infrastructureFault === true)).toBe(true);
    expect(errors.some((data) => data.providerFault === true)).toBe(false);
  });

  it("a refused request carries neither flag", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "error", error: Object.assign(new Error("Invalid value"), { statusCode: 400 }) },
      { type: "finish" },
    ]);
    const errors = events.filter((event) => event.event === "error").map((event) => event.data as Record<string, unknown>);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((data) => "infrastructureFault" in data)).toBe(false);
  });
});

// Bygge B2 on preview 2026-12-11: after tool calls the next request stopped
// before OpenAI's final event. The AI SDK then reports finishReason "other"
// with no token counts, and the run ended with no error and no code.
describe("createCodeGenSSEStream recognizes a stream that stopped before the final event", () => {
  const EMPTY_V3_USAGE = {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  };
  const v3Usage = (input: number, output: number) => ({
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: 0 },
  });
  const modelStep = (parts: unknown[]) => ({
    stream: convertArrayToReadableStream([{ type: "stream-start", warnings: [] }, ...parts] as never[]),
  });
  const toolStep = () => modelStep([
    { type: "tool-call", toolCallId: "call_1", toolName: "browseUiRecipes", input: "{}" },
    { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: v3Usage(900, 40) },
  ]);
  /** What the OpenAI provider's flush sends when `response.completed` never came. */
  const interruptedStep = () => modelStep([
    { type: "finish", finishReason: { unified: "other", raw: undefined }, usage: EMPTY_V3_USAGE },
  ]);
  const cleanEmptyStep = () => modelStep([
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: v3Usage(500, 0) },
  ]);
  const runCodegen = (steps: Array<ReturnType<typeof modelStep>>) => {
    const result = streamText({
      model: new MockLanguageModelV3({ doStream: steps as never }),
      prompt: "bygg en sida",
      tools: {
        browseUiRecipes: tool({
          description: "recipes",
          inputSchema: jsonSchema<Record<string, never>>({ type: "object", properties: {} }),
          execute: async () => ({ recipes: [] }),
        }),
      },
      stopWhen: stepCountIs(4),
      onError: () => {},
    });
    return collectFromReadableStream(createCodeGenSSEStream(result, { meta: { chatId: "chat_b2" } }));
  };
  const errorsOf = (events: Array<{ event: string; data: unknown }>) =>
    events.filter((event) => event.event === "error").map((event) => event.data as Record<string, unknown>);

  // Ägarbeslut 2026-12-12: an interrupted provider stream is our fault, so
  // the payload carries the catalog's `providerFault`, like any provider error.
  const incomplete = { code: STREAM_INCOMPLETE_CODE, message: STREAM_INCOMPLETE_SV, providerFault: true };

  it("sends its own code and the Swedish text after tool calls, and still ends with done", async () => {
    const events = await runCodegen([toolStep(), interruptedStep()]);
    expect(errorsOf(events)).toEqual([incomplete]);
    expect(events.at(-1)?.event).toBe("done");
  });

  it("still ends with done after a step that wrote code, so finalize can save it", async () => {
    const codeStep = () => modelStep([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hej</main>}\n```' },
      { type: "text-end", id: "t1" },
      { type: "tool-call", toolCallId: "call_1", toolName: "browseUiRecipes", input: "{}" },
      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: v3Usage(900, 40) },
    ]);
    const events = await runCodegen([codeStep(), interruptedStep()]);
    expect(events.some((event) => event.event === "content")).toBe(true);
    expect(errorsOf(events)).toEqual([incomplete]);
    expect(events.at(-1)?.event).toBe("done");
  });

  it("replaces the English silent-output text when no tool was called", async () => {
    const events = await runCodegen([interruptedStep()]);
    expect(errorsOf(events)).toEqual([incomplete]);
    expect(JSON.stringify(events)).not.toMatch(/Model produced no text events/);
  });

  it("keeps a clean empty ending with the final event as before", async () => {
    expect(errorsOf(await runCodegen([toolStep(), cleanEmptyStep()]))).toEqual([]);
    expect(errorsOf(await runCodegen([cleanEmptyStep()]))).toEqual([
      { message: "Model produced no text events (silent output). No code was emitted for this run.", silentModel: true },
    ]);
  });

  // A question to the customer ends the stream in its own step by design.
  it("leaves a last step that ended on a tool call alone", async () => {
    const none = { inputTokens: undefined, outputTokens: undefined };
    const events = await collectEvents([
      { type: "start-step" },
      { type: "tool-call", toolCallId: "q1", toolName: "askClarifyingQuestion", input: { question: "Vilken färg?" } },
      { type: "finish-step", finishReason: "other", usage: none },
      { type: "finish", finishReason: "other" },
    ]);
    expect(errorsOf(events)).toEqual([]);
  });

  // Plan mode skips its charge on any error event (`plan-mode-stream.ts`).
  it("never reports it in plan mode", async () => {
    const none = { inputTokens: undefined, outputTokens: undefined };
    const events = await collectFromReadableStream(createCodeGenSSEStream(createResult([
      { type: "start-step" },
      { type: "finish-step", finishReason: "other", usage: none },
      { type: "finish", finishReason: "other" },
    ]), { usagePhase: "planner" }));
    expect(errorsOf(events).some((data) => data.code === STREAM_INCOMPLETE_CODE)).toBe(false);
  });

  // The real OpenAI provider over a fake fetch: the stream either reaches
  // `response.completed` or simply ends. Only the second is an interruption.
  describe("with the real OpenAI Responses provider", () => {
    const sse = (chunks: unknown[]) => chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
    const created = { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-test" } };
    const completed = {
      type: "response.completed",
      response: { incomplete_details: null, usage: { input_tokens: 500, output_tokens: 0 } },
    };
    const runOpenAI = (body: string) => {
      const openai = createOpenAI({
        apiKey: "sk-test",
        fetch: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
      });
      const result = streamText({ model: openai.responses("gpt-test"), prompt: "bygg en sida", onError: () => {} });
      return collectFromReadableStream(createCodeGenSSEStream(result, { meta: { chatId: "chat_openai" } }));
    };

    it("reports a body that ends before response.completed", async () => {
      const codes = errorsOf(await runOpenAI(sse([created]))).map((data) => data.code);
      expect(codes).toEqual([STREAM_INCOMPLETE_CODE]);
    });

    it("leaves a completed empty answer as before", async () => {
      const codes = errorsOf(await runOpenAI(sse([created, completed]))).map((data) => data.code);
      expect(codes).toEqual([undefined]);
    });

    // An unknown incomplete reason also maps to "other", but the final event
    // came and carried the token counts.
    it("leaves an answer that ended with its final event for an unknown reason as before", async () => {
      const incomplete = {
        type: "response.incomplete",
        response: { incomplete_details: { reason: "unknown_reason" }, usage: { input_tokens: 500, output_tokens: 0 } },
      };
      const codes = errorsOf(await runOpenAI(sse([created, incomplete]))).map((data) => data.code);
      expect(codes).toEqual([undefined]);
    });
  });
});
