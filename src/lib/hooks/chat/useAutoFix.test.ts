import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { summarizeVersionLogsForAutoFix, useAutoFix } from "./useAutoFix";
import type { SendMessageOutcome } from "./types";

/**
 * Autofix ignores the outcome (its own surface is the chat), but the contract
 * requires one — these mocks stand in for a send that started a generation.
 */
const STARTED: SendMessageOutcome = { status: "started", via: "stream" };
const EXECUTION = {
  agentCustomerTurnId: "turn-tenn", agentActionId: "action-repair", baseActionId: "action-original",
  attemptId: "action-repair", trigger: "automatic",
} as const;

describe("summarizeVersionLogsForAutoFix", () => {
  it("prioritizes blocking diagnostics and removes noisy success/info logs", () => {
    const diagnostics = summarizeVersionLogsForAutoFix([
      {
        level: "info",
        category: "render-telemetry",
        message: "Preview rendered successfully (own-engine)",
      },
      {
        level: "warning",
        category: "seo",
        message: "SEO review hittade 5 launch-varning(ar).",
        meta: { issues: ["Missing robots", "Missing sitemap"] },
      },
      {
        level: "error",
        category: "quality-gate:build",
        message: "build failed (exit 1)",
        meta: {
          output:
            "app/page.tsx:29:6 JSX element 'div' has no corresponding closing tag.\napp/page.tsx:273:2 '</' expected.",
        },
      },
      {
        level: "error",
        category: "preview",
        message: "preview compilation failed",
        meta: {
          previewCode: "preview_compile_error",
          previewStage: "preview-script",
          message:
            "Preview compilation failed for generated code.\n- app/page.tsx: L29:6 JSX element 'div' has no corresponding closing tag.",
        },
      },
    ]);

    expect(diagnostics).toContain("[quality-gate:build] build failed (exit 1)");
    expect(
      diagnostics.some((entry) => entry.includes("JSX element 'div' has no corresponding closing tag")),
    ).toBe(true);
    expect(diagnostics).toContain("[preview] preview compilation failed");
    expect(diagnostics).toContain(
      "[preview:preview_compile_error] Previewn kunde inte kompilera genererad kod.",
    );
    expect(diagnostics).toContain("[preview:stage] preview-script");
    expect(diagnostics.some((entry) => entry.includes("Preview rendered successfully"))).toBe(false);
    expect(diagnostics.some((entry) => entry.startsWith("[seo]"))).toBe(false);
  });

  it("treats syntax diagnostics as blocking autofix context", () => {
    const diagnostics = summarizeVersionLogsForAutoFix([
      {
        level: "error",
        category: "syntax",
        message: "Syntax validation left blocking errors before preflight/preview.",
        meta: {
          syntaxStatus: "failed",
          errorsBefore: 3,
          errorsAfter: 2,
          earlyStopReason: "no_improvement",
        },
      },
      {
        level: "warning",
        category: "seo",
        message: "SEO review hittade 1 launch-varning(ar).",
      },
    ]);

    expect(diagnostics).toContain("[syntax] Syntax validation left blocking errors before preflight/preview.");
    expect(diagnostics.some((entry) => entry.startsWith("[seo]"))).toBe(false);
  });

  it("keeps script-in-React postcheck lines and drops the summary bag", () => {
    const diagnostics = summarizeVersionLogsForAutoFix([
      {
        level: "warning",
        category: "product_postcheck.summary",
        message: "F2 Product Postcheck found 2 warning(s).",
      },
      {
        level: "warning",
        category: "product_postcheck.console_error",
        message: "Encountered a script tag while rendering React component.",
      },
      {
        level: "warning",
        category: "product_postcheck.runtime_crash",
        message: "Next.js-felöverlägg visas — previewen kraschade vid körning.",
      },
      {
        level: "warning",
        category: "product_postcheck.hydration_dom_loss",
        message: "En server-renderad CTA försvann efter hydrering.",
      },
      {
        level: "warning",
        category: "preview:client-error",
        message: "Hydration failed because the server rendered HTML didn't match the client.",
        meta: { kind: "uncaught" },
      },
      {
        level: "warning",
        category: "seo",
        message: "SEO review hittade 1 launch-varning(ar).",
      },
    ]);

    expect(diagnostics).toContain(
      "[product_postcheck.console_error] Encountered a script tag while rendering React component.",
    );
    expect(diagnostics).toContain(
      "[product_postcheck.runtime_crash] Next.js-felöverlägg visas — previewen kraschade vid körning.",
    );
    expect(diagnostics).toContain(
      "[product_postcheck.hydration_dom_loss] En server-renderad CTA försvann efter hydrering.",
    );
    expect(diagnostics).toContain(
      "[preview:client-error] Hydration failed because the server rendered HTML didn't match the client.",
    );
    expect(diagnostics.some((entry) => entry.includes("Postcheck found"))).toBe(false);
    expect(diagnostics.some((entry) => entry.startsWith("[seo]"))).toBe(false);
  });
});

