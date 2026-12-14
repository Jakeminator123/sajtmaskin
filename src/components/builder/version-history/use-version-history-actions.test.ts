import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MouseEvent } from "react";
import type { VersionSummary } from "./types";
import { useVersionHistoryActions } from "./use-version-history-actions";
import { useCampaignRegisterGate } from "@/lib/kostnadsfri/campaign-register-gate";
import { WRITE_WAITS_FOR_BUILD_MESSAGE } from "@/lib/builder/build-in-progress";

const swr = vi.hoisted(() => vi.fn((_key: unknown, _fetcher: unknown, _config: unknown) => ({ data: undefined })));
vi.mock("swr", () => ({ default: swr }));
vi.mock("@/lib/hooks/useVersions", () => ({
  useVersions: () => ({ versions: [], isLoading: false, mutate: vi.fn() }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/auth-store", () => ({
  useAuth: () => ({ user: null, isAuthenticated: true, hasGitHub: false, isInitialized: true, fetchUser: vi.fn() }),
  useAuthStore: { getState: () => auth },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  swr.mockClear();
  auth.user = null;
  useCampaignRegisterGate.setState({ request: null, resume: null });
});

it("connects the history's IDs and chat to the bounded summary fetcher", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
    summaries: { v1: { approvalStatus: "approved", unresolvedCount: 1 } },
  }));
  vi.stubGlobal("fetch", fetchMock);
  renderHook(() => useVersionHistoryActions({
    chatId: "chat_actual", selectedVersionId: null,
    versions: [{ id: "v1" }, { versionId: "v2" }] as VersionSummary[],
    onVersionSelect: vi.fn(),
  }));
  const [key, fetcher] = swr.mock.calls.find(([key]) =>
    Array.isArray(key) && key[0] === "collaboration-summaries")!;
  const result = await (fetcher as (key: unknown) => Promise<unknown>)(key);
  expect(result).toEqual({ summaries: { v1: { approvalStatus: "approved", unresolvedCount: 1 } } });
  const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
  expect(url.pathname).toBe("/api/engine/chats/chat_actual/versions/collaboration-summaries");
  expect(url.searchParams.get("versionIds")).toBe("v1,v2");
});

describe("manual server repair acceptance", () => {
  it("does not accept on reopen; the explicit click accepts and clears loading", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      success: true, versionId: "v_repaired", previewUrl: "https://preview.example/repaired",
    })));
    vi.stubGlobal("fetch", fetchMock);
    const onVersionSelect = vi.fn();
    const mutateVersions = vi.fn();
    const version = {
      id: "v1", versionId: "v1", canPin: false, verificationState: "repair_available",
      hasPendingRepair: true,
    } as VersionSummary;
    const { result } = renderHook(() => useVersionHistoryActions({
      chatId: "c1", selectedVersionId: "v1", versions: [version],
      onVersionSelect, mutateVersions,
    }));
    expect(result.current.primaryRepairVersion?.id).toBe("v1");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onVersionSelect).not.toHaveBeenCalled();
    const stopPropagation = vi.fn();
    await act(async () => {
      await result.current.handleAcceptRepair({ stopPropagation } as unknown as MouseEvent, version);
    });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/engine/chats/c1/accept-repair");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: '{"versionId":"v1"}' });
    expect(mutateVersions).toHaveBeenCalledOnce();
    expect(onVersionSelect).toHaveBeenCalledWith("v_repaired", "https://preview.example/repaired");
    expect(result.current.acceptingRepairVersionId).toBeNull();
  });

  it("säger lugnt att bygget pågår när servern svarar 409 generation_in_progress, och byter ingen version", async () => {
    toast.info.mockClear();
    toast.error.mockClear();
    toast.success.mockClear();
    // The chat lock's own 409 body (`chatGenerationLockFailureResponse("held")`).
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({
      error: "generation_in_progress", reason: "generation_in_progress",
      message: "En generation pågår redan för den här sajten. Vänta tills den är klar.", chatId: "c1",
    }, { status: 409 })));
    const onVersionSelect = vi.fn();
    const mutateVersions = vi.fn();
    const version = {
      id: "v1", versionId: "v1", canPin: false, verificationState: "repair_available",
      hasPendingRepair: true,
    } as VersionSummary;
    const { result } = renderHook(() => useVersionHistoryActions({
      chatId: "c1", selectedVersionId: "v1", versions: [version],
      onVersionSelect, mutateVersions,
    }));
    await act(async () => {
      await result.current.handleAcceptRepair({ stopPropagation: vi.fn() } as unknown as MouseEvent, version);
    });
    expect(toast.info).toHaveBeenCalledWith(WRITE_WAITS_FOR_BUILD_MESSAGE);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(mutateVersions).not.toHaveBeenCalled();
    expect(onVersionSelect).not.toHaveBeenCalled();
    expect(result.current.acceptingRepairVersionId).toBeNull();
  });
});

// #2024-fyndet: versionshistorikens GitHub-export frågade inte registreringsgrinden.
describe("Exportera till GitHub i versionshistoriken", () => {
  const version = { id: "ver_old", versionId: "ver_old", canPin: false } as VersionSummary;
  const click = () => ({ stopPropagation: vi.fn() }) as unknown as MouseEvent;

  function setup() {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({})));
    return renderHook(() => useVersionHistoryActions({
      chatId: "chat_1", selectedVersionId: null, versions: [version], onVersionSelect: vi.fn(),
    }));
  }

  it("öppnar registreringen med chatt och vald version för ett osparat kampanjkonto", () => {
    auth.user = { id: "user_campaign", provider: "kostnadsfri" };
    const { result } = setup();

    act(() => result.current.handleOpenGitHubExport(click(), version));

    expect(result.current.githubExportVersionId).toBeNull();
    expect(useCampaignRegisterGate.getState().request).toEqual({
      intent: "github",
      chatId: "chat_1",
      versionId: "ver_old",
    });
  });

  it("öppnar exportdialogen direkt för ett vanligt konto", () => {
    auth.user = { id: "user_1", provider: "email" };
    const { result } = setup();

    act(() => result.current.handleOpenGitHubExport(click(), version));

    expect(result.current.githubExportVersionId).toBe("ver_old");
    expect(useCampaignRegisterGate.getState().request).toBeNull();
  });
});

// F-12 (bugglistan 2026-12-14): knappen laddade upp hela källkoden som en
// publik fil och öppnade den publika adressen.
describe("ZIP utan hemligheter i versionshistoriken", () => {
  const version = { id: "ver_1", versionId: "ver_1", canPin: false } as VersionSummary;

  it("öppnar ägarens egen nedladdning från servern, utan uppladdning", async () => {
    auth.user = { id: "user_1", provider: "email" };
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({}));
    const open = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("open", open);
    const { result } = renderHook(() => useVersionHistoryActions({
      chatId: "chat_1", selectedVersionId: null, versions: [version], onVersionSelect: vi.fn(),
    }));

    await act(async () => {
      await result.current.handleDownloadShareableZip({ stopPropagation: vi.fn() } as unknown as MouseEvent, version);
    });

    expect(open).toHaveBeenCalledExactlyOnceWith(
      "/api/engine/chats/chat_1/versions/ver_1/export",
      "_blank",
      "noopener,noreferrer",
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/export"))).toBe(false);
    expect(result.current.exportingVersionId).toBeNull();
  });
});
