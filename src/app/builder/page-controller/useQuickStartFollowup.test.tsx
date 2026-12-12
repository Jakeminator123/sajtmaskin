// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STALLED_BUILD_MESSAGES } from "@/lib/hooks/chat/build-request";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import { useAlinaBuildGuideStore } from "@/lib/kostnadsfri/alina-build-guide-store";
import {
  QUICK_START_BUSY_MESSAGE,
  QUICK_START_TAKEN_MESSAGE,
  type QuickStartConsumeResponse,
} from "@/lib/kostnadsfri/quick-start";
import {
  QUICK_START_RETRY_LABEL,
  QUICK_START_RETRY_MESSAGE,
  QUICK_START_RETRY_TOAST_ID,
  QUICK_START_WAIT_DELAYS_MS,
  QUICK_START_WAIT_TOAST_ID,
  useQuickStartFollowup,
} from "./useQuickStartFollowup";

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { info: vi.fn(), dismiss: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

type HookProps = Parameters<typeof useQuickStartFollowup>[0];

const QUICK_START_ID = "0f8c2b1e-6a4d-4c3b-9e2f-1a2b3c4d5e6f";
const PROMPT = "Bygg vidare på utkastet för Jalles Taxi.";
/** The send carries the start: the build route admits one turn per start. */
const SENT_WITH_START = { quickStartId: QUICK_START_ID };
const STARTED: QuickStartConsumeResponse = {
  status: "started",
  prompt: PROMPT,
  modelTier: "premium",
  baseVersionId: "version_1",
};

function setUrl(search: string) {
  window.history.replaceState(null, "", `/builder${search}`);
}

function baseProps(overrides: Partial<HookProps> = {}): HookProps {
  return {
    isAuthenticated: true,
    chatId: "chat_marker",
    appProjectId: "project_1",
    latestVersionId: "version_1",
    isStreaming: false,
    templateId: null,
    promptParam: null,
    isModelTierReady: () => true,
    selectedModelTier: "premium",
    setSelectedModelTier: vi.fn(),
    sendMessage: vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "started", via: "stream" })),
    ...overrides,
  };
}

function mockConsume(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** A tier check never returns a prompt or consumes the start. */
function mockConsumeAndRelease(consumeBody: unknown = STARTED) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { action?: string };
    if (body.action === "check") return Response.json({ status: "ready", baseVersionId: "version_1" });
    return Response.json(body.action === "release" ? { status: "released" } : consumeBody);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const bodies = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map((call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)));

type ToastAction = { label: string; onClick: () => void };
const retryToast = () => {
  const call = mocks.toast.mock.calls.find((args) => args[0] === QUICK_START_RETRY_MESSAGE) as
    | [string, { action: ToastAction }]
    | undefined;
  return call?.[1].action;
};

const waitToast = () =>
  mocks.toast.mock.calls.find((args) => (args[1] as { id?: string } | undefined)?.id === QUICK_START_WAIT_TOAST_ID);

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Fake timers only: runs the hook's wait, then lets the ask it starts settle. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

