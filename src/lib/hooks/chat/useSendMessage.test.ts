import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableRefObject } from "react";
import { PROMPT_SOURCE_UI_PART_TYPE, type ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { QUICK_START_TAKEN_MESSAGE } from "@/lib/kostnadsfri/quick-start";
import { CREATE_CHAT_CONNECTION_BROKEN_MESSAGE, GENERATION_IN_PROGRESS_MESSAGE } from "./helpers-errors";
import type {
  ChatMessagingParams,
  MessageOptions,
  RetryBuildRef,
  SendMessageOutcome,
} from "./types";

const handleSseStream = vi.hoisted(() => vi.fn());
const dispatchF3Requirements = vi.hoisted(() => vi.fn());
const dispatchF3Status = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => {
  const fn = vi.fn();
  return Object.assign(fn, {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  });
});

vi.mock("sonner", () => ({ toast }));
vi.mock("./stream-handlers", () => ({ handleSseStream }));
vi.mock("@/lib/builder/project-env-events", () => ({
  dispatchF3Requirements,
  dispatchF3Status,
}));
vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
  warnLog: vi.fn(),
}));

import { DEFAULT_INIT_BUILD_CHOICES, resetInitBuildChoices, setCurrentInitBuildChoices } from "@/lib/builder/init-build-choices";
import { useSendMessage } from "./useSendMessage";
import { ConfirmedBuildFailure, isBuildRequestPending, STALLED_BUILD_MESSAGES } from "./build-request";
import { getLatestPendingReply } from "@/components/builder/chat/tooling/pending-replies";
import { toAIElementsFormat } from "@/lib/builder/message-adapter";
import { resolveComposerDecision } from "@/lib/builder/composer-route";
import { clearPendingBuilderDraft, readPendingBuilderDraft } from "@/lib/builder/pending-builder-draft";

