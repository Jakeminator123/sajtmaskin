import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBuilderCallbacks } from "@/app/builder/useBuilderCallbacks";
import { useBuilderDerivedState, type VersionSummary } from "@/app/builder/useBuilderDerivedState";
import { useBuilderUserVersionSelection } from "@/app/builder/page-controller/useBuilderUserVersionSelection";
import { useBuilderVersionSelectionSync, type PendingCreatedVersion } from "@/app/builder/page-controller/useBuilderVersionSelectionSync";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import { resetInitBuildChoices } from "@/lib/builder/init-build-choices";
import { useChatMessaging } from "./useChatMessaging";
import { bindPendingBuildChat, buildRequestIntent, pendingBuildRequest } from "./build-request";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), message: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));
const noop = () => {};
const router = { replace: noop };
const fetchMock = vi.fn();
const version = (n: number): VersionSummary => ({ id: `ver_${n}`, versionId: `ver_${n}`, versionNumber: n, canPin: false });
const initialVersions = [version(3), version(2), version(1)];

function useVersionFlow(props: { projectId: string; chatId: string; versions: VersionSummary[] }) {
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const derived = useBuilderDerivedState({ chatId: props.chatId, messages, selectedVersionId, chat: null, versions: props.versions,
    templateId: null, resolvedPrompt: null, auditPromptLoaded: true, isMediaEnabled: false, enableBlobMedia: false,
  });
  const { userVersionSelection, onUserVersionSelect } = useBuilderUserVersionSelection(props.chatId, props.projectId);
  const messaging = useChatMessaging({ chatId: props.chatId, setChatId: noop, chatIdParam: props.chatId, router,
    appProjectId: props.projectId, activeVersionId: derived.activeVersionId, latestKnownVersionId: derived.latestVersionId,
    userVersionSelection, selectedModelTier: DEFAULT_MODEL_TIER, enableImageGenerations: false, enableThinking: false,
    setMessages, mutateVersions: noop, setCurrentPreviewUrl: noop, resetBeforeCreateChat: noop,
  });
  const callbacks = useBuilderCallbacks({ chatId: props.chatId, currentPreviewUrl: null, sendMessage: messaging.sendMessage,
    effectiveVersionsList: derived.effectiveVersionsList, bumpPreviewRefreshToken: noop,
    setSelectedVersionId, onUserVersionSelect, setCurrentPreviewUrl: noop, setIsVersionPanelCollapsed: noop,
  });
  const pendingCreatedVersionRef = useRef<PendingCreatedVersion | null>(null);
  useBuilderVersionSelectionSync({ chatId: props.chatId, chatIdParam: props.chatId, chatExternalProjectId: null,
    entryIntentActive: false, externalProjectId: null, hasEntryParams: false, isIntentionalReset: false,
    selectedVersionId, versionIdSet: derived.versionIdSet, pendingCreatedVersionRef, router,
    setChatId: noop, setExternalProjectId: noop, setIsIntentionalReset: noop, setSelectedVersionId,
  });
  return { ...messaging, ...callbacks, activeVersionId: derived.activeVersionId, userVersionSelection };
}

/** Build orders only: each broken stream also reads its receipt (GET, unreachable here). */
const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); resetInitBuildChoices(); fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => String(url).endsWith("/build-request")
    ? new Response(null, { status: 503 })
    : new Response(new ReadableStream({
      pull(controller) { controller.error(new TypeError("network error")); },
    }), { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); resetInitBuildChoices(); });

