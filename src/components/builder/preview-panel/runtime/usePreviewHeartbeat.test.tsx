import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type HeartbeatResult = { status: number | null; data: { ok: boolean; reason?: string } | null };
type HibernateResult = { ok: boolean; hibernated?: boolean; reason?: string };

const postPreviewHeartbeat = vi.hoisted(() =>
  vi.fn(async (): Promise<HeartbeatResult> => ({ status: 200, data: { ok: true } })),
);
const postPreviewHibernate = vi.hoisted(() =>
  vi.fn(async (): Promise<HibernateResult> => ({ ok: true, hibernated: true })),
);

vi.mock("@/lib/builder/preview-session/api", () => ({
  postPreviewHeartbeat,
  postPreviewHibernate,
}));

import { usePreviewHeartbeat } from "./usePreviewHeartbeat";

/** Default delay before a hidden tab asks the host to hibernate (10 min). */
const HIDDEN_DELAY_MS = 600_000;
const BEAT_MS = 25_000;
const HOUR_MS = 3_600_000;

let visibility: DocumentVisibilityState = "visible";

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function renderLivePreview() {
  return renderHook(() =>
    usePreviewHeartbeat({
      chatId: "chat_1",
      versionId: "v1",
      previewUrl: "https://preview.example.fly.dev/chat_1",
      activePreviewSessionId: "ps_shared",
      activePreviewLifecycleToken: "life-old",
      previewLifecycle: "live",
    }),
  );
}

describe("usePreviewHeartbeat hibernation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lets the effects mount (viewer id) without advancing any timer. */
  async function flush() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  function renderPreview(initial: { isGenerating?: boolean; versionId?: string; token?: string } = {}) {
    return renderHook(
      (props: { isGenerating?: boolean; versionId?: string; token?: string }) =>
        usePreviewHeartbeat({
          chatId: "chat_1",
          versionId: props.versionId ?? "v1",
          previewUrl: "https://preview.example.fly.dev/chat_1",
          activePreviewSessionId: "ps_shared",
          // An explicit `token: undefined` is session meta that is not hydrated.
          activePreviewLifecycleToken: "token" in props ? props.token : "life-old",
          previewLifecycle: "live",
          isGenerating: props.isGenerating,
        }),
      { initialProps: initial },
    );
  }

  it("does not hibernate on pagehide, so a reload finds the machine running (SM-163)", async () => {
    renderLivePreview();

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS);
    });

    expect(postPreviewHibernate).not.toHaveBeenCalled();
  });

  it("hibernates a tab that stays hidden, carrying the rendered lifecycle token", async () => {
    renderLivePreview();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS - 1);
    });
    expect(postPreviewHibernate).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(postPreviewHibernate).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat_1",
      versionId: "v1",
      previewSessionId: "ps_shared",
      lifecycleToken: "life-old",
      keepalive: true,
    });
  });

  it("does not hibernate a tab that comes back before the delay", async () => {
    renderLivePreview();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS / 2);
      setVisibility("visible");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS);
    });

    expect(postPreviewHibernate).not.toHaveBeenCalled();
  });

  it("stops the heartbeat once a hidden idle tab asks for hibernation, and resumes at once when visible", async () => {
    renderPreview();
    await flush();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS - 1);
    });
    // The hidden tab still beats until hibernation is requested.
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(23);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(postPreviewHibernate).toHaveBeenCalledOnce();
    const beatsAtHibernation = postPreviewHeartbeat.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAtHibernation);

    await act(async () => {
      setVisibility("visible");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAtHibernation + 1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 2);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAtHibernation + 3);
  });

  it("keeps beating in a hidden tab while a build runs, and stops when the build ends", async () => {
    const { rerender } = renderPreview({ isGenerating: true });
    await flush();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS + BEAT_MS * 10);
    });
    // Hibernation is still requested after the delay, as before this change.
    expect(postPreviewHibernate).toHaveBeenCalledOnce();
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(34);

    rerender({ isGenerating: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(34);
  });

  it("stops the heartbeat even when the hibernation request fails, and resumes when visible", async () => {
    postPreviewHibernate.mockResolvedValueOnce({ ok: false, reason: "hibernate_failed" });
    renderPreview();
    await flush();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS);
    });
    expect(postPreviewHibernate).toHaveBeenCalledOnce();
    const beatsAtHibernation = postPreviewHeartbeat.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAtHibernation);

    // React renders the un-parked state when the act scope ends.
    await act(async () => {
      setVisibility("visible");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAtHibernation + 2);
  });

  it("gives a new preview that arrives in a parked hidden tab its own heartbeat and countdown", async () => {
    const { rerender } = renderPreview();
    await flush();

    // Each act scope ends where React would render the parked state.
    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    const beatsWhileParked = postPreviewHeartbeat.mock.calls.length;
    expect(beatsWhileParked).toBe(24);

    rerender({ versionId: "v2", token: "life-new" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 2);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsWhileParked + 2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS - BEAT_MS * 2);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    expect(postPreviewHibernate).toHaveBeenCalledTimes(2);
    expect(postPreviewHibernate).toHaveBeenLastCalledWith(
      expect.objectContaining({ versionId: "v2", lifecycleToken: "life-new" }),
    );
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsWhileParked + 24);
  });

  it("backs off after 503 and 429 and returns to 25 s after a successful beat", async () => {
    postPreviewHeartbeat
      .mockResolvedValueOnce({ status: 503, data: { ok: false, reason: "session_store_unavailable" } })
      .mockResolvedValueOnce({ status: 429, data: null });
    renderPreview();
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(1); // 503 at 25 s

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(1); // 50 s: waiting

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(2); // 429 at 75 s, 50 s after the 503

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 3);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(2); // 100–150 s: waiting

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(3); // ok at 175 s, 100 s after the 429

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 2);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(5); // back to every 25 s
  });

  it("never stays parked in a visible tab, even when the session meta was briefly missing", async () => {
    const { rerender } = renderPreview();
    await flush();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOUR_MS);
    });
    expect(postPreviewHibernate).toHaveBeenCalledOnce();

    // The meta is undefined while the tab becomes visible, then comes back
    // with the same chat, version, session and token.
    rerender({ token: undefined });
    await act(async () => {
      setVisibility("visible");
    });
    rerender({ token: "life-old" });
    await flush();
    const beatsAfterReturn = postPreviewHeartbeat.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 2);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(beatsAfterReturn + 2);
  });

  it("gives a new preview identity its first beat after 25 s even after a 503/429 streak", async () => {
    postPreviewHeartbeat
      .mockResolvedValueOnce({ status: 503, data: { ok: false, reason: "session_store_unavailable" } })
      .mockResolvedValueOnce({ status: 429, data: null });
    const { rerender } = renderPreview();
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS * 3);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(2); // 503 at 25 s, 429 at 75 s

    rerender({ versionId: "v2", token: "life-new" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(3);
    expect(postPreviewHeartbeat).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: "v2" }));
  });

  it("clears every timer on unmount", async () => {
    const { unmount } = renderPreview();
    await flush();

    await act(async () => {
      setVisibility("hidden");
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HIDDEN_DELAY_MS + HOUR_MS);
    });
    expect(postPreviewHeartbeat).toHaveBeenCalledTimes(1);
    expect(postPreviewHibernate).not.toHaveBeenCalled();
  });
});