let capturedBody: Record<string, unknown> | null = null;
const fetchMock = vi.fn();

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse() {
  return new Response("event: meta\ndata: {}\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function isMessagesUrl(url: unknown): boolean {
  return String(url).includes("/messages");
}

/** Build orders only: a broken stream also reads its receipt (GET). */
const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

function createHarness(
  overrides?: Partial<ChatMessagingParams>,
  depsOverrides?: { createNewChat?: () => Promise<boolean>; retryBuildRef?: RetryBuildRef },
) {
  const messagesBox = { current: [] as ChatMessage[] };
  const setMessages = vi.fn((next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
    messagesBox.current =
      typeof next === "function" ? next(messagesBox.current) : next;
  });
  const mutateVersions = vi.fn();

  const params: ChatMessagingParams = {
    chatId: "chat_1",
    activeVersionId: undefined,
    latestKnownVersionId: undefined,
    setChatId: vi.fn(),
    chatIdParam: null,
    router: { replace: vi.fn() },
    selectedModelTier: DEFAULT_MODEL_TIER,
    enableImageGenerations: false,
    enableThinking: false,
    mutateVersions,
    setCurrentPreviewUrl: vi.fn(),
    setPreviewBuildError: vi.fn(),
    setPreviewProdBuild: vi.fn(),
    setPreviewPending: vi.fn(),
    setMessages,
    resetBeforeCreateChat: vi.fn(),
    ...overrides,
  };

  const deps = {
    createNewChat: vi.fn(depsOverrides?.createNewChat ?? (async () => true)),
    streamAbortRef: { current: null } as MutableRefObject<AbortController | null>,
    lastSentSystemPromptRef: { current: null } as MutableRefObject<string | null>,
    startStreamSafetyTimer: vi.fn(),
    touchStreamSafetyTimer: vi.fn(),
    clearStreamSafetyTimer: vi.fn(),
    retryBuildRef: depsOverrides?.retryBuildRef,
  };

  const { result } = renderHook(() => useSendMessage(params, deps));
  return { result, messagesBox, mutateVersions, streamAbortRef: deps.streamAbortRef, clearStreamSafetyTimer: deps.clearStreamSafetyTimer };
}

describe("send cancellation ownership", () => {
  it.each([0, 1])("settles only the replaced message when sends are %d ms apart", async (delay) => {
    let timestamp = 1_800_000_000_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => timestamp);
    try {
      let finishFirst!: (response: Response) => void;
      let finishSecond!: (response: Response) => void;
      fetchMock
        .mockReturnValueOnce(new Promise<Response>((resolve) => { finishFirst = resolve; }))
        .mockReturnValueOnce(new Promise<Response>((resolve) => { finishSecond = resolve; }));
      const { result, messagesBox, clearStreamSafetyTimer } = createHarness();
      let first!: Promise<SendMessageOutcome>;
      let second!: Promise<SendMessageOutcome>;
      await act(async () => { first = result.current.sendMessage("First edit"); });
      timestamp += delay;
      await act(async () => { second = result.current.sendMessage("Second edit"); });

      await act(async () => {
        finishFirst(sseResponse());
        expect(await first).toEqual({ status: "aborted", by: "client" });
      });
      expect(messagesBox.current.filter((message) => message.role === "assistant")
        .map((message) => message.isStreaming)).toEqual([false, true]);
      expect(clearStreamSafetyTimer).not.toHaveBeenCalled();

      await act(async () => {
        finishSecond(sseResponse());
        expect(await second).toEqual({ status: "started", via: "stream" });
      });
      expect(messagesBox.current.some((message) => message.isStreaming)).toBe(false);
      expect(clearStreamSafetyTimer).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it.each(["fetch", "json"])("ignores a late %s response without clearing a newer stream's timer", async (boundary) => {
    let releaseFetch!: (response: Response) => void;
    let releaseJson!: (data: Record<string, unknown>) => void;
    const oldFetch = new Promise<Response>((resolve) => { releaseFetch = resolve; });
    const oldJson = new Promise<Record<string, unknown>>((resolve) => { releaseJson = resolve; });
    fetchMock.mockReturnValueOnce(boundary === "fetch" ? oldFetch : Promise.resolve({
      ok: false, status: 503, json: () => oldJson,
    }));
    const { result, messagesBox, streamAbortRef, clearStreamSafetyTimer } = createHarness();
    let request!: Promise<SendMessageOutcome>;
    await act(async () => { request = result.current.sendMessage("OLD PROMPT"); });
    streamAbortRef.current?.abort();
    streamAbortRef.current = new AbortController();
    messagesBox.current = [{ id: "b", role: "user", content: "B ORIGINAL" }];
    let outcome: SendMessageOutcome | undefined;
    await act(async () => {
      if (boundary === "fetch") releaseFetch(jsonResponse(503, { reason: "generation_lock_unavailable" }));
      else releaseJson({ reason: "generation_lock_unavailable" });
      outcome = await request;
    });
    expect(outcome).toEqual({ status: "aborted", by: "client" });
    expect(messagesBox.current.map((m) => m.content)).toEqual(["B ORIGINAL"]);
    expect(clearStreamSafetyTimer).not.toHaveBeenCalled();
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

async function send(
  result: {
    current: {
      sendMessage: (
        text: string,
        options?: MessageOptions,
      ) => Promise<SendMessageOutcome>;
    };
  },
  text: string,
  options?: MessageOptions,
): Promise<SendMessageOutcome> {
  let outcome: SendMessageOutcome | null = null;
  await act(async () => {
    outcome = await result.current.sendMessage(text, options);
  });
  if (!outcome) throw new Error("sendMessage did not resolve to an outcome");
  return outcome;
}

beforeEach(() => {
  vi.clearAllMocks();
  capturedBody = null;
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useSendMessage 5-2 stale-base gate (client half)", () => {
  it.each([undefined, "version_1"])("only sends the selected hero on first codegen with base %s", async (activeVersionId) => {
    const hero = { kind: "video", placement: "after-title", url: "https://assets.test/herofilm.mp4" } as const;
    setCurrentInitBuildChoices({ ...DEFAULT_INIT_BUILD_CHOICES, hero });
    try {
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(null, { status: 200 });
      });
      const { result } = createHarness({ activeVersionId });
      await send(result, "Bygg förslaget");
      if (activeVersionId) expect(capturedBody?.meta).not.toHaveProperty("heroChoice");
      else expect(capturedBody).toMatchObject({ meta: { heroChoice: hero } });
    } finally {
      resetInitBuildChoices();
    }
  });

  it.each([false, true])("sends a model selection only once chat preferences are ready (%s)", async (modelTierReady) => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness({ selectedModelTier: "ultra", isModelTierReady: () => modelTierReady });
    await send(result, "Uppdatera rubriken");

    if (modelTierReady) {
      expect(capturedBody).toMatchObject({ modelId: "ultra", meta: { modelTier: "ultra" } });
    } else {
      expect(capturedBody).not.toHaveProperty("modelId");
      expect(capturedBody?.meta).not.toHaveProperty("modelTier");
    }
  });

  it.each([[true, false], [false, true], [true, true], [undefined, false]] as const)(
    "sends Blob materialization %s independently of image generations %s", async (materializeImages, imageGenerations) => {
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(null, { status: 200 });
      });
      handleSseStream.mockResolvedValue(undefined);
      const { result } = createHarness({ enableImageMaterialization: materializeImages, enableImageGenerations: imageGenerations });
      await send(result, "Uppdatera hero copy");
      expect(capturedBody).toMatchObject({ materializeImages: materializeImages === true, imageGenerations });
      expect(capturedBody?.meta).not.toHaveProperty("materializeImages");
    },
  );
  // Fast-edit robustness (2026-07-23): the FIRST 409 stale_base_version is
  // auto-rebased — the send retries once against the server's latest version
  // so a quick follow-up prompt survives an autofix/repair that advanced the
  // head. Only a SECOND consecutive 409 falls back to the reload toast.
  it("auto-rebases onto the server's latest version on a 409 stale_base_version", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return jsonResponse(409, {
          error: "stale_base_version",
          reason: "stale_base_version",
          latestVersionId: "ver_new",
        });
      }
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result, mutateVersions } = createHarness({
      activeVersionId: "ver_old",
      latestKnownVersionId: "ver_old",
    });

    await send(result, "Uppdatera hero copy");

    expect(bodies).toHaveLength(2);
    const retryMeta = (bodies[1]?.meta ?? {}) as Record<string, unknown>;
    expect(retryMeta.engineBaseVersionId).toBe("ver_new");
    expect(retryMeta.engineLatestKnownVersionId).toBe("ver_new");
    expect(handleSseStream).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.message).toHaveBeenCalledWith(
      "Byggde vidare på senaste versionen",
      expect.anything(),
    );
    expect(mutateVersions).toHaveBeenCalled();
  });

  // S5 (fallback): if the head moves AGAIN between rebase and retry, the
  // second 409 must surface the reload toast and leave the chat state
  // consistent — no duplicate/stuck optimistic user message and the
  // assistant turn stops streaming.
  it("surfaces a reload toast and resets state when the auto-rebase retry also hits 409", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(409, {
        error: "stale_base_version",
        reason: "stale_base_version",
        latestVersionId: "ver_new",
      }),
    );

    const { result, messagesBox, mutateVersions } = createHarness({
      activeVersionId: "ver_old",
      latestKnownVersionId: "ver_old",
    });

    await send(result, "Uppdatera hero copy");

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(String(toast.error.mock.calls[0]?.[0])).toMatch(/ladda om/i);
    expect(mutateVersions).toHaveBeenCalled();
    expect(handleSseStream).not.toHaveBeenCalled();

    const messages = messagesBox.current;
    // The gate returns BEFORE the server persists anything, so the optimistic
    // user row is a client-only ghost and is dropped — the composer keeps the
    // draft for a `rejected` outcome, so the prompt must not also sit in the
    // thread as a turn that never happened (bugbot on #610).
    expect(messages.filter((m) => m.role === "user")).toEqual([]);

    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.content).toMatch(/nyare version/i);
    expect(messages.every((m) => !m.isStreaming)).toBe(true);
  });

  // S4: with no known-latest version the client must NOT send the stale-base
  // signal, so the follow-up proceeds normally (no false 409 on a first/
  // signal-less message).
  it("omits engineLatestKnownVersionId and proceeds when the client has no known-latest", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness({
      activeVersionId: undefined,
      latestKnownVersionId: undefined,
    });

    await send(result, "Lägg till en sektion");

    expect(handleSseStream).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.engineLatestKnownVersionId).toBeUndefined();
    expect(meta.engineBaseVersionId).toBeUndefined();
  });

  // S1/S2 client half: a regular follow-up forwards the known-latest version
  // so the server gate can actually engage (or pass) for the up-to-date case.
  it("forwards engineLatestKnownVersionId on a regular follow-up", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness({
      activeVersionId: "ver_current",
      latestKnownVersionId: "ver_current",
    });

    await send(result, "Uppdatera CTA");

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.engineBaseVersionId).toBe("ver_current");
    expect(meta.engineLatestKnownVersionId).toBe("ver_current");
    expect(meta.heroCorrectionFilesRevision).toBeUndefined();
  });

  it("pins a version and its confirmed hero revision without auto-rebasing a stale correction", async () => {
    const revision = "a".repeat(32);
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return Response.json({ error: "Herovalet har ändrats.", code: "hero_correction_unavailable" }, { status: 409 });
    });
    const { result } = createHarness({ activeVersionId: "ver_current" });
    const outcome = await send(result, "Tillämpa mitt heroval på startsidan.", {
      engineBaseVersionIdOverride: "ver_current", heroCorrectionFilesRevision: revision,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedBody?.meta).toMatchObject({ engineBaseVersionId: "ver_current", heroCorrectionFilesRevision: revision });
    expect(outcome).toEqual({ status: "rejected", reason: "hero_correction_unavailable", turnRecorded: false });
  });

  it("sends the original customer and repair attempt IDs with the protected repair revision", async () => {
    const revision = "a".repeat(32);
    const execution = {
      agentCustomerTurnId: "turn-tenn", agentActionId: "repair-tenn", baseActionId: "build-tenn",
      attemptId: "repair-tenn", trigger: "automatic",
    } as const;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness({ activeVersionId: "ver_current" });
    await send(result, "Reparera verifierat byggfel", {
      engineBaseVersionIdOverride: "ver_current", postBuildRepairFilesRevision: revision,
      postBuildRepairExecution: execution,
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
    });

    expect(capturedBody?.meta).toMatchObject({
      engineBaseVersionId: "ver_current", postBuildRepairFilesRevision: revision,
      postBuildRepairExecution: execution, promptSourceKind: "autofix",
    });
  });

  // S3 client half: an explicit base override (F3 "Bygg integrationer" /
  // autofix) deliberately targets a specific version, so it must skip the
  // known-latest signal and stay exempt from the gate.
  it("omits the signal when an explicit engineBaseVersionId override is used", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness({
      activeVersionId: "ver_current",
      latestKnownVersionId: "ver_current",
    });

    await send(result, "Reparera bygget", { engineBaseVersionIdOverride: "ver_old" });

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.engineBaseVersionId).toBe("ver_old");
    expect(meta.engineLatestKnownVersionId).toBeUndefined();
  });

  // OpenClaw prepared-prompt fast lane: the composer-resolved tag must reach
  // the follow-up stream request body as a TOP-LEVEL `promptSource` field
  // (not meta — the prompt-log meta already has a different promptSource key).
  it("forwards options.promptSource as a top-level body field", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness();

    await send(result, "Mål:\n- Ny hero\n- Mörkt tema", {
      promptSource: "openclaw-prepared",
    });

    expect(capturedBody?.promptSource).toBe("openclaw-prepared");
    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.promptSource).toBeUndefined();
  });

  it("omits the promptSource body field when the option is not set", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness();

    await send(result, "Varför visar bilden fortfarande den gamla titeln?");

    expect(capturedBody).not.toBeNull();
    expect(capturedBody?.meta).toMatchObject({ engineOperation: "build" });
    expect("promptSource" in (capturedBody ?? {})).toBe(false);
  });

  // C2 (empty-output tool feedback fix): verifies the UI→server leg of the
  // "Bygg integrationer" chain — `BuilderShellContent.onF3Ready` calls
  // `sendMessage(..., { lifecycleStageOverride: "integrations", ... })`, and
  // the request body must actually carry `meta.lifecycleStage: "integrations"`
  // + `meta.parentVersionId` for the server (`parseChatRequestMeta.ts` →
  // `orchestrate.ts` → `buildSpec.stage: "integrations"`) to route the
  // stream into the F3 lane instead of silently defaulting to F2.
  it("forwards lifecycleStageOverride + parentVersionIdOverride as meta.lifecycleStage/parentVersionId (F3 'Bygg integrationer' kick)", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness({
      activeVersionId: "ver_f2_parent",
      latestKnownVersionId: "ver_f2_parent",
    });

    await send(result, "Bygg integrationer nu utifrån den finaliserade designversionen.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
    });

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.lifecycleStage).toBe("integrations");
    expect(meta.engineOperation).toBe("build");
    expect(meta.parentVersionId).toBe("ver_f2_parent");
    expect(meta.engineBaseVersionId).toBe("ver_f2_parent");
  });

  it("attaches an f3-kick uiPart on the optimistic user row and skips promptMeta.promptSourceKind", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result, messagesBox } = createHarness({
      activeVersionId: "ver_f2_parent",
      latestKnownVersionId: "ver_f2_parent",
    });

    await send(result, "Bygg integrationer nu utifrån den finaliserade designversionen.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
      promptSourceMeta: { sourceKind: "f3-kick" },
    });

    const userRow = messagesBox.current.find((m) => m.role === "user");
    expect(userRow?.uiParts).toEqual([
      { type: PROMPT_SOURCE_UI_PART_TYPE, sourceKind: "f3-kick" },
    ]);

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.lifecycleStage).toBe("integrations");
    expect(meta.promptSourceKind).toBeUndefined();
    expect(meta.promptSourceTechnical).toBeUndefined();
    expect(meta.promptSourcePreservePayload).toBeUndefined();
  });

  it("sends the original order alongside the agent proposal and emits only the version finalized by this turn", async () => {
    const buildOrder = { originalCustomerPrompt: "Behåll mejlen. Gör om loggan.", agentCustomerTurnId: "kund", agentActionId: "order" };
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return sseResponse();
    });
    const saved = vi.fn();
    window.addEventListener("sajtmaskin:builder-version-saved", saved);
    try {
      const { result } = createHarness({ activeVersionId: "base" });
      handleSseStream.mockResolvedValue({ versionIdFromStream: "base" });
      const carried = await send(result, "Ändra typografin.", { buildOrder });
      expect(capturedBody).toMatchObject({ message: "Ändra typografin.", meta: { buildOrder } });
      expect(carried).not.toHaveProperty("versionId");
      expect(saved).not.toHaveBeenCalled();
      handleSseStream.mockResolvedValue({ versionIdFromStream: "new", savedVersionId: "new" });
      const confirmed = await send(result, "Ändra typografin.", { buildOrder });
      expect(confirmed).toMatchObject({ status: "started", versionId: "new" });
      expect(saved.mock.calls[0]?.[0].detail).toEqual({ chatId: "chat_1", baseVersionId: "base", versionId: "new", actionId: "order", turnId: "kund" });
    } finally {
      window.removeEventListener("sajtmaskin:builder-version-saved", saved);
    }
  });

  // B9: Alina's unedited text keeps its mark for the register-address guard.
  it("forwards agentAuthored as meta and leaves it out for the customer's own send", async () => {
    const bodies: Array<{ meta?: Record<string, unknown> }> = [];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return sseResponse();
    });
    const { result } = createHarness({ activeVersionId: "base" });
    await send(result, "Byt logga i sidhuvudet.", { agentAuthored: true });
    await send(result, "Byt logga i sidhuvudet.");
    expect(bodies[0]?.meta?.agentAuthored).toBe(true);
    expect(bodies[1]?.meta).not.toHaveProperty("agentAuthored");
  });

  it("tells the agent chat when the guard reverted the whole change", async () => {
    fetchMock.mockImplementation(async () => sseResponse());
    const saved = vi.fn();
    window.addEventListener("sajtmaskin:builder-version-saved", saved);
    try {
      const { result } = createHarness({ activeVersionId: "base" });
      // Ägarbeslut 2026-12-10: no version is created, so the result names the base.
      const reason = "Ändringsskyddet stoppade den eftersom den tog bort ett formulär, och jag kunde inte bekräfta att du bad om det.";
      handleSseStream.mockResolvedValue({ versionIdFromStream: null, changeNotApplied: { reason, baseVersionId: "base" } });
      const outcome = await send(result, "Ta bort alla rader där det står «anges senare».");
      expect(outcome).not.toHaveProperty("versionId");
      expect(saved).toHaveBeenCalledOnce();
      const detail = saved.mock.calls[0]?.[0].detail;
      expect(detail).toMatchObject({ chatId: "chat_1", versionId: "base", baseVersionId: "base", changeNotApplied: { reason } });
      expect(detail.changeNotApplied).toEqual({ reason });
      expect(typeof detail.outcomeId).toBe("string");
    } finally {
      window.removeEventListener("sajtmaskin:builder-version-saved", saved);
    }
  });

  it("still forwards promptMeta.promptSourceKind for an autofix send", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result, messagesBox } = createHarness({
      activeVersionId: "ver_current",
      latestKnownVersionId: "ver_current",
    });

    await send(result, "AUTO-FIX REQUEST — TARGETED REPAIR", {
      promptSourceMeta: {
        sourceKind: "autofix",
        isTechnical: true,
        preservePayload: true,
      },
    });

    const userRow = messagesBox.current.find((m) => m.role === "user");
    expect(userRow?.uiParts).toEqual([
      { type: PROMPT_SOURCE_UI_PART_TYPE, sourceKind: "autofix" },
    ]);

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.promptSourceKind).toBe("autofix");
    expect(meta.promptSourceTechnical).toBe(true);
    expect(meta.promptSourcePreservePayload).toBe(true);
  });

  it("handles the deterministic F3 stream backstop via finalize-design and ReleaseGate", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/stream")) {
        return jsonResponse(409, {
          error: "f3_deterministic_release_required",
          ready: false,
          parentVersionId: "ver_f2_parent",
        });
      }
      if (url.endsWith("/finalize-design")) {
        return jsonResponse(200, {
          ready: true,
          action: "deterministic_release",
          parentVersionId: "ver_f2_parent",
          versionId: "ver_f3_exact",
          gateRequired: true,
          releaseState: "draft",
          verificationState: "pending",
        });
      }
      if (url.endsWith("/quality-gate")) {
        return jsonResponse(200, {
          passed: true,
          promoted: true,
          vmGatePassed: true,
          checks: [
            { check: "typecheck", passed: true },
            { check: "build", passed: true },
            { check: "lint", passed: true },
          ],
        });
      }
      return jsonResponse(404, { error: "unexpected" });
    });
    const onDeterministicF3Settled = vi.fn();
    const { result, messagesBox } = createHarness({
      activeVersionId: "ver_f2_parent",
      onDeterministicF3Settled,
    });

    await send(result, "Bygg integrationer nu.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
    });

    expect(onDeterministicF3Settled).toHaveBeenCalledWith({
      versionId: "ver_f3_exact",
      selectVersion: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(toast.success).toHaveBeenCalledWith("ReleaseGate godkänd.");
    expect(messagesBox.current.at(-1)?.content).toContain(
      "exakt samma filer",
    );
  });

  // Restlistan R1: den underkända ReleaseGate-toasten är borta. Den här lanen
  // har ingen `onStatus`-callback, så verdiktet måste nå den diskreta
  // statusraden via eventet — annars säger chattexten "se versionsdiagnostiken"
  // utan att någon länk dit finns (bugbot på #639).
  it("routes a failed ReleaseGate from the stream lane to the status row instead of a toast", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/stream")) {
        return jsonResponse(409, {
          error: "f3_deterministic_release_required",
          ready: false,
          parentVersionId: "ver_f2_parent",
        });
      }
      if (url.endsWith("/finalize-design")) {
        return jsonResponse(200, {
          ready: true,
          action: "deterministic_release",
          parentVersionId: "ver_f2_parent",
          versionId: "ver_f3_exact",
          gateRequired: true,
          releaseState: "draft",
          verificationState: "pending",
        });
      }
      if (url.endsWith("/quality-gate")) {
        return jsonResponse(200, {
          passed: false,
          promoted: false,
          vmGatePassed: false,
          checks: [
            { check: "typecheck", passed: false },
            { check: "build", passed: true },
            { check: "lint", passed: true },
          ],
        });
      }
      return jsonResponse(404, { error: "unexpected" });
    });
    const { result } = createHarness({ activeVersionId: "ver_f2_parent" });

    await send(result, "Bygg integrationer nu.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
    });

    expect(dispatchF3Status).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_f3_exact",
        tone: "error",
        title: "ReleaseGate behöver åtgärdas",
      }),
    );
    expect(toast.warning).not.toHaveBeenCalledWith("ReleaseGate behöver åtgärdas.");
  });

  it("surfaces a direct F3 stream 412 in the persistent requirements surface", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(412, {
        error: "tier3_env_not_ready",
        parentVersionId: "ver_f2_parent",
        projectId: "project_1",
        missingByIntegration: [
          {
            key: "clerk",
            name: "Clerk",
            missing: ["CLERK_SECRET_KEY"],
          },
        ],
      }),
    );
    const { result } = createHarness({ activeVersionId: "ver_f2_parent" });

    await send(result, "Bygg integrationer nu.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
    });

    expect(dispatchF3Requirements).toHaveBeenCalledWith({
      parentVersionId: "ver_f2_parent",
      chatId: "chat_1",
      requestStartedAt: expect.any(Number),
      projectId: "project_1",
      missingByIntegration: [
        {
          key: "clerk",
          name: "Clerk",
          missing: ["CLERK_SECRET_KEY"],
        },
      ],
    });
  });

  it("surfaces missing env returned by the deterministic backstop", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/stream")) {
        return jsonResponse(409, {
          error: "f3_deterministic_release_required",
          parentVersionId: "ver_f2_parent",
        });
      }
      return jsonResponse(412, {
        ready: false,
        parentVersionId: "ver_f2_parent",
        projectId: "project_1",
        missingByIntegration: [
          {
            key: "clerk",
            name: "Clerk",
            missing: ["CLERK_SECRET_KEY"],
          },
        ],
      });
    });
    const { result } = createHarness({ activeVersionId: "ver_f2_parent" });

    await send(result, "Bygg integrationer nu.", {
      lifecycleStageOverride: "integrations",
      parentVersionIdOverride: "ver_f2_parent",
      engineBaseVersionIdOverride: "ver_f2_parent",
    });

    expect(dispatchF3Requirements).toHaveBeenCalledWith({
      parentVersionId: "ver_f2_parent",
      chatId: "chat_1",
      requestStartedAt: expect.any(Number),
      projectId: "project_1",
      missingByIntegration: [
        {
          key: "clerk",
          name: "Clerk",
          missing: ["CLERK_SECRET_KEY"],
        },
      ],
    });
  });

  // Regular follow-ups (free text, no F3 button) must NOT carry a
  // lifecycleStage at all — the server default ("design"/F2) is what makes
  // the malformed-tool-call fix (C1/C3) reachable in the first place.
  it("omits meta.lifecycleStage on a regular follow-up (defaults to F2 server-side)", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);

    const { result } = createHarness({
      activeVersionId: "ver_current",
      latestKnownVersionId: "ver_current",
    });

    await send(result, "Bygg integrationer nu");

    const meta = (capturedBody?.meta ?? {}) as Record<string, unknown>;
    expect(meta.lifecycleStage).toBeUndefined();
  });
});