describe("manual base-version intent versus automatic version synchronization", () => {
  it("keeps the already-handled picker event when a definite stale-base rejection rebases the attempt", async () => {
    const props = { projectId: crypto.randomUUID(), chatId: "version-chat", versions: initialVersions };
    const view = renderHook(useVersionFlow, { initialProps: props });
    act(() => view.result.current.handleVersionSelect("ver_1"));
    fetchMock.mockResolvedValueOnce(Response.json({ reason: "stale_base_version", latestVersionId: "ver_4" }, { status: 409 }));
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect(posts()).toHaveLength(2);
    const rebased = posts()[1][1] as RequestInit;
    expect(JSON.parse(String(rebased.body)).meta.engineBaseVersionId).toBe("ver_4");
    view.rerender({ ...props, versions: [version(4), ...initialVersions] });
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect(posts()).toHaveLength(3);
    expect((posts()[2][1] as RequestInit).headers).toEqual(rebased.headers);
    expect((posts()[2][1] as RequestInit).body).toBe(rebased.body);
  });

  it("retires an init receipt only when the next send deliberately chooses a base version", () => {
    const project = crypto.randomUUID();
    const intent = buildRequestIntent("Samma ändring", { options: {} });
    const initial = pendingBuildRequest(`${project}:new`, intent, "/api/engine/chats/stream", { message: "Samma ändring" });
    bindPendingBuildChat(initial.scope, initial.id, "version-chat");
    const selected = pendingBuildRequest(`${project}:version-chat`, intent, "/api/engine/chats/version-chat/stream",
      { message: "Samma ändring", meta: { engineBaseVersionId: "ver_1" } },
      { scope: initial.scope, chatId: "version-chat" }, { id: crypto.randomUUID(), versionId: "ver_1" });
    expect(selected.id).not.toBe(initial.id);
    expect(sessionStorage.getItem(`sajtmaskin:pending-build:${initial.scope}`)).toBeNull();
    expect(pendingBuildRequest(selected.scope, intent, selected.url, {}, { scope: initial.scope, chatId: "version-chat" }).id).toBe(selected.id);
  });

  it("does not carry a manual picker event into another chat or project", () => {
    const props = { projectId: crypto.randomUUID(), chatId: "version-chat", versions: initialVersions };
    const view = renderHook(useVersionFlow, { initialProps: props });
    act(() => view.result.current.handleVersionSelect("ver_1"));
    expect(view.result.current.userVersionSelection?.versionId).toBe("ver_1");
    view.rerender({ ...props, chatId: "another-chat" });
    expect(view.result.current.userVersionSelection).toBeUndefined();
    view.rerender({ ...props, projectId: crypto.randomUUID() });
    expect(view.result.current.userVersionSelection).toBeUndefined();
  });

  it("H20: builds the same instruction on a just-restored version instead of reusing the order a lost connection left behind", async () => {
    const props = { projectId: crypto.randomUUID(), chatId: "version-chat", versions: initialVersions };
    const view = renderHook(useVersionFlow, { initialProps: props });
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    const first = posts()[0][1] as RequestInit;
    expect(JSON.parse(String(first.body)).meta.engineBaseVersionId).toBe("ver_3");

    // Återställ answers with the id of the draft it just created, and the
    // version history selects it before the version list has been refetched.
    act(() => view.result.current.handleVersionSelect("ver_5"));
    view.rerender({ ...props, versions: [version(5), ...initialVersions] });
    expect(view.result.current.activeVersionId).toBe("ver_5");

    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect(posts()).toHaveLength(2);
    const next = posts()[1][1] as RequestInit;
    expect(next.headers).not.toEqual(first.headers);
    expect(JSON.parse(String(next.body)).meta.engineBaseVersionId).toBe("ver_5");
    view.unmount();
  });

  it.each(["manual-other", "automatic", "manual-same"] as const)("keeps the correct order after a disconnected send: %s", async (change) => {
    const projectId = crypto.randomUUID();
    const props = { projectId, chatId: "version-chat", versions: initialVersions };
    const view = renderHook(useVersionFlow, { initialProps: props });
    expect(view.result.current.activeVersionId).toBe("ver_3");
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(first.body)).meta.engineBaseVersionId).toBe("ver_3");

    if (change !== "manual-other") {
      view.rerender({ ...props, versions: [version(4), ...initialVersions] });
      expect(view.result.current.activeVersionId).toBe("ver_4");
      expect(view.result.current.userVersionSelection).toBeUndefined();
    }
    if (change !== "automatic") {
      act(() => view.result.current.handleVersionSelect(change === "manual-other" ? "ver_1" : "ver_3"));
      expect(view.result.current.userVersionSelection?.versionId).toBe(change === "manual-other" ? "ver_1" : "ver_3");
    }
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect(posts()).toHaveLength(2);
    const next = posts()[1][1] as RequestInit;
    if (change === "manual-other") {
      expect(next.headers).not.toEqual(first.headers);
      expect(JSON.parse(String(next.body)).meta.engineBaseVersionId).toBe("ver_1");
      expect(JSON.parse(String(next.body)).meta.engineLatestKnownVersionId).toBe("ver_3");
    } else {
      expect(next.headers).toEqual(first.headers);
      expect(next.body).toBe(first.body);
    }

    // A real automatic guard clears a selected id removed by the refetch.
    // The already-handled manual event must not keep creating new identities.
    view.rerender({ ...props, versions: [version(4), version(2)] });
    expect(view.result.current.activeVersionId).toBe("ver_4");
    await act(async () => { await view.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect((posts()[2][1] as RequestInit).headers).toEqual(next.headers);
    expect((posts()[2][1] as RequestInit).body).toBe(next.body);
    view.unmount();

    const reloaded = renderHook(useVersionFlow, { initialProps: { ...props, versions: [version(4), version(2)] } });
    expect(reloaded.result.current.userVersionSelection).toBeUndefined();
    await act(async () => { await reloaded.result.current.sendMessage("Ändra rubriken till Sommar"); });
    expect((posts()[3][1] as RequestInit).headers).toEqual(next.headers);
    expect((posts()[3][1] as RequestInit).body).toBe(next.body);
    reloaded.unmount();
  });
});