// Taken läses ur NEXT_PUBLIC_AUTOFIX_MAX_PER_CHAT/_REASON när modulen laddas
// (förval 3 och 1). `vitest.setup.ts` tömmer dem, så testerna nedan prövar
// alltid förvalet i stället för att hoppas över när skalet har en override.

// Mutable `/readiness` response info read by the shared fetch mock below, so a
// test can drive `isVersionUnderServerRepair` through the real nested response
// shape: `{ success, readiness: { info: { lifecycleStatus, lifecycleStage } } }`.
// Default is a non-repair state so existing tests behave exactly as before
// (autofix proceeds).
let readinessInfo: {
  lifecycleStatus?: string | null;
  lifecycleStage?: string | null;
} = { lifecycleStatus: "draft", lifecycleStage: "design" };

describe("useAutoFix", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    readinessInfo = { lifecycleStatus: "draft", lifecycleStage: "design" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        // Check `/readiness` before `/versions`: the readiness URL is
        // `.../readiness?versionId=...` and must not be captured by a looser
        // substring match.
        if (url.includes("/readiness")) {
          return new Response(
            JSON.stringify({ success: true, readiness: { info: readinessInfo } }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        if (url.includes("/versions")) {
          return new Response(
            JSON.stringify({
              versions: [{ id: "ver_failed", createdAt: "2026-03-31T00:00:00.000Z" }],
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        if (url.includes("/error-log")) {
          return new Response(JSON.stringify({ logs: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses only the verified revision's repair diagnosis and keeps the customer turn", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1", versionId: "ver_failed", reasons: ["openclaw_requested_repair"], manual: true,
        postBuildRepair: { filesRevision: "rev-b", diagnosis: "CURRENT_B: app/page.tsx saknar SignalPanel.", execution: EXECUTION },
        repair: { previousVersionErrors: ["OLDER_A: typografi"], scaffoldRetry: { suggestedScaffoldId: "landing-page", reason: "Older scaffold retry" } },
        meta: { previousVersionId: "ver_older", agentCustomerTurnId: "turn-tenn", agentActionId: "action-repair" },
      });
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining("CURRENT_B"),
      expect.objectContaining({
        engineBaseVersionIdOverride: "ver_failed", postBuildRepairFilesRevision: "rev-b",
        postBuildRepairExecution: EXECUTION, agentCustomerTurnId: "turn-tenn", agentActionId: "action-repair",
      }),
    );
    expect(JSON.stringify(sendMessage.mock.calls[0])).not.toMatch(/OLDER_A|scaffoldIdOverride/);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/error-log"))).toBe(false);
  });

  it("stops a post-build repair without a concrete diagnosis", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const onComplete = vi.fn();
    const { result } = renderHook(() => useAutoFix(sendMessage));
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1", versionId: "ver_failed", reasons: ["openclaw_requested_repair"],
        postBuildRepair: { filesRevision: "rev-b", diagnosis: " ", execution: EXECUTION }, onComplete,
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith(null);
  });

  it("preserves the first customer repair order through the autofix send", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));
    const buildOrder = {
      originalCustomerPrompt: "Visa en signalpanel.",
      agentCustomerTurnId: "turn-tenn",
      agentActionId: "first-repair",
    };
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1", versionId: "ver_failed", reasons: ["openclaw_requested_repair"], manual: true,
        meta: { agentCustomerTurnId: buildOrder.agentCustomerTurnId, agentActionId: buildOrder.agentActionId },
        buildOrder,
      });
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("AUTO-FIX REQUEST"),
      expect.objectContaining({ buildOrder, engineBaseVersionIdOverride: "ver_failed" }),
    );
  });

  // SM-201, SM-215: only the builder's own automatic fix asks the server to
  // verify it as system-started; a click, Alina's order and a post-build
  // repair never do. The server decides either way.
  it.each([
    ["the automatic CSS fix", { reasons: ["css errors"] }, true],
    ["a click on «Kör autofix»", { reasons: ["css errors"], manual: true }, false],
    // The server verifies CSS errors only; another automatic reason would get 409.
    ["another automatic reason", { reasons: ["preview error"] }, false],
    ["Alina's first repair order", {
      reasons: ["openclaw_requested_repair"],
      buildOrder: { originalCustomerPrompt: "Visa en signalpanel.", agentCustomerTurnId: "turn-tenn", agentActionId: "first" },
    }, false],
  ])("asks for a system autofix only for %s", async (_label, payload, expected) => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));
    await act(async () => {
      result.current.autoFixHandlerRef.current({ chatId: "chat_1", versionId: "ver_failed", ...payload });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledOnce();
    const options = (sendMessage.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(options.systemAutofix === true).toBe(expected);
  });

  it("pins autofix follow-ups to the failing version and preserves scaffold retry overrides", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
        repair: {
          scaffoldRetry: {
            suggestedScaffoldId: "landing-page",
            reason: "repair suggested scaffold swap",
          },
        },
      });
    });

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        engineBaseVersionIdOverride: "ver_failed",
        scaffoldModeOverride: "manual",
        scaffoldIdOverride: "landing-page",
      }),
    );
  });

  it("skips a scheduled autofix when the active chat changed since scheduling (#8)", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    // Active chat is now a DIFFERENT chat than the payload's chat.
    const { result } = renderHook(() => useAutoFix(sendMessage, () => "chat_other"));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("still sends when the active chat matches the payload chat (#8 control)", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage, () => "chat_1"));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it(
    "dedupes a mixed install+typecheck autofix against a later typecheck-only event",
    async () => {
      const sendMessage = vi.fn(async () => STARTED);
      const { result } = renderHook(() => useAutoFix(sendMessage));

      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: ["install failed", "typecheck failed"],
          repair: {
            qualityGate: [
              { check: "install", exitCode: 1, output: "npm ERR! peer dependency" },
              { check: "typecheck", exitCode: 2, output: "TS2307: missing module" },
            ],
          },
        });
        await vi.runAllTimersAsync();
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: ["typecheck failed"],
          repair: {
            qualityGate: [
              { check: "typecheck", exitCode: 2, output: "TS2307: missing module" },
            ],
          },
        });
        await vi.runAllTimersAsync();
      });

      expect(sendMessage).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps install-only autofix dedupe stable", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    for (const output of ["npm ERR! peer dependency", "npm ERR! resolution failed"]) {
      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: [`install failed: ${output}`],
          repair: {
            qualityGate: [{ check: "install", exitCode: 1, output }],
          },
        });
        await vi.runAllTimersAsync();
      });
    }

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("skips when the user switches chat while the guard requests are in flight (Codex P1)", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    let activeChat = "chat_1";
    const baseFetch = globalThis.fetch;
    // Flip the active chat when the `/readiness` guard request fires: that
    // request runs INSIDE the timer callback, after the pre-await active-chat
    // sample — so only the post-await re-check can catch the switch.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/readiness")) activeChat = "chat_other";
        return baseFetch(input);
      }),
    );
    const { result } = renderHook(() => useAutoFix(sendMessage, () => activeChat));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("never schedules an autofix while a generation stream is active (fast-edit guard)", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() =>
      useAutoFix(sendMessage, () => "chat_1", () => true),
    );

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("skips a scheduled autofix when a generation starts while the guards are in flight", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    let generationActive = false;
    const baseFetch = globalThis.fetch;
    // The user submits a prompt while the timer callback's guard requests are
    // running: flip the flag when `/readiness` fires so only the post-await
    // re-check can catch it.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/readiness")) generationActive = true;
        return baseFetch(input);
      }),
    );
    const { result } = renderHook(() =>
      useAutoFix(sendMessage, () => "chat_1", () => generationActive),
    );

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("cancelPendingAutoFix drops a scheduled-but-not-sent autofix (user prompt supersedes)", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    // Cancel before the schedule timer fires (the user sent a new prompt).
    act(() => {
      result.current.cancelPendingAutoFix();
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(sendMessage).not.toHaveBeenCalled();

    // The in-flight gate was released by the cancel: a NEW autofix event
    // (e.g. from the next generation's post-check) still goes through.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["typecheck failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("cancelPendingAutoFix during the async prelude prevents a stale scheduled fix (Bugbot)", async () => {
    // The user submits a new prompt WHILE this autofix is still in its async
    // prelude (in-flight gate set, schedule timer NOT yet armed) — here modelled
    // by firing cancel when the prelude's `/versions` freshness guard runs.
    // The old cancel only cleared an already-armed timer, so the prelude went on
    // to arm a stale timer that fired ~1.5–4s later. The cancel-generation guard
    // must make the prelude bail before scheduling.
    const sendMessage = vi.fn(async () => STARTED);
    let cancel: (() => void) | null = null;
    let firedCancel = false;
    const baseFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (!firedCancel && String(input).includes("/versions")) {
          firedCancel = true;
          cancel?.();
        }
        return baseFetch(input);
      }),
    );
    const { result } = renderHook(() => useAutoFix(sendMessage));
    cancel = result.current.cancelPendingAutoFix;

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["build failed"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    // No stale fix fired despite the head not advancing.
    expect(sendMessage).not.toHaveBeenCalled();

    // The in-flight gate was still released: a fresh autofix proceeds normally.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["typecheck failed"],
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("does not start a second autofix while one is still in flight (no overlap)", async () => {
    let releaseFirst: (() => void) | null = null;
    const sendMessage = vi.fn(
      () =>
        new Promise<SendMessageOutcome>((resolve) => {
          // The first send hangs until released; later sends resolve at once.
          if (!releaseFirst) releaseFirst = () => resolve(STARTED);
          else resolve(STARTED);
        }),
    );
    const { result } = renderHook(() => useAutoFix(sendMessage));

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["first reason"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // A second, distinct autofix arrives while the first is still streaming.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["second reason"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    // The in-flight gate blocked it — still only one send.
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Releasing the first lets a later autofix proceed normally.
    await act(async () => {
      releaseFirst?.();
      await vi.runAllTimersAsync();
    });
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["third reason"],
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("does not let a rapid duplicate event burn a chat-cap slot", async () => {
    let releaseFirst: (() => void) | null = null;
    const sendMessage = vi.fn(
      () =>
        new Promise<SendMessageOutcome>((resolve) => {
          if (!releaseFirst) releaseFirst = () => resolve(STARTED);
          else resolve(STARTED);
        }),
    );
    const { result } = renderHook(() => useAutoFix(sendMessage));

    // First event starts and hangs mid-send.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["reason A"],
      });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    // Second event fires while first is in flight → dropped without consuming
    // the cap (the old code counted it even though it never sent).
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["reason B"],
      });
      await vi.runAllTimersAsync();
    });
    await act(async () => {
      releaseFirst?.();
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Because the dropped event never consumed the cap, two further distinct
    // reasons still fit under MAX_AUTOFIX_PER_CHAT (3): total real sends = 3.
    for (const reason of ["reason C", "reason D"]) {
      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: [reason],
        });
        await vi.runAllTimersAsync();
      });
    }
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });

  it("manual autofix bypasses the per-chat and per-reason caps but still sends", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    // Drive the per-chat cap to MAX (3) with distinct automatic reasons.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: [`auto reason ${i}`],
        });
        await vi.runAllTimersAsync();
      });
    }
    expect(sendMessage).toHaveBeenCalledTimes(3);

    // A 4th automatic event (distinct reason) is blocked by the chat cap.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["auto reason blocked"],
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(3);

    // A manual trigger — even reusing an already-attempted reason — bypasses
    // both the chat cap and the per-reason cap and actually sends.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["auto reason 0"],
        manual: true,
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(4);
  });

  it("manual sends do not consume the automatic per-chat budget", async () => {
    const sendMessage = vi.fn(async () => STARTED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    // One manual fix first.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["manual reason"],
        manual: true,
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // The full automatic budget (3) must still be available afterwards.
    for (const reason of ["auto 0", "auto 1", "auto 2"]) {
      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: [reason],
        });
        await vi.runAllTimersAsync();
      });
    }
    // 1 manual + 3 automatic — the manual one did not eat an automatic slot.
    expect(sendMessage).toHaveBeenCalledTimes(4);
  });

  // Ägarbeslut 2026-12-12 («ja 2»): once the server refused a repair of this
  // version past the two free ones, no automatic fix sends again (no loop);
  // a customer-started fix still reaches the server, which offers the paid repair.
  it("stops automatic fixes of a version the server refused at the free-repair cap", async () => {
    const REFUSED: SendMessageOutcome = { status: "rejected", reason: "repair_cap_reached", turnRecorded: false };
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => REFUSED);
    const { result } = renderHook(() => useAutoFix(sendMessage));

    await act(async () => {
      result.current.autoFixHandlerRef.current({ chatId: "chat_1", versionId: "ver_failed", reasons: ["build failed"] });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.autoFixHandlerRef.current({ chatId: "chat_1", versionId: "ver_failed", reasons: ["typecheck failed"] });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1", versionId: "ver_failed", reasons: ["typecheck failed"], manual: true,
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  // SM-204: the version repair cap's refusal (SM-200) is remembered too, until
  // the cap lifts, so the automatic fix neither retries nor shows it again.
  it("SM-204: stops automatic fixes of a version whose repair cap holds, until reopensAt", async () => {
    vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));
    const CAPPED: SendMessageOutcome = {
      status: "rejected", reason: "quality_gate_version_repair_cap", turnRecorded: false,
      reopensAt: "2026-12-14T12:00:00.000Z",
    };
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => CAPPED);
    const { result } = renderHook(() => useAutoFix(sendMessage));
    const fix = (reason: string, manual = false) => act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1", versionId: "ver_failed", reasons: [reason], ...(manual && { manual: true }),
      });
      await vi.runAllTimersAsync();
    });

    await fix("build failed");
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await fix("typecheck failed");
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // A click still reaches the server, which answers with the same cap.
    await fix("typecheck failed", true);
    expect(sendMessage).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date("2026-12-14T11:59:00.000Z"));
    await fix("lint failed");
    expect(sendMessage).toHaveBeenCalledTimes(2);

    sendMessage.mockResolvedValue(STARTED);
    vi.setSystemTime(new Date("2026-12-14T12:00:01.000Z"));
    await fix("lint failed");
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });

  it("does not get stuck 'busy' when a pending timer is cancelled by re-render", async () => {
    const sendMessage1 = vi.fn(async () => STARTED);
    const sendMessage2 = vi.fn(async () => STARTED);
    const { result, rerender } = renderHook(({ send }) => useAutoFix(send), {
      initialProps: { send: sendMessage1 },
    });

    // Schedule an autofix but DON'T let the timer fire yet.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["reason A"],
      });
    });

    // A sendMessage-identity change re-runs the effect; its cleanup cancels the
    // still-pending timer (whose callback would otherwise have released the gate).
    await act(async () => {
      rerender({ send: sendMessage2 });
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(sendMessage1).not.toHaveBeenCalled();

    // The hook must NOT be stuck busy: a new autofix still proceeds.
    await act(async () => {
      result.current.autoFixHandlerRef.current({
        chatId: "chat_1",
        versionId: "ver_failed",
        reasons: ["reason B"],
      });
      await vi.runAllTimersAsync();
    });
    expect(sendMessage2).toHaveBeenCalledTimes(1);
  });

  // Regression coverage for the `/readiness` shape bug: the guard read a
  // top-level `verificationState` that the route never returns, so it never
  // fired. These drive it through the real nested
  // `readiness.info.lifecycleStatus/Stage` shape.
  describe("server-repair guard (isVersionUnderServerRepair)", () => {
    async function triggerAutoFixOnce(sendMessage: () => Promise<SendMessageOutcome>) {
      const { result } = renderHook(() => useAutoFix(sendMessage));
      await act(async () => {
        result.current.autoFixHandlerRef.current({
          chatId: "chat_1",
          versionId: "ver_failed",
          reasons: ["build failed"],
        });
      });
      await act(async () => {
        await vi.runAllTimersAsync();
      });
    }

    it.each([
      ["repairing", "design"],
      ["repairing", "integrations"],
      ["repair_available", "design"],
      ["repair_available", "integrations"],
      ["verifying", "integrations"],
    ])(
      "bails out when a server repair/verify is in progress (status=%s, stage=%s)",
      async (lifecycleStatus, lifecycleStage) => {
        readinessInfo = { lifecycleStatus, lifecycleStage };
        const sendMessage = vi.fn(async () => STARTED);
        await triggerAutoFixOnce(sendMessage);
        expect(sendMessage).not.toHaveBeenCalled();
      },
    );

    it("does NOT bail on a pending F2/design row (status=verifying, stage=design)", async () => {
      // F2 design rows skip server-verify and sit in `verifying` while merely
      // pending — blocking here would permanently disable client autofix on F2.
      readinessInfo = { lifecycleStatus: "verifying", lifecycleStage: "design" };
      const sendMessage = vi.fn(async () => STARTED);
      await triggerAutoFixOnce(sendMessage);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it.each([["promoted"], ["draft"], ["failed"]])(
      "does NOT bail when lifecycleStatus=%s (no active server repair)",
      async (lifecycleStatus) => {
        readinessInfo = { lifecycleStatus, lifecycleStage: "integrations" };
        const sendMessage = vi.fn(async () => STARTED);
        await triggerAutoFixOnce(sendMessage);
        expect(sendMessage).toHaveBeenCalledTimes(1);
      },
    );

    it("does NOT bail when the readiness payload is missing info (fail-open)", async () => {
      readinessInfo = {};
      const sendMessage = vi.fn(async () => STARTED);
      await triggerAutoFixOnce(sendMessage);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });
});