/**
 * Outcome contract (BB#shadcn-lane1). The hook handles every failure path
 * itself and resolves instead of rejecting, so before this a caller could not
 * tell "generation started" from "rejected but handled" — the insert cards had
 * to fall back to neutral copy and still marked a rejected insert as sent.
 * Every exit path of `sendMessage` is pinned here.
 */
describe("useSendMessage outcome contract", () => {
  it.each(["fetch", "stream", "unknown-done", "server-abort"] as const)(
    "keeps the builder question routable after an uncertain %s and replays its receipt",
    async (boundary) => {
      const question: ChatMessage = { id: "builder-question", role: "assistant", content: "Vill du fortsätta?",
        uiParts: [{ type: "tool:awaiting-input", state: "input-available", output: { question: "Vill du fortsätta?" } }],
      };
      const reply = "Ja";
      const { result, messagesBox } = createHarness({ appProjectId: crypto.randomUUID() });
      messagesBox.current = [question];
      if (boundary === "fetch") fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      else {
        const realStream = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
        handleSseStream.mockImplementationOnce(realStream.handleSseStream);
        const body = boundary === "unknown-done"
          ? 'event: error\ndata: {"message":"Provider failed"}\n\nevent: done\ndata: {"buildRequestOutcome":"unknown"}\n\n'
          : new ReadableStream({ pull(controller) {
            controller.error(boundary === "server-abort" ? new DOMException("stream aborted", "AbortError") : new TypeError("network error"));
          } });
        fetchMock.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/event-stream" } }));
        // A broken connection reads the receipt; an unreachable read keeps the order.
        if (boundary === "stream") fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
      }
      expect((await send(result, reply)).status).not.toBe("started");
      const original = fetchMock.mock.calls[0][1] as RequestInit;
      const pending = getLatestPendingReply(messagesBox.current.map(toAIElementsFormat));
      expect(pending?.messageId).toBe(question.id);
      expect(messagesBox.current.find((message) => message.role === "user")).toMatchObject({
        content: reply, pendingBuildRequestId: (original.headers as Record<string, string>)["x-build-request-id"],
      });
      const routing = { mode: "auto" as const, text: reply, hasChat: true, hasAttachments: false,
        agentAvailable: true, builderAwaitingReply: Boolean(pending) };
      expect(resolveComposerDecision(routing)).toEqual({ route: "build", answersBuilder: true });
      expect(resolveComposerDecision({ ...routing, text: "Vad tycker du om färgerna?" })).toEqual({ route: "agent" });
      // Changing chat supplies that chat's messages, never the old pending question.
      expect(resolveComposerDecision({ ...routing, builderAwaitingReply: Boolean(getLatestPendingReply([])) })).toEqual({ route: "agent" });

      fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", reusedBuildRequest: true }));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { state: "completed" }));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", messages: [question,
        { id: "saved-user", role: "user", content: reply }, { id: "saved-answer", role: "assistant", content: "Klar" },
      ] }));
      expect(await send(result, reply)).toMatchObject({ status: "started" });
      const recovered = posts()[1][1] as RequestInit;
      expect(recovered.headers).toEqual(original.headers);
      expect(recovered.body).toEqual(original.body);
      expect(messagesBox.current.map((message) => message.id)).toEqual([question.id, "saved-user", "saved-answer"]);
      expect(messagesBox.current.some((message) => message.pendingBuildRequestId)).toBe(false);
      expect(getLatestPendingReply(messagesBox.current.map(toAIElementsFormat))).toBeNull();
    },
  );

  it("a confirmed failed attempt still consumes the question instead of reviving an old one", async () => {
    const { result, messagesBox } = createHarness({ appProjectId: crypto.randomUUID() });
    messagesBox.current = [{ id: "question", role: "assistant", content: "Vill du bygga?",
      uiParts: [{ type: "tool:awaiting-input", output: { question: "Vill du bygga?" } }],
    }];
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockRejectedValueOnce(new ConfirmedBuildFailure("Generation failed"));
    expect(await send(result, "Ja")).toMatchObject({ status: "failed" });
    expect(messagesBox.current.find((message) => message.role === "user")?.pendingBuildRequestId).toBeUndefined();
    expect(getLatestPendingReply(messagesBox.current.map(toAIElementsFormat))).toBeNull();
  });

  it.each(["failed", "unknown"] as const)("uses the real SSE reader and preserves only an uncertain full-follow-up attempt (%s)", async (outcome) => {
    const realStream = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
    handleSseStream.mockImplementationOnce(realStream.handleSseStream);
    fetchMock.mockResolvedValueOnce(new Response(`event: error\ndata: {"message":"Provider failed"}\n\nevent: done\ndata: {"buildRequestOutcome":"${outcome}"}\n\n`, { headers: { "content-type": "text/event-stream" } }));
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    expect(await send(result, "Bygg sidan")).toMatchObject({ status: "failed" });
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    await send(result, "Bygg sidan");
    const next = fetchMock.mock.calls[1][1] as RequestInit;
    if (outcome === "failed") expect(next.headers).not.toEqual(first.headers);
    else { expect(next.headers).toEqual(first.headers); expect(next.body).toEqual(first.body); }
  });
  it("does not report a replayed terminal pre-stream failure as started, and allows the next deliberate order", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { reason: "build_request_failed", message: "Försöket misslyckades" }));
    expect(await send(result, "Bygg sidan")).toMatchObject({ status: "failed" });
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    expect(await send(result, "Bygg sidan")).toMatchObject({ status: "started" });
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).not.toEqual(first.headers);
  });
  it("gives a deliberate identical full follow-up a new UUID after confirmed error→done", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValue(sseResponse());
    handleSseStream.mockRejectedValueOnce(new ConfirmedBuildFailure("Generation failed"));
    await send(result, "Bygg sidan");
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    handleSseStream.mockResolvedValueOnce({});
    await send(result, "Bygg sidan");
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).not.toEqual(first.headers);
  });
  it("reuses the order and original payload after a full-build stream drops, then reloads saved messages", async () => {
    const scope = `project_${crypto.randomUUID()}`;
    fetchMock.mockResolvedValueOnce(sseResponse());
    fetchMock.mockResolvedValueOnce(jsonResponse(503, {})); // the receipt read after the drop
    handleSseStream.mockRejectedValueOnce(new TypeError("network error"));
    const { result, messagesBox } = createHarness({ appProjectId: scope });
    await send(result, "Bygg en ny sida");
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", reusedBuildRequest: true }));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { state: "completed" }));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", messages: [{ id: "saved-user", role: "user", content: "Bygg en ny sida" }, { id: "saved-answer", role: "assistant", content: "Klar" }] }));
    expect(await send(result, "Bygg en ny sida")).toMatchObject({ status: "started" });
    const retry = posts()[1][1] as RequestInit;
    expect(retry.headers).toEqual(first.headers);
    expect(retry.body).toEqual(first.body);
    expect(messagesBox.current.map(message => message.id)).toEqual(["saved-user", "saved-answer"]);
    expect(handleSseStream).toHaveBeenCalledTimes(1);
  });
  it("keeps the identity when a concurrent retry hits the generation lock before claim", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { reason: "generation_in_progress" }));
    await send(result, "Bygg samma order");
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    await send(result, "Bygg samma order");
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual(first.headers);
  });
  it("reports started/stream when the SSE turn runs", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness();

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "started",
      via: "stream",
    });
  });

  // Kompositören höll utkastet tills hela bygget var klart: rutan visade den
  // skickade texten och var låst i minuter. Beskedet kommer nu när servern
  // tagit emot turen, före strömmen.
  it("tells the caller the turn was accepted before the build stream is read", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const order: string[] = [];
    handleSseStream.mockImplementation(async () => { order.push("stream"); });
    const onTurnAccepted = vi.fn(() => { order.push("accepted"); });
    const { result } = createHarness();

    await send(result, "Uppdatera hero copy", { onTurnAccepted });
    expect(onTurnAccepted).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["accepted", "stream"]);
  });

  // Agentens byggprompt renderades som kundens egen bubbla: den optimistiska
  // raden saknade märkningen som servern sparar på samma rad.
  it("marks the optimistic row of an agent build order as the agent's", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    handleSseStream.mockResolvedValue(undefined);
    const { result, messagesBox } = createHarness();
    const buildOrder = { originalCustomerPrompt: "Kan du lägga till en karta?", agentCustomerTurnId: "u1", agentActionId: "a1" };

    await send(result, "Lägg till en inbäddad karta.", { buildOrder });
    const userRow = messagesBox.current.find((message) => message.role === "user");
    expect(userRow?.uiParts).toEqual([{ type: "sajtagent-build-order", ...buildOrder }]);

    await send(result, "Byt rubriken till Välkommen");
    expect(messagesBox.current.filter((message) => message.role === "user").at(-1)?.uiParts).toBeUndefined();
  });

  it("does not report acceptance for a refusal the server never wrote down", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(409, { error: "stale_base_version", reason: "stale_base_version", latestVersionId: "ver_new" }),
    );
    const onTurnAccepted = vi.fn();
    const { result } = createHarness({ activeVersionId: "ver_old", latestKnownVersionId: "ver_old" });

    const outcome = await send(result, "Uppdatera hero copy", { onTurnAccepted });
    expect(outcome).toMatchObject({ status: "rejected", turnRecorded: false });
    expect(onTurnAccepted).not.toHaveBeenCalled();
  });

  it("reports started/new_chat when no chat existed yet", async () => {
    const { result } = createHarness({ chatId: null });

    expect(await send(result, "Bygg en portfoliosajt")).toEqual({
      status: "started",
      via: "new_chat",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports rejected/create_chat_failed when chat creation fails", async () => {
    const { result } = createHarness({ chatId: null }, { createNewChat: async () => false });

    expect(await send(result, "Bygg en portfoliosajt")).toEqual({
      status: "rejected",
      reason: "create_chat_failed",
      turnRecorded: false,
    });
  });

  it("reports rejected/empty_message for a blank prompt", async () => {
    const { result } = createHarness();

    expect(await send(result, "   ")).toEqual({
      status: "rejected",
      reason: "empty_message",
      turnRecorded: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("opens the generation login modal when a new chat is refused client-side", async () => {
    const onAuthRequired = vi.fn();
    const createNewChat = vi.fn(async () => true);
    const { result } = createHarness(
      {
        chatId: null,
        isAuthReady: true,
        isAuthenticated: false,
        onAuthRequired,
      },
      { createNewChat },
    );

    expect(await send(result, "Bygg en portfoliosajt")).toEqual({
      status: "rejected",
      reason: "auth_required",
      turnRecorded: false,
    });
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(createNewChat).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("opens login and reports auth_required before fetch when the user is logged out", async () => {
    const onAuthRequired = vi.fn();
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: false,
      onAuthRequired,
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "auth_required",
      turnRecorded: false,
    });
    expect(onAuthRequired).toHaveBeenCalledWith("refine");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("opens login and reports auth_required on a server requiresAuth 401", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(
      jsonResponse(401, {
        requiresAuth: true,
        error: "Logga in för att fortsätta bygga.",
      }),
    );
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "auth_required",
      turnRecorded: false,
    });
    expect(onAuthRequired).toHaveBeenCalledWith("refine");
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("opens login and reports auth_required on a server auth_required 401", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(401, { code: "auth_required" }));
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "auth_required",
      turnRecorded: false,
    });
    expect(onAuthRequired).toHaveBeenCalledWith("refine");
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("still surfaces a provider 401 as an API-key failure", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(401, { code: "unauthorized" }));
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "failed",
      message: "API-nyckel saknas eller är ogiltig.",
    });
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toBe("API-nyckel saknas eller är ogiltig.");
  });

  // H20 möter H25: ett kreditavslag är inget avstannat bygge. Orderns kvitto
  // läses inte, och inget «Försök igen» läggs på skärmen.
  const expectNoStalledBuildHandling = () => {
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/build-request"))).toEqual([]);
    expect(toast.message).not.toHaveBeenCalled();
    expect(toast.error.mock.calls.filter((call) => call[1]?.action)).toEqual([]);
  };

  // H25 D3: kreditgrindens 402 ligger före user-raden. Kundens text ligger
  // kvar (turen är inte nedskriven) och byggaren öppnar köpvägen.
  it("keeps the draft and opens the buy-credits path on the credit gate's 402", async () => {
    clearPendingBuilderDraft();
    const onCreditsRequired = vi.fn();
    const onAuthRequired = vi.fn();
    const serverMessage = "Du behöver minst 39 credits för Förfina. Du har 0 credits.";
    fetchMock.mockResolvedValue(
      jsonResponse(402, {
        success: false,
        error: serverMessage,
        insufficientCredits: true,
        required: 39,
        current: 0,
      }),
    );
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
      onCreditsRequired,
    });

    expect(await send(result, "Byt rubriken på startsidan")).toEqual({
      status: "rejected",
      reason: "insufficient_credits",
      turnRecorded: false,
    });
    expect(onCreditsRequired).toHaveBeenCalledTimes(1);
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toBe(serverMessage);
    expect(messagesBox.current.some((message) => message.role === "user")).toBe(false);
    expect(readPendingBuilderDraft()?.text).toBe("Byt rubriken på startsidan");
    expectNoStalledBuildHandling();
    clearPendingBuilderDraft();
  });

  // H25: i ett kampanjprojekt (Kostnadsfri) ska avslaget se ut som före H25.
  // Kampanjen är jämförelsegrupp i en mätning, och ett osparat kampanjkonto
  // kan inte köpa credits: bara felbeskedet, ingen köpväg, ingen sparad text.
  it("keeps the pre-H25 error for the credit gate's 402 in a campaign project", async () => {
    clearPendingBuilderDraft();
    const onCreditsRequired = vi.fn();
    const serverMessage = "Du behöver minst 39 credits för Förfina. Du har 0 credits.";
    fetchMock.mockResolvedValue(
      jsonResponse(402, {
        success: false,
        error: serverMessage,
        requiresAuth: false,
        insufficientCredits: true,
        required: 39,
        current: 0,
        campaignProject: true,
      }),
    );
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onCreditsRequired,
    });

    const outcome = await send(result, "Byt rubriken på startsidan");

    expect(onCreditsRequired).not.toHaveBeenCalled();
    expect(readPendingBuilderDraft()).toBeNull();
    expect(outcome).toEqual({ status: "failed", message: serverMessage });
    expect(toast.error.mock.calls.map((call) => String(call[0]))).toEqual([serverMessage]);
    expectNoStalledBuildHandling();
  });

  it("does not open the buy-credits path for a 402 that is not the credit gate", async () => {
    const onCreditsRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(402, { code: "quota_exceeded" }));
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onCreditsRequired,
    });

    const outcome = await send(result, "Byt rubriken på startsidan");

    expect(outcome.status).toBe("failed");
    expect(onCreditsRequired).not.toHaveBeenCalled();
  });

  it("reports rejected/stale_base_version when the rebase retry also hits 409", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(409, {
        error: "stale_base_version",
        reason: "stale_base_version",
        latestVersionId: "ver_new",
      }),
    );
    const { result } = createHarness({
      activeVersionId: "ver_old",
      latestKnownVersionId: "ver_old",
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "stale_base_version",
      turnRecorded: false,
    });
  });

  it("does not rebase on a 409 generation_in_progress", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(409, {
        error: "generation_in_progress",
        reason: "generation_in_progress",
      }),
    );
    const { result, mutateVersions } = createHarness({
      activeVersionId: "ver_old",
      latestKnownVersionId: "ver_old",
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "generation_in_progress",
      turnRecorded: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(mutateVersions).not.toHaveBeenCalled();
    expect(toast.error.mock.calls[0]?.[0]).toBe(GENERATION_IN_PROGRESS_MESSAGE);
  });

  // Ägarbeslut 2026-12-12 («ja 2»): past the two free repairs of a waived
  // version the server refuses before anything runs; only the customer's
  // click on the offer resends the repair as paid.
  it("offers the paid repair on a 409 repair_cap_reached and resends only on the click", async () => {
    const offer = "De två kostnadsfria reparationerna av den här versionen är använda. En ny reparation kostar credits som vanligt och startar först när du väljer det.";
    const bodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse(409, { error: offer, code: "repair_cap_reached", reason: "repair_cap_reached", paidRepairOffer: true });
    });
    const retry = vi.fn();
    const { result, messagesBox } = createHarness(
      { activeVersionId: "ver_waived", latestKnownVersionId: "ver_waived" },
      { retryBuildRef: { current: retry } },
    );
    const options: MessageOptions = {
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
    };

    expect(await send(result, "Fixa förhandsvisningen", options)).toEqual({
      status: "rejected",
      reason: "repair_cap_reached",
      turnRecorded: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(bodies[0]?.meta).not.toHaveProperty("acceptPaidRepair");
    expect(toast.message).toHaveBeenCalledWith(offer, expect.objectContaining({
      action: expect.objectContaining({ label: "Reparera för credits" }),
    }));
    expect(retry).not.toHaveBeenCalled();
    expect(messagesBox.current.some((message) => message.isStreaming)).toBe(false);

    const toastOptions = toast.message.mock.calls[0]?.[1] as { action: { onClick: () => void } };
    toastOptions.action.onClick();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith({
      chatId: "chat_1",
      message: "Fixa förhandsvisningen",
      options: { ...options, acceptPaidRepair: true },
    });
  });

  it.each([
    ["autofix", true],
    ["inline", false],
  ] as const)("sends meta.acceptPaidRepair only on an accepted %s send", async (sourceKind, expected) => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness({ activeVersionId: "ver_waived", latestKnownVersionId: "ver_waived" });
    await send(result, "Fixa förhandsvisningen", {
      promptSourceMeta: { sourceKind, isTechnical: true, preservePayload: true },
      acceptPaidRepair: true,
    });
    if (expected) expect(capturedBody?.meta).toMatchObject({ acceptPaidRepair: true });
    else expect(capturedBody?.meta).not.toHaveProperty("acceptPaidRepair");
  });

  // SM-201, SM-215: the builder's automatic autofix asks the server to verify
  // it; only an autofix pinned to its version carries the ask.
  it.each([
    ["an autofix pinned to its version", "autofix", "ver_css", true],
    ["an inline send", "inline", "ver_css", false],
    ["an autofix without a pinned version", "autofix", undefined, false],
  ] as const)("sends meta.systemAutofix only for %s", async (_label, sourceKind, override, expected) => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness({ activeVersionId: "ver_css", latestKnownVersionId: "ver_css" });
    await send(result, "AUTO-FIX REQUEST — TARGETED REPAIR", {
      promptSourceMeta: { sourceKind, isTechnical: true, preservePayload: true },
      systemAutofix: true,
      ...(override && { engineBaseVersionIdOverride: override }),
    });
    if (expected) expect(capturedBody?.meta).toMatchObject({ systemAutofix: true });
    else expect(capturedBody?.meta).not.toHaveProperty("systemAutofix");
  });

  // The paid-repair offer resends the automatic fix's options with
  // acceptPaidRepair: that is the customer's own order, never the system's.
  it("never asks for a system autofix on a paid repair the customer accepted", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(null, { status: 200 });
    });
    handleSseStream.mockResolvedValue(undefined);
    const { result } = createHarness({ activeVersionId: "ver_css", latestKnownVersionId: "ver_css" });
    await send(result, "AUTO-FIX REQUEST — TARGETED REPAIR", {
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
      systemAutofix: true,
      acceptPaidRepair: true,
      engineBaseVersionIdOverride: "ver_css",
    });
    expect(capturedBody?.meta).toMatchObject({ acceptPaidRepair: true });
    expect(capturedBody?.meta).not.toHaveProperty("systemAutofix");
  });

  // SM-204: the version repair cap's 403 (SM-200) comes back as its own
  // reason with the time the cap lifts, so the automatic fix can remember it.
  it("SM-204: a 403 quality_gate_version_repair_cap is a rejection with reopensAt, shown once", async () => {
    const refusal = "Den här versionen har reparerats tre gånger det senaste dygnet utan att klara den tekniska kvalitetskontrollen.";
    fetchMock.mockResolvedValue(jsonResponse(403, {
      success: false, error: refusal, code: "quality_gate_version_repair_cap", limitReached: true,
      reopensAt: "2026-12-14T12:00:00.000Z",
    }));
    const { result, messagesBox } = createHarness({ activeVersionId: "ver_capped", latestKnownVersionId: "ver_capped" });
    expect(await send(result, "AUTO-FIX REQUEST — TARGETED REPAIR", {
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
      engineBaseVersionIdOverride: "ver_capped",
    })).toEqual({
      status: "rejected", reason: "quality_gate_version_repair_cap", turnRecorded: false,
      reopensAt: "2026-12-14T12:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(refusal);
    expect(messagesBox.current.some((message) => message.role === "user")).toBe(false);
    expect(messagesBox.current.some((message) => message.isStreaming)).toBe(false);
  });

  it("settles a 409 system_autofix_unverified quietly: nothing ran, nothing to retry", async () => {
    const refusal = "Den automatiska rättningen startades inte: versionen har ändrats eller är redan kontrollerad. Inget debiterades.";
    fetchMock.mockResolvedValue(jsonResponse(409, { error: refusal, reason: "system_autofix_unverified" }));
    const { result, messagesBox } = createHarness({ activeVersionId: "ver_css", latestKnownVersionId: "ver_css" });
    expect(await send(result, "AUTO-FIX REQUEST — TARGETED REPAIR", {
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
      systemAutofix: true,
      engineBaseVersionIdOverride: "ver_css",
    })).toEqual({ status: "rejected", reason: "system_autofix_unverified", turnRecorded: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(messagesBox.current.some((message) => message.role === "user")).toBe(false);
    expect(messagesBox.current.some((message) => message.isStreaming)).toBe(false);
  });

  // Fynd 1: Alina's start is decided by the server; the client never resends or rebuilds it.
  describe("Alina's start (options.quickStartId)", () => {
    const START_ID = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
    const harness = () => createHarness({ activeVersionId: "ver_old", latestKnownVersionId: "ver_old" });

    it("sends the start's id in meta", async () => {
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(null, { status: 200 });
      });
      handleSseStream.mockResolvedValue(undefined);
      await send(harness().result, "Bygg", { quickStartId: START_ID });
      expect(capturedBody).toMatchObject({ meta: { quickStartId: START_ID } });
    });

    it("leaves a 409 generation_in_progress to the start's hook: no toast, no retry, no ghost rows", async () => {
      fetchMock.mockResolvedValue(jsonResponse(409, { error: "generation_in_progress", reason: "generation_in_progress" }));
      const { result, messagesBox } = harness();
      expect(await send(result, "Bygg", { quickStartId: START_ID })).toEqual({
        status: "rejected", reason: "generation_in_progress", turnRecorded: false,
      });
      expect(posts()).toHaveLength(1);
      expect(toast).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(messagesBox.current).toEqual([]);
    });

    it("never rebuilds the start on a newer base after a 409 stale_base_version", async () => {
      fetchMock.mockResolvedValue(jsonResponse(409, { error: "stale_base_version", reason: "stale_base_version", latestVersionId: "ver_new" }));
      expect(await send(harness().result, "Bygg", { quickStartId: START_ID })).toEqual({
        status: "rejected", reason: "stale_base_version", turnRecorded: false,
      });
      expect(posts()).toHaveLength(1);
      expect(handleSseStream).not.toHaveBeenCalled();
      expect(toast.message).not.toHaveBeenCalled();
    });

    it("tells a 409 quick_start_taken once, as a refusal with nothing to retry", async () => {
      fetchMock.mockResolvedValue(jsonResponse(409, {
        error: "quick_start_taken", reason: "quick_start_taken", message: QUICK_START_TAKEN_MESSAGE,
      }));
      const { result, messagesBox } = harness();
      expect(await send(result, "Bygg", { quickStartId: START_ID })).toEqual({
        status: "rejected", reason: "quick_start_taken", turnRecorded: false,
      });
      expect(posts()).toHaveLength(1);
      expect(toast).toHaveBeenCalledExactlyOnceWith(QUICK_START_TAKEN_MESSAGE);
      expect(toast.error).not.toHaveBeenCalled();
      expect(messagesBox.current.filter((m) => m.role === "user")).toEqual([]);
      expect(messagesBox.current.find((m) => m.role === "assistant")).toMatchObject({
        content: QUICK_START_TAKEN_MESSAGE, isStreaming: false,
      });
    });
  });

  it("reports rejected/generation_lock_unavailable on a 503 from the lock", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(503, {
        error: "generation_lock_unavailable",
        reason: "generation_lock_unavailable",
      }),
    );
    const { result } = createHarness({
      activeVersionId: "ver_old",
      latestKnownVersionId: "ver_old",
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "rejected",
      reason: "generation_lock_unavailable",
      turnRecorded: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toMatch(/försök igen/i);
  });

  // B9, finding 2 on 0ab75dabb: Alina's turn carried the register's
  // unconfirmed street. The server stopped it before anything was saved: the
  // order is finished, no ghost row stays, and the notice says what to do,
  // without «(HTTP 409)».
  it("settles a 409 unconfirmed_register_address with the server's notice and no ghost row", async () => {
    const notice = "Alina ville lägga registrets gatuadress på sajten, men den är inte bekräftad som besöksadress. " +
      "Bekräfta adressen under Företagsuppgifter i projektet, eller skriv adressen själv i chatten, så kommer den med.";
    fetchMock.mockResolvedValue(jsonResponse(409, {
      error: "unconfirmed_register_address", reason: "unconfirmed_register_address", message: notice,
    }));
    const { result, messagesBox } = createHarness({ activeVersionId: "ver_old", latestKnownVersionId: "ver_old" });

    expect(await send(result, "Lägg Kafégatan 1 i sidfoten")).toEqual({
      status: "rejected", reason: "unconfirmed_register_address", turnRecorded: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith(notice);
    expect(toast.error).not.toHaveBeenCalled();
    expect(messagesBox.current.filter((m) => m.role === "user")).toEqual([]);
    const assistant = messagesBox.current.find((m) => m.role === "assistant");
    expect(assistant).toMatchObject({ content: notice, isStreaming: false });
    expect(String(assistant?.content)).not.toContain("HTTP 409");
  });

  it("reports rejected/tier3_env_not_ready on a 412 from the F3 stream", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(412, {
        error: "tier3_env_not_ready",
        parentVersionId: "ver_f2_parent",
        projectId: "project_1",
        missingByIntegration: [{ key: "clerk", name: "Clerk", missing: ["CLERK_SECRET_KEY"] }],
      }),
    );
    const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

    expect(
      await send(result, "Bygg integrationer nu.", {
        lifecycleStageOverride: "integrations",
        parentVersionIdOverride: "ver_f2_parent",
        engineBaseVersionIdOverride: "ver_f2_parent",
      }),
    ).toEqual({
      status: "rejected",
      reason: "tier3_env_not_ready",
      turnRecorded: false,
    });
    // The 412 also returns before the server persists the user row, so the
    // optimistic ghost goes away and only the assistant notice remains.
    expect(messagesBox.current.filter((m) => m.role === "user")).toEqual([]);
    expect(messagesBox.current.at(-1)?.content).toMatch(/build-nycklar/i);
  });

  // Not `rejected`: the nested finalize consumed the prompt (and promoted a
  // version here), so the composer must still clear its draft.
  it("reports settled/f3_deterministic_release when the turn becomes a ReleaseGate round", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/stream")) {
        return jsonResponse(409, {
          error: "f3_deterministic_release_required",
          parentVersionId: "ver_f2_parent",
        });
      }
      if (url.endsWith("/finalize-design")) {
        return jsonResponse(200, {
          ready: true,
          action: "deterministic_release",
          parentVersionId: "ver_f2_parent",
          versionId: "ver_f3_exact",
          gateRequired: true,
          releaseState: "draft",
          verificationState: "pending",
        });
      }
      return jsonResponse(200, {
        passed: true,
        promoted: true,
        vmGatePassed: true,
        checks: [{ check: "build", passed: true }],
      });
    });
    const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

    expect(
      await send(result, "Bygg integrationer nu.", {
        lifecycleStageOverride: "integrations",
        parentVersionIdOverride: "ver_f2_parent",
        engineBaseVersionIdOverride: "ver_f2_parent",
      }),
    ).toEqual({ status: "settled", as: "f3_deterministic_release" });
    // Mirror image of the rejected paths: this one DOES persist the user row
    // server-side (`f3-readiness-gate.ts` addMessage), so the bubble stays.
    expect(messagesBox.current.filter((m) => m.role === "user")).toHaveLength(1);
  });

  /**
   * The nested finalize round has four verdicts and only the deterministic
   * release consumed the prompt. Collapsing the rest into `settled` told the
   * composer to clear a draft for a turn that built nothing (bugbot on #610).
   */
  describe("nested finalize verdicts are classified per verdict", () => {
    function stubFinalize(
      finalizeResponse: Response | (() => Response),
      // The gate reports whether it persisted the user row before its 409; the
      // auto-kick path (default) never does, the approve continuation does.
      userTurnPersisted = false,
    ) {
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/stream")) {
          return jsonResponse(409, {
            error: "f3_deterministic_release_required",
            parentVersionId: "ver_f2_parent",
            userTurnPersisted,
          });
        }
        return typeof finalizeResponse === "function"
          ? finalizeResponse()
          : finalizeResponse;
      });
    }

    async function sendF3(result: Parameters<typeof send>[0]) {
      return send(result, "Bygg integrationer nu.", {
        lifecycleStageOverride: "integrations",
        parentVersionIdOverride: "ver_f2_parent",
        engineBaseVersionIdOverride: "ver_f2_parent",
      });
    }

    it("maps a missing_env verdict to the same rejection as a direct 412", async () => {
      stubFinalize(() =>
        jsonResponse(412, {
          ready: false,
          parentVersionId: "ver_f2_parent",
          projectId: "project_1",
          missingByIntegration: [
            { key: "clerk", name: "Clerk", missing: ["CLERK_SECRET_KEY"] },
          ],
        }),
      );
      const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

      expect(await sendF3(result)).toEqual({
        status: "rejected",
        reason: "tier3_env_not_ready",
        turnRecorded: false,
      });
      expect(dispatchF3Requirements).toHaveBeenCalledTimes(1);
      // Auto-kick path: the gate persisted nothing, so the optimistic row is a
      // ghost and goes — keeping it would show a turn no reload can confirm
      // (Vercel Agent on #610).
      expect(messagesBox.current.filter((m) => m.role === "user")).toEqual([]);
      expect(messagesBox.current.at(-1)?.content).toMatch(/build-nycklar/i);
    });

    it("maps an llm_ready verdict to a rejection (user starts the build manually)", async () => {
      stubFinalize(() =>
        jsonResponse(200, {
          ready: true,
          action: "llm_build",
          parentVersionId: "ver_f2_parent",
          requirements: [],
        }),
      );
      const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

      expect(await sendF3(result)).toEqual({
        status: "rejected",
        reason: "f3_build_required",
        turnRecorded: false,
      });
      expect(messagesBox.current.filter((m) => m.role === "user")).toEqual([]);
      expect(messagesBox.current.at(-1)?.content).toMatch(/previewpanelen/i);
    });

    // Mirror case: the approve continuation DID write the row, so the bubble
    // stays and the caller clears its draft instead (bugbot on #610). The two
    // cases differ only by what the gate reports.
    it("keeps the bubble when the gate reports it persisted the turn", async () => {
      stubFinalize(
        () =>
          jsonResponse(412, {
            ready: false,
            parentVersionId: "ver_f2_parent",
            projectId: "project_1",
            missingByIntegration: [
              { key: "clerk", name: "Clerk", missing: ["CLERK_SECRET_KEY"] },
            ],
          }),
        true,
      );
      const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

      expect(await sendF3(result)).toEqual({
        status: "rejected",
        reason: "tier3_env_not_ready",
        turnRecorded: true,
      });
      expect(messagesBox.current.filter((m) => m.role === "user")).toHaveLength(1);
    });

    it("maps a finalize error to failed and keeps the user row", async () => {
      stubFinalize(() => jsonResponse(500, { error: "finalize blew up" }));
      const { result, messagesBox } = createHarness({ activeVersionId: "ver_f2_parent" });

      const outcome = await sendF3(result);
      expect(outcome.status).toBe("failed");
      // The prompt WAS sent, so the thread keeps it (only rejections drop it).
      expect(messagesBox.current.filter((m) => m.role === "user")).toHaveLength(1);
    });
  });

  it("does not start a second codegen when fetch fails with a network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result, messagesBox } = createHarness();

    const outcome = await send(result, "Uppdatera hero copy");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${engineChatBaseUrl("chat_1")}/stream`);
    expect(fetchMock.mock.calls.some(([url]) => isMessagesUrl(url))).toBe(false);
    expect(outcome).toEqual({
      status: "failed",
      message: CREATE_CHAT_CONNECTION_BROKEN_MESSAGE,
    });
    expect(toast.error).toHaveBeenCalledWith(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE);
    expect(String(toast.error.mock.calls[0]?.[0])).not.toMatch(/Failed to send message/i);
    const assistant = messagesBox.current.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE);
    expect(assistant?.content).not.toMatch(/Failed to send message/i);
  });

  it("does not start a second codegen when an opened SSE stream disconnects; it reads the receipt instead", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? sseResponse() : jsonResponse(200, { state: "failed" }));
    handleSseStream.mockRejectedValue(new TypeError("network error"));
    const { result, messagesBox } = createHarness();

    const outcome = await send(result, "Uppdatera hero copy");

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${engineChatBaseUrl("chat_1")}/stream`, `${engineChatBaseUrl("chat_1")}/build-request`,
    ]);
    expect(posts()).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => isMessagesUrl(url))).toBe(false);
    expect(handleSseStream).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });
    expect(toast.error).not.toHaveBeenCalled();
    const assistant = messagesBox.current.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(assistant?.content).not.toMatch(/Failed to send message/i);
  });

  it("reports aborted/client when this client cancelled the stream", async () => {
    const { result, streamAbortRef } = createHarness();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    handleSseStream.mockImplementation(async () => {
      // Mirror `cancelActiveGeneration` / a newer send: our own controller is
      // aborted, then fetch/stream rejects with an abort-shaped error.
      streamAbortRef.current?.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "aborted",
      by: "client",
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reports aborted/server when the stream dies without a client abort", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    handleSseStream.mockRejectedValue(
      new DOMException("The operation was aborted.", "AbortError"),
    );
    const { result } = createHarness();

    expect(await send(result, "Uppdatera hero copy")).toEqual({
      status: "aborted",
      by: "server",
    });
    expect(String(toast.error.mock.calls[0]?.[0])).toMatch(/avbröts av servern/i);
  });

  it("reports failed with the surfaced message on an unexpected error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    const { result } = createHarness();

    const outcome = await send(result, "Uppdatera hero copy");
    expect(outcome.status).toBe("failed");
    expect(outcome).toMatchObject({ message: expect.stringContaining("boom") });
  });
});