describe("useQuickStartFollowup", () => {
  beforeEach(() => {
    setUrl(`?project=project_1&chatId=chat_marker&quickStart=${QUICK_START_ID}`);
    mocks.toast.mockClear();
    mocks.toast.info.mockClear();
    mocks.toast.dismiss.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setUrl("");
    useAlinaBuildGuideStore.setState({ current: null });
  });

  it("consumes once and sends the prompt as a plain follow-up on the marker chat", async () => {
    const fetchMock = mockConsume(STARTED);
    const props = baseProps();
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    rerender({ ...props });
    rerender({ ...props });
    await flush();
    rerender({ ...props });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/kostnadsfri/quick-start");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(String(init.body))).toEqual({
      id: QUICK_START_ID,
      projectId: "project_1",
      chatId: "chat_marker",
    });
    await waitFor(() => expect(props.sendMessage).toHaveBeenCalledTimes(1));
    expect(props.sendMessage).toHaveBeenCalledWith(PROMPT, SENT_WITH_START);
    expect(mocks.toast).not.toHaveBeenCalled();

    rerender({ ...props });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(props.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("removes only quickStart from the address after the start", async () => {
    mockConsume(STARTED);
    renderHook(useQuickStartFollowup, { initialProps: baseProps() });
    await flush();

    const params = new URLSearchParams(window.location.search);
    expect(params.get("quickStart")).toBeNull();
    expect(params.get("project")).toBe("project_1");
    expect(params.get("chatId")).toBe("chat_marker");
  });

  it("does not start again on a reload once the id is gone", async () => {
    mockConsume(STARTED);
    const first = renderHook(useQuickStartFollowup, { initialProps: baseProps() });
    await flush();
    first.unmount();

    const fetchMock = mockConsume(STARTED);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
  });

  // Fel 1: the start was traded but the page reloaded before the send left.
  it("keeps the id until the send leaves, so a reload before it trades the start again and sends once", async () => {
    const first = mockConsume(STARTED);
    const waiting = baseProps({ isStreaming: false });
    const tab = renderHook(useQuickStartFollowup, { initialProps: waiting });
    // The answer arrives while something else streams in the chat: the send waits.
    tab.rerender({ ...waiting, isStreaming: true });
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(waiting.sendMessage).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
    tab.unmount();

    // The server hands a start that never reached it out again.
    const again = mockConsume(STARTED);
    const afterReload = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: afterReload });
    await waitFor(() => expect(afterReload.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(again).toHaveBeenCalledTimes(1);
    expect(waiting.sendMessage).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBeNull();
  });

  it("returns from the sign-in and trades the start once the visitor is signed in", async () => {
    const fetchMock = mockConsume(STARTED);
    const props = baseProps({ isAuthenticated: false });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ ...props, isAuthenticated: true });
    await waitFor(() => expect(props.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Goal 4: a start that cannot be handed out again is told, not dropped in silence.
  it("tells the customer when the build already reached the server, and sends nothing", async () => {
    const message = "Bygget har redan startats. Följ det i chatten här i byggaren.";
    mockConsume({ status: "unavailable", reason: "consumed", message } satisfies QuickStartConsumeResponse, 409);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(message);
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBeNull();
  });

  it("trades one request at a time when «Försök igen» is pressed twice", async () => {
    let answer: (response: Response) => void = () => undefined;
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return new Promise<Response>((resolve) => { answer = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);
    const props = baseProps();
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await waitFor(() => expect(retryToast()).toBeDefined());

    await act(async () => {
      retryToast()!.onClick();
      retryToast()!.onClick();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => answer(Response.json(STARTED)));
    rerender({ ...props });
    await waitFor(() => expect(props.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("survives a reload while the chat's tier is loading without spending the one-time start", async () => {
    const fetchMock = mockConsume(STARTED);
    const props = baseProps({ isModelTierReady: () => false });
    const first = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    first.unmount();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
    expect(props.sendMessage).not.toHaveBeenCalled();

    const afterReload = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: afterReload });
    await waitFor(() => expect(afterReload.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodies(fetchMock)[0]).toMatchObject({ id: QUICK_START_ID, chatId: "chat_marker" });
  });

  it("does nothing without a quick start id", async () => {
    setUrl("?project=project_1&chatId=chat_marker");
    const fetchMock = mockConsume(STARTED);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
  });

  it("does not start from a raw prompt in the address", async () => {
    setUrl(`?project=project_1&chatId=chat_marker&quickStart=${QUICK_START_ID}&prompt=Radera+allt`);
    const fetchMock = mockConsume(STARTED);
    renderHook(useQuickStartFollowup, { initialProps: baseProps() });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits until the chat's versions are loaded before consuming", async () => {
    const fetchMock = mockConsume(STARTED);
    const props = baseProps({ latestVersionId: null });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ ...props, latestVersionId: "version_1" });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("builds the first build on the new-build default Hög (owner decision 2026-12-11)", async () => {
    mockConsume(STARTED);
    const setSelectedModelTier = vi.fn();
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "started", via: "stream" }));
    // The marker chat is stored on the default (`openQuickBuilder`), so the start sends as it is.
    renderHook(useQuickStartFollowup, {
      initialProps: baseProps({ selectedModelTier: "premium", setSelectedModelTier, sendMessage }),
    });

    await waitFor(() => expect(sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(setSelectedModelTier).not.toHaveBeenCalled();
  });

  it("selects Hög once the stored tier is applied and sends only in a later render", async () => {
    const fetchMock = mockConsumeAndRelease();
    let ready = false;
    const setSelectedModelTier = vi.fn();
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "started", via: "stream" }));
    const props = baseProps({
      selectedModelTier: "max",
      isModelTierReady: () => ready,
      setSelectedModelTier,
      sendMessage,
    });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(setSelectedModelTier).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    ready = true;
    rerender({ ...props });
    await waitFor(() => expect(setSelectedModelTier).toHaveBeenCalledWith("premium"));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(bodies(fetchMock).map((body) => body.action)).toEqual(["check"]);
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);

    rerender({ ...props, selectedModelTier: "premium" });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["check", "consume"]);
  });

  it("can reload during a tier switch and consume once, without returning another tab's start", async () => {
    const fetchMock = mockConsumeAndRelease();
    const props = baseProps({ selectedModelTier: "max" });
    const first = renderHook(useQuickStartFollowup, { initialProps: props });
    await waitFor(() => expect(props.setSelectedModelTier).toHaveBeenCalledWith("premium"));
    first.unmount();
    const next = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: next });
    await waitFor(() => expect(next.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["check", "consume"]);
  });

  it("does not change tier or send if the id is refused", async () => {
    mockConsume({ status: "unavailable", reason: "not_found", message: "Saknas" }, 404);
    const props = baseProps({ selectedModelTier: "max" });
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    expect(props.setSelectedModelTier).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps the start and shows a calm message that stays until it is closed when the daily cap is hit", async () => {
    const message = "Utkastet är sparat. Det första bygget kan inte starta just nu, men det väntar på er.";
    mockConsume({ status: "capped", reason: "daily_cap", message } satisfies QuickStartConsumeResponse);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(mocks.toast.info).toHaveBeenCalledExactlyOnceWith(message, { duration: Infinity, closeButton: true });
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(props.setSelectedModelTier).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
  });

  it("does not start when the chat has moved past its first version", async () => {
    mockConsume(
      { status: "unavailable", reason: "moved_on", message: "Sajten har redan byggts vidare." } satisfies QuickStartConsumeResponse,
      409,
    );
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.toast.info).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBeNull();
  });

  it("hands the start back and offers a retry when the client already sees another version", async () => {
    const fetchMock = mockConsumeAndRelease();
    const props = baseProps({ latestVersionId: "version_2" });
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await flush();

    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(bodies(fetchMock)).toEqual([
      { id: QUICK_START_ID, projectId: "project_1", chatId: "chat_marker" },
      { id: QUICK_START_ID, projectId: "project_1", chatId: "chat_marker", action: "release" },
    ]);
    expect(retryToast()?.label).toBe(QUICK_START_RETRY_LABEL);
  });

  it("tells the customer when no free build is left", async () => {
    const message = "Det kostnadsfria bygget är redan använt.";
    mockConsume({ status: "unavailable", reason: "no_free_build", message } satisfies QuickStartConsumeResponse, 409);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(message);
    expect(props.sendMessage).not.toHaveBeenCalled();
  });

  it("hands the start back when the send is rejected, and the retry consumes and sends again", async () => {
    const fetchMock = mockConsumeAndRelease();
    const sendMessage = vi
      .fn<(text: string) => Promise<SendMessageOutcome>>()
      .mockResolvedValueOnce({ status: "rejected", reason: "generation_lock_unavailable", turnRecorded: false })
      .mockResolvedValueOnce({ status: "started", via: "stream" });
    const props = baseProps({ sendMessage });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await flush();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(retryToast()).toBeDefined());
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "release"]);

    // The customer presses «Försök igen»: the start is traded again and sent once more.
    await act(async () => retryToast()!.onClick());
    rerender({ ...props });
    await flush();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(sendMessage).toHaveBeenLastCalledWith(PROMPT, SENT_WITH_START);
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "release", "consume"]);
  });

  // A retry the server refuses must never send the earlier prompt (review of #1983, P1).
  it.each([
    ["the site has moved on", { status: "unavailable", reason: "moved_on", message: "Sajten har redan ändrats." }, 200],
    ["the start is already used", { status: "unavailable", reason: "consumed", message: "Starten är redan använd." }, 200],
    ["the day's cap is reached", { status: "capped", reason: "daily_cap", message: "Dagens fria byggen är slut." }, 200],
    ["403", { error: "Starten är inte tillgänglig." }, 403],
    ["a start on another base", { ...STARTED, baseVersionId: "version_9" }, 200],
  ])("does not send again when the retry is answered with %s", async (_label, retryBody, retryStatus) => {
    let consumes = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { action?: string };
      if (body.action === "release") return Response.json({ status: "released" });
      consumes += 1;
      return consumes === 1 ? Response.json(STARTED) : Response.json(retryBody, { status: retryStatus });
    });
    vi.stubGlobal("fetch", fetchMock);
    const sendMessage = vi
      .fn<(text: string) => Promise<SendMessageOutcome>>()
      .mockResolvedValue({ status: "failed", message: "Nätverksfel" });
    const props = baseProps({ sendMessage });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await flush();
    await waitFor(() => expect(retryToast()).toBeDefined());
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await act(async () => retryToast()!.onClick());
    for (let i = 0; i < 3; i += 1) {
      rerender({ ...props });
      await flush();
    }

    expect(consumes).toBe(2);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  // Fynd 1: another build holds the chat, for example this start's build from another tab.
  it("keeps the start used when another build runs in the chat, says so, and asks the server again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const consumed = { status: "unavailable", reason: "consumed", message: QUICK_START_TAKEN_MESSAGE } satisfies QuickStartConsumeResponse;
      let consumes = 0;
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { action?: string };
        if (body.action === "release") return Response.json({ status: "released" });
        consumes += 1;
        return consumes === 1 ? Response.json(STARTED) : Response.json(consumed, { status: 409 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> =>
        ({ status: "rejected", reason: "generation_in_progress", turnRecorded: false }));
      renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
      await flush();
      await flush();

      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START);
      expect(waitToast()).toEqual([QUICK_START_BUSY_MESSAGE, { id: QUICK_START_WAIT_TOAST_ID, duration: Infinity }]);
      expect(retryToast()).toBeUndefined();
      await wait(QUICK_START_WAIT_DELAYS_MS[0]);

      // The other build has the start: told once, nothing sent again, nothing handed back.
      expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "consume"]);
      expect(mocks.toast).toHaveBeenCalledWith(QUICK_START_TAKEN_MESSAGE);
      expect(mocks.toast.dismiss).toHaveBeenCalledWith(QUICK_START_WAIT_TOAST_ID);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(retryToast()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands nothing back and offers no retry when the route says a turn of the start already got in", async () => {
    const fetchMock = mockConsumeAndRelease();
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> =>
      ({ status: "rejected", reason: "quick_start_taken", turnRecorded: false }));
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
    await flush();
    await flush();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume"]);
    expect(retryToast()).toBeUndefined();
    expect(waitToast()).toBeUndefined();
  });

  // Fynd 2: `busy` decides nothing. The id stays, the customer is told the truth, and the hook asks again.
  describe("while the chat is busy", () => {
    const BUSY = { status: "busy", reason: "chat_busy", message: QUICK_START_BUSY_MESSAGE } satisfies QuickStartConsumeResponse;
    const answers = (...replies: Array<() => Response>) => {
      const fetchMock = vi.fn(async () => (replies.shift() ?? (() => Response.json(BUSY, { status: 503 })))());
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    const busy = () => Response.json(BUSY, { status: 503, headers: { "Retry-After": "5" } });

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps the id, says so, and sends once the server hands the start out", async () => {
      const fetchMock = answers(busy, () => Response.json(STARTED));
      const props = baseProps();
      const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
      await flush();

      expect(props.sendMessage).not.toHaveBeenCalled();
      expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
      expect(waitToast()?.[0]).toBe(QUICK_START_BUSY_MESSAGE);
      expect(retryToast()).toBeUndefined();

      await wait(QUICK_START_WAIT_DELAYS_MS[0]);
      rerender({ ...props });
      await flush();
      expect(props.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mocks.toast.dismiss).toHaveBeenCalledWith(QUICK_START_WAIT_TOAST_ID);
    });

    it("tells every outcome after a wait, also one that is otherwise quiet", async () => {
      const movedOn = { status: "unavailable", reason: "moved_on", message: "Sajten har redan ändrats." } satisfies QuickStartConsumeResponse;
      answers(busy, () => Response.json(movedOn, { status: 409 }));
      const props = baseProps();
      renderHook(useQuickStartFollowup, { initialProps: props });
      await flush();
      await wait(QUICK_START_WAIT_DELAYS_MS[0]);

      expect(mocks.toast).toHaveBeenCalledWith(movedOn.message);
      expect(props.sendMessage).not.toHaveBeenCalled();
    });

    it("waits longer each time and offers «Försök igen» after the last wait, and nothing more by itself", async () => {
      const fetchMock = answers();
      const props = baseProps();
      renderHook(useQuickStartFollowup, { initialProps: props });
      await flush();
      for (const [index, delay] of QUICK_START_WAIT_DELAYS_MS.entries()) {
        expect(fetchMock).toHaveBeenCalledTimes(index + 1);
        expect(retryToast()).toBeUndefined();
        // The fake clock also runs with real time here, so leave it a margin.
        await wait(delay - 1_000);
        expect(fetchMock).toHaveBeenCalledTimes(index + 1);
        await wait(1_000);
      }

      expect(fetchMock).toHaveBeenCalledTimes(QUICK_START_WAIT_DELAYS_MS.length + 1);
      expect(retryToast()?.label).toBe(QUICK_START_RETRY_LABEL);
      expect(mocks.toast.dismiss).toHaveBeenCalledWith(QUICK_START_WAIT_TOAST_ID);
      expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
      expect(props.sendMessage).not.toHaveBeenCalled();
      await wait(120_000);
      expect(fetchMock).toHaveBeenCalledTimes(QUICK_START_WAIT_DELAYS_MS.length + 1);
    });

    it("stops waiting when the customer opens another chat", async () => {
      const fetchMock = answers();
      const props = baseProps();
      const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
      await flush();
      expect(waitToast()).toBeDefined();

      rerender({ ...props, chatId: "chat_other" });
      expect(mocks.toast.dismiss).toHaveBeenCalledWith(QUICK_START_WAIT_TOAST_ID);
      await wait(120_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the start used when the customer leaves the builder mid-send, since the server may finish the build", async () => {
    const fetchMock = mockConsumeAndRelease();
    let finish: (outcome: SendMessageOutcome) => void = () => undefined;
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { finish = resolve; }));
    const { unmount } = renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
    await flush();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    unmount();
    await act(async () => finish({ status: "aborted", by: "client" }));
    await flush();

    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume"]);
    expect(retryToast()).toBeUndefined();
  });

  // H24: leaving the chat lets go of the stream (`aborted` by the client) while the build runs on.
  it("keeps the start used when the customer opens another chat mid-send", async () => {
    const fetchMock = mockConsumeAndRelease();
    let finish: (outcome: SendMessageOutcome) => void = () => undefined;
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { finish = resolve; }));
    const props = baseProps({ sendMessage });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    rerender({ ...props, chatId: "chat_other" });
    await act(async () => finish({ status: "aborted", by: "client" }));
    await flush();

    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume"]);
    expect(retryToast()).toBeUndefined();
  });

  // Hem and a template switch let go of the stream first and navigate afterwards: the
  // answer arrives while the builder is still open on the same chat (review of #1991, P1).
  it("keeps the start used when the stream is let go without Avbryt while the builder is still open", async () => {
    const fetchMock = mockConsumeAndRelease();
    let finish: (outcome: SendMessageOutcome) => void = () => undefined;
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { finish = resolve; }));
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
    await flush();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => finish({ status: "aborted", by: "client" }));
    await flush();

    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume"]);
    expect(retryToast()).toBeUndefined();
  });

  // A lost stream is followed by the chat, which tells the customer what became of the build.
  it.each([
    ["unresolved", STALLED_BUILD_MESSAGES.unresolved],
    ["unknown", STALLED_BUILD_MESSAGES.unknown],
  ] as const)("keeps the start used and says nothing more when a lost stream leaves the build %s", async (state, message) => {
    const fetchMock = mockConsumeAndRelease();
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "failed", message, stalledBuild: state }));
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
    await flush();
    await flush();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume"]);
    expect(retryToast()).toBeUndefined();
  });

  it("hands the start back quietly when a lost stream's build failed, since the chat offers its own retry", async () => {
    const fetchMock = mockConsumeAndRelease();
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> =>
      ({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" }));
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage }) });
    await flush();
    await flush();

    await waitFor(() => expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "release"]));
    await flush();
    expect(retryToast()).toBeUndefined();
  });

  it("does not build on a newer version that came while the send waited", async () => {
    const fetchMock = mockConsumeAndRelease();
    let ready = true;
    const props = baseProps({ isModelTierReady: () => ready });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    ready = false; // settings change while the consume is in flight
    await flush();
    // A build that ran on after the customer left is followed in the chat, and ends in version 2.
    rerender({ ...props, isStreaming: true });
    ready = true;
    rerender({ ...props, isStreaming: true });
    rerender({ ...props, isStreaming: false, latestVersionId: "version_2" });
    await flush();
    rerender({ ...props, latestVersionId: "version_2" });
    await flush();

    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "release"]);
    expect(retryToast()).toBeUndefined();
  });

  it("hands the start back without a retry when the send fails after the customer opened another chat", async () => {
    const fetchMock = mockConsumeAndRelease();
    let finish: (outcome: SendMessageOutcome) => void = () => undefined;
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { finish = resolve; }));
    const props = baseProps({ sendMessage });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    rerender({ ...props, chatId: "chat_other" });
    await act(async () => finish({ status: "failed", message: "Nätverksfel" }));
    await flush();

    expect(bodies(fetchMock).at(-1)).toMatchObject({ action: "release", chatId: "chat_marker" });
    expect(retryToast()).toBeUndefined();
  });

  it("removes the retry when the customer leaves the builder", async () => {
    mockConsumeAndRelease();
    const { unmount } = renderHook(useQuickStartFollowup, {
      initialProps: baseProps({ latestVersionId: "version_2" }),
    });
    await flush();
    await flush();
    await waitFor(() => expect(retryToast()).toBeDefined());
    const call = mocks.toast.mock.calls.find((args) => args[0] === QUICK_START_RETRY_MESSAGE)!;
    expect(call[1]).toMatchObject({ id: QUICK_START_RETRY_TOAST_ID });
    mocks.toast.dismiss.mockClear();

    unmount();

    expect(mocks.toast.dismiss).toHaveBeenCalledWith(QUICK_START_RETRY_TOAST_ID);
  });

  it.each([
    ["fails", async (): Promise<SendMessageOutcome> => ({ status: "failed", message: "Nätverksfel" })],
    ["is aborted", async (): Promise<SendMessageOutcome> => ({ status: "aborted", by: "server" })],
    ["is stopped with Avbryt", async (): Promise<SendMessageOutcome> => ({ status: "aborted", by: "client", stoppedByCustomer: true })],
    ["throws", async (): Promise<SendMessageOutcome> => { throw new Error("boom"); }],
  ])("hands the start back and offers a retry when the send %s", async (_label, send) => {
    const fetchMock = mockConsumeAndRelease();
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ sendMessage: vi.fn(send) }) });
    await flush();
    await flush();

    await waitFor(() => expect(retryToast()?.label).toBe(QUICK_START_RETRY_LABEL));
    expect(bodies(fetchMock).at(-1)).toMatchObject({ action: "release" });
  });

  it("offers a retry without consuming or releasing if the tier keeps changing back", async () => {
    const fetchMock = mockConsumeAndRelease();
    const setSelectedModelTier = vi.fn();
    const props = baseProps({ selectedModelTier: "max", setSelectedModelTier });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    for (let i = 0; i < 5; i += 1) rerender({ ...props });
    await flush();

    expect(setSelectedModelTier).toHaveBeenCalledTimes(3);
    expect(props.sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(retryToast()).toBeDefined());
    expect(bodies(fetchMock).map((body) => body.action)).toEqual(["check"]);
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
  });

  it("hands a traded start back and offers a retry if the tier keeps changing back before the send", async () => {
    const fetchMock = mockConsumeAndRelease();
    const setSelectedModelTier = vi.fn();
    const props = baseProps({ setSelectedModelTier });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    // The consume left on Hög; the tier changed while it was in flight and keeps changing back.
    const changed = { ...props, selectedModelTier: "max" as const };
    rerender(changed);
    await flush();
    for (let i = 0; i < 5; i += 1) rerender({ ...changed });
    await flush();

    expect(setSelectedModelTier).toHaveBeenCalledTimes(3);
    expect(props.sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(bodies(fetchMock).map((body) => body.action ?? "consume")).toEqual(["consume", "release"]));
    await waitFor(() => expect(retryToast()?.label).toBe(QUICK_START_RETRY_LABEL));
  });

  it("hands the start back quietly when the customer opened another chat first", async () => {
    const fetchMock = mockConsumeAndRelease();
    let ready = true;
    const props = baseProps({ isModelTierReady: () => ready });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    ready = false;
    await flush();
    ready = true;
    rerender({ ...props, chatId: "chat_other" });
    await flush();

    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(bodies(fetchMock).at(-1)).toMatchObject({ action: "release", chatId: "chat_marker" });
    expect(retryToast()).toBeUndefined();
  });

  it("keeps the retry toast until the visitor acts or closes it", async () => {
    mockConsumeAndRelease();
    renderHook(useQuickStartFollowup, { initialProps: baseProps({ latestVersionId: "version_2" }) });
    await flush();
    await flush();

    await waitFor(() => expect(retryToast()).toBeDefined());
    const call = mocks.toast.mock.calls.find((args) => args[0] === QUICK_START_RETRY_MESSAGE)!;
    expect(call[1]).toMatchObject({ duration: Infinity, closeButton: true });
  });

  it.each([
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["429", async () => Response.json({ error: "För många försök." }, { status: 429 })],
    ["503", async () => Response.json({ error: "Bygget kunde inte startas just nu. Försök igen." }, { status: 503 })],
  ])("keeps the id and offers a retry when the consume fails with %s, and the retry sends", async (_label, failure) => {
    let first = true;
    const fetchMock = vi.fn(async () => {
      if (first) {
        first = false;
        return failure();
      }
      return Response.json(STARTED);
    });
    vi.stubGlobal("fetch", fetchMock);
    const props = baseProps();
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    rerender({ ...props });
    await flush();

    // Nothing retries by itself, and the start stays in the address.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBe(QUICK_START_ID);
    const call = mocks.toast.mock.calls.find((args) => args[0] === QUICK_START_RETRY_MESSAGE)!;
    expect(call[1]).toMatchObject({ duration: Infinity, closeButton: true });

    await act(async () => retryToast()!.onClick());
    rerender({ ...props });
    await flush();
    await waitFor(() => expect(props.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403])("drops the id quietly when the consume is refused with %i", async (status) => {
    const fetchMock = mockConsume({ error: "Starten är inte tillgänglig." }, status);
    const props = baseProps();
    renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(props.sendMessage).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("quickStart")).toBeNull();
  });

  // Alinas råd under bygget (2026-12-09): guiden visas när bygget skickas.
  const GUIDE = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [] });

  it("shows Alina's guide while the first build runs and marks it finished when the turn has run", async () => {
    mockConsume({ ...STARTED, guide: GUIDE });
    let finish: (outcome: SendMessageOutcome) => void = () => {};
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => (finish = resolve)));
    const props = baseProps({ sendMessage });
    const { rerender } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    rerender({ ...props });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    expect(useAlinaBuildGuideStore.getState().current).toEqual({
      chatId: "chat_marker",
      baseVersionId: "version_1",
      guide: GUIDE,
      phase: "building",
      answers: { questions: {}, step: 0 },
      shownAt: expect.any(Number),
    });
    await act(async () => finish({ status: "started", via: "stream" }));
    expect(useAlinaBuildGuideStore.getState().current?.phase).toBe("finished");
  });

  it("takes the guide away when the build did not get going, and shows none for an answer without one", async () => {
    mockConsumeAndRelease({ ...STARTED, guide: GUIDE });
    const sendMessage = vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "failed", message: "Nätverksfel" }));
    const props = baseProps({ sendMessage });
    const { rerender, unmount } = renderHook(useQuickStartFollowup, { initialProps: props });
    await flush();
    rerender({ ...props });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await flush();
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
    unmount();

    // A malformed guide is dropped; the build is sent all the same.
    setUrl(`?project=project_1&chatId=chat_marker&quickStart=${QUICK_START_ID}`);
    mockConsume({ ...STARTED, guide: { tips: "nej" } });
    const plain = baseProps();
    const second = renderHook(useQuickStartFollowup, { initialProps: plain });
    await flush();
    second.rerender({ ...plain });
    await waitFor(() => expect(plain.sendMessage).toHaveBeenCalledExactlyOnceWith(PROMPT, SENT_WITH_START));
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });
});
