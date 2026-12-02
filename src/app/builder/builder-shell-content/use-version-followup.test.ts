import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VersionStatus } from "@/lib/logging/event-bus-types";
import type { BuilderViewModel } from "../useBuilderPageController";
import { useShellVersionFollowup } from "./use-version-followup";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("build interaction lock", () => {
  it("keeps preview recovery and background verification apart from real build work", async () => {
    vi.useFakeTimers();
    const verifying: VersionStatus = {
      runId: "postcheck", phase: "verifying", previewBlocked: false, verificationBlocked: false,
      repairPassIndex: 0, lastBuildError: null, verifierOutcome: null, eventCount: 2, done: false, degradations: [],
    };
    let serverStatus = verifying;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ok: true, versionId: "v1", status: serverStatus,
    }))));

    const { result, rerender } = renderHook(
      ({ streaming }: { streaming: boolean }) => useShellVersionFollowup({
        chatId: "c1", activeVersionId: "v1", latestVersionId: "v1", versionStatusNonce: 0,
        effectiveVersionsList: [], previewLifecycle: "recovering", isAnyStreaming: streaming,
      } as unknown as BuilderViewModel),
      { initialProps: { streaming: false } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.isPreviewLoading).toBe(true);
    expect(result.current.activeVersionStatus).toBe("verifying");
    expect(result.current.isInteractionLocked).toBe(false);

    rerender({ streaming: true });
    expect(result.current.isInteractionLocked).toBe(true);

    // A reloaded/second tab has no local SSE row, but can still see an active build.
    serverStatus = { ...verifying, phase: "streaming", eventCount: 3 };
    rerender({ streaming: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.activeVersionStatus).toBe("generating");
    expect(result.current.isInteractionLocked).toBe(true);

    serverStatus = { ...verifying, phase: "done", eventCount: 4, done: true };
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.isInteractionLocked).toBe(false);
    expect(result.current.isPreviewLoading).toBe(true);
  });

  it.each(["v1", "v2"])("releases timed-out work on %s", async (latestVersionId) => {
    vi.useFakeTimers();
    const status: VersionStatus = {
      runId: "stalled", phase: "repairing", previewBlocked: false, verificationBlocked: false,
      repairPassIndex: 1, lastBuildError: null, verifierOutcome: null, eventCount: 2, done: false, degradations: [],
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const versionId = new URL(url, "http://localhost").searchParams.get("versionId");
      return new Response(JSON.stringify({
        ok: true, versionId,
        status: versionId === latestVersionId ? status : { ...status, phase: "done", done: true },
      }));
    }));

    const { result } = renderHook(() => useShellVersionFollowup({
      chatId: "c1", activeVersionId: "v1", latestVersionId, versionStatusNonce: 0,
      effectiveVersionsList: [{ id: latestVersionId, busStatus: status }],
      previewLifecycle: "recovering",
    } as unknown as BuilderViewModel));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.isInteractionLocked).toBe(true);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.isInteractionLocked).toBe(false);
  });
});

describe("read-only server completion observation", () => {
  it("refreshes late server status from the versions projection after stable polling stopped", async () => {
    vi.useFakeTimers();
    const green: VersionStatus = {
      runId: "root", phase: "done", previewBlocked: false, verificationBlocked: false,
      repairPassIndex: 0, lastBuildError: null, eventCount: 5, done: true,
      verifierOutcome: "passed", degradations: [],
    };
    const late: VersionStatus = {
      ...green, eventCount: 6,
      degradations: [{ kind: "product_postcheck_skipped", message: "Server postcheck pending" }],
    };
    let serverStatus = green;
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      ok: true, versionId: "v1", status: serverStatus,
    })));
    vi.stubGlobal("fetch", fetchMock);
    const sendMessage = vi.fn();
    const vm = (status: VersionStatus) => ({
      chatId: "c1", activeVersionId: "v1", latestVersionId: "v1",
      versionStatusNonce: 0, sendMessage,
      effectiveVersionsList: [{
        id: "v1", versionId: "v1", releaseState: "promoted",
        verificationState: "passed", busStatus: status,
      }],
    }) as unknown as BuilderViewModel;
    const { result, rerender } = renderHook(
      ({ status }) => useShellVersionFollowup(vm(status)),
      { initialProps: { status: green } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.activeVersionBusStatus?.degradations).toEqual([]);
    const stableCalls = fetchMock.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(fetchMock).toHaveBeenCalledTimes(stableCalls);
    serverStatus = late;
    await act(async () => { rerender({ status: late }); });
    expect(fetchMock).toHaveBeenCalledTimes(stableCalls + 1);
    expect(result.current.activeVersionBusStatus?.degradations).toEqual(late.degradations);
    expect(fetchMock.mock.calls.every(call => String(call[0]).includes("/version-status?"))).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