// SM-182: in plan mode (the chat exists, no version yet) the gated turn is the
// first build. Its draft keeps the customer's Byggval; after the first version
// there are none to keep. The level stays with the chat's own settings.
describe("gate drafts in plan mode keep the customer's Byggval", () => {
  const CHOSEN = { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 3, siteType: "landing" as const, tone: "warm" as const };
  const gates = {
    "logged out": { auth: false, response: null },
    "server 401": { auth: true, response: () => jsonResponse(401, { requiresAuth: true }) },
    "credit 402": {
      auth: true,
      response: () => jsonResponse(402, { success: false, error: "Du behöver fler credits.", insufficientCredits: true }),
    },
  } as const;

  afterEach(() => {
    resetInitBuildChoices();
    clearPendingBuilderDraft();
  });

  it.each(Object.keys(gates) as Array<keyof typeof gates>)("%s: saves them with the text before the first version", async (gate) => {
    const { auth, response } = gates[gate];
    if (response) fetchMock.mockResolvedValue(response());
    setCurrentInitBuildChoices(CHOSEN);
    const { result } = createHarness({ isAuthReady: true, isAuthenticated: auth, onAuthRequired: vi.fn(), onCreditsRequired: vi.fn() });

    expect(await send(result, "Bygg sajten enligt planen")).toMatchObject({ status: "rejected" });
    const draft = readPendingBuilderDraft();
    expect(draft).toMatchObject({ text: "Bygg sajten enligt planen", initBuildChoices: { pageCount: 3, siteType: "landing", tone: "warm" } });
    expect(draft?.modelTier).toBeUndefined();
  });

  it.each(Object.keys(gates) as Array<keyof typeof gates>)("%s: saves no Byggval once the chat has a version", async (gate) => {
    const { auth, response } = gates[gate];
    if (response) fetchMock.mockResolvedValue(response());
    setCurrentInitBuildChoices(CHOSEN);
    const { result } = createHarness({
      activeVersionId: "version_1", isAuthReady: true, isAuthenticated: auth, onAuthRequired: vi.fn(), onCreditsRequired: vi.fn(),
    });

    expect(await send(result, "Byt rubriken")).toMatchObject({ status: "rejected" });
    const draft = readPendingBuilderDraft();
    expect(draft?.text).toBe("Byt rubriken");
    expect(draft?.initBuildChoices).toBeUndefined();
  });
});


describe("following a still-running accepted full build", () => {
  it.each([undefined, "saved-by-this-order"])("selects the replayed order's version over an old selection and another run (%s)", async versionId => {
    const completed = vi.fn();
    const { result } = createHarness({ appProjectId: crypto.randomUUID(), activeVersionId: "selected-old", latestKnownVersionId: "other-run-latest", onGenerationComplete: completed });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", reusedBuildRequest: true }))
      .mockResolvedValueOnce(jsonResponse(200, { state: "completed", ...(versionId && { versionId }) }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", messages: [{ id: "other-run", role: "assistant", content: "Other run", versionId: "other-run-latest" }] }));
    expect(await send(result, "Bygg sidan")).toEqual({ status: "started", via: "stream", ...(versionId && { versionId }) });
    expect(completed).toHaveBeenCalledExactlyOnceWith({ chatId: "chat_1", ...(versionId && { versionId }) });
  });
  it.each(["question", "version"])("keeps its receipt until the later %s is read without a reload", async (ending) => {
    vi.useFakeTimers();
    const project = crypto.randomUUID();
    const { result, messagesBox } = createHarness({ appProjectId: project });
    let generatorStarts = 0;
    let postCount = 0;
    let completed = false;
    const question: ChatMessage = { id: "later-question", role: "assistant", content: "Vilken e-post ska formuläret använda?",
      uiParts: [{ type: "tool:awaiting-input", output: { question: "Vilken e-post ska formuläret använda?" } }] };
    const terminal = ending === "question" ? question : { id: "later-version", role: "assistant" as const, content: "Sidan är klar" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        postCount++;
        if (postCount === 1) { generatorStarts++; return sseResponse(); }
        return jsonResponse(200, { id: "chat_1", reusedBuildRequest: true });
      }
      if (url.endsWith("/build-request")) return jsonResponse(200, { state: completed ? "completed" : "pending" });
      if (!completed) throw new Error("A snapshot before terminal status must not end the order");
      return jsonResponse(200, { id: "chat_1", messages: [terminal] });
    });
    handleSseStream.mockRejectedValueOnce(new TypeError("network error"));
    try {
      // The broken stream follows its own receipt; the customer's retry takes over that check.
      let dropped!: Promise<SendMessageOutcome>;
      await act(async () => { dropped = result.current.sendMessage("Bygg integrationen"); });
      const first = fetchMock.mock.calls[0][1] as RequestInit;
      const id = (first.headers as Record<string, string>)["x-build-request-id"];
      let retry!: Promise<SendMessageOutcome>;
      await act(async () => { retry = result.current.sendMessage("Bygg integrationen"); });
      expect(await dropped).toEqual({ status: "aborted", by: "client" });
      expect(isBuildRequestPending(`${project}:chat_1`, id)).toBe(true);
      expect(messagesBox.current.some(m => m.id === terminal.id)).toBe(false);
      completed = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); await retry; });
      expect(messagesBox.current).toEqual([terminal]);
      expect(isBuildRequestPending(`${project}:chat_1`, id)).toBe(false);
      expect(generatorStarts).toBe(1);
      expect(postCount).toBe(2); // Original + the user-requested replay; polling is GET only.
      expect(handleSseStream).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});


it.each([401, 403, 404, 503, "unknown"])("keeps the receipt after a rejected or uncertain observation (%s)", async status => {
  const project = crypto.randomUUID();
  const { result } = createHarness({ appProjectId: project });
  fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_1", reusedBuildRequest: true }))
    .mockResolvedValueOnce(jsonResponse(typeof status === "number" ? status : 200, { state: "unknown" }));
  expect(await send(result, "Bygg samma order")).toMatchObject({ status: "failed" });
  const first = fetchMock.mock.calls[0][1] as RequestInit;
  const id = (first.headers as Record<string, string>)["x-build-request-id"];
  expect(isBuildRequestPending(`${project}:chat_1`, id)).toBe(true);
  fetchMock.mockResolvedValueOnce(sseResponse());
  handleSseStream.mockResolvedValueOnce({});
  await send(result, "Bygg samma order");
  expect((fetchMock.mock.calls[2][1] as RequestInit).headers).toEqual(first.headers);
});
