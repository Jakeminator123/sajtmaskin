import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useBuilderDeployActions } from "./useBuilderDeployActions";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  }),
}));

const persistVersionErrorLogsShared = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/hooks/chat/post-checks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/chat/post-checks")>()),
  persistVersionErrorLogs: persistVersionErrorLogsShared,
}));

function makeArgs(
  overrides: Partial<Parameters<typeof useBuilderDeployActions>[0]> = {},
): Parameters<typeof useBuilderDeployActions>[0] {
  return {
    selectedVersionIdRef: { current: null },
    latestVersionIdRef: { current: null },
    chatId: "chat_1",
    activeVersionId: "ver_1",
    activeDeploymentId: null,
    deployReadiness: null,
    isDeploying: false,
    isMediaEnabled: false,
    enableBlobMedia: false,
    domainQuery: "",
    deployNameInput: "Mitt projekt",
    isDeployNameSaving: false,
    appProjectId: "proj_1",
    appProjectName: "Mitt projekt",
    hydratedProjectName: null,
    applyInstructionsOnce: false,
    pendingInstructionsRef: { current: null },
    pendingInstructionsOnceRef: { current: null },
    setSelectedVersionId: vi.fn(),
    setIsDeploying: vi.fn(),
    setDomainManagerOpen: vi.fn(),
    setSeoReport: vi.fn(),
    setLastDeployVercelProjectId: vi.fn(),
    setActiveDeploymentId: vi.fn(),
    setDomainResults: vi.fn(),
    setIsDomainSearching: vi.fn(),
    setDeployNameDialogOpen: vi.fn(),
    setDeployNameError: vi.fn(),
    setDeployNameInput: vi.fn(),
    setIsDeployNameSaving: vi.fn(),
    setPendingProjectName: vi.fn(),
    setAppProjectName: vi.fn(),
    setCustomInstructions: vi.fn(),
    setApplyInstructionsOnce: vi.fn(),
    resolveSuggestedProjectName: vi.fn(() => "Mitt projekt"),
    mutateChat: vi.fn(),
    mutateVersions: vi.fn(),
    validateCss: vi.fn(async () => null),
    ...overrides,
  };
}

function findPreferencesCall(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.find(
    (call) => typeof call[0] === "string" && call[0].includes("/preferences"),
  );
}

function findDeployCall(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.find(
    (call) => typeof call[0] === "string" && call[0].includes("/api/v0/deployments"),
  );
}

// #486 Fix B: `mergeSeoPatch` (`preferences/route.ts`) keeps the persisted
// value for any OMITTED field — only an explicit `null` clears it. A blank
// siteUrl must therefore be sent as `null`, not omitted, or a previously
// saved SEO-fallback URL could never be cleared from the builder UI.
describe("useBuilderDeployActions — handleConfirmDeploy SEO preferences PATCH (#486 Fix B)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (typeof url === "string" && url.includes("/preferences")) {
          return { ok: true, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          json: async () => ({ url: "https://demo.vercel.app", id: "dep_1" }),
        } as Response;
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends siteUrl: null when opting in with a blank siteUrl (clears the fallback)", async () => {
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: true, siteUrl: "   " },
      });
    });

    const call = findPreferencesCall(fetch as unknown as ReturnType<typeof vi.fn>);
    expect(call).toBeTruthy();
    const body = JSON.parse((call?.[1] as RequestInit).body as string);
    expect(body).toEqual({ seo: { optIn: true, siteUrl: null } });
  });

  it("keeps a real siteUrl when provided", async () => {
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: true, siteUrl: "https://example.com" },
      });
    });

    const call = findPreferencesCall(fetch as unknown as ReturnType<typeof vi.fn>);
    expect(call).toBeTruthy();
    const body = JSON.parse((call?.[1] as RequestInit).body as string);
    expect(body).toEqual({ seo: { optIn: true, siteUrl: "https://example.com" } });
  });

  it("sends only optIn:false when opting out (no siteUrl field at all)", async () => {
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: false, siteUrl: "" },
      });
    });

    const call = findPreferencesCall(fetch as unknown as ReturnType<typeof vi.fn>);
    expect(call).toBeTruthy();
    const body = JSON.parse((call?.[1] as RequestInit).body as string);
    expect(body).toEqual({ seo: { optIn: false } });
  });
});

// #519 P2 (Codex review round 2): the deploy body OMITS `siteUrl` when it's
// blank, so `resolveDeploySeoOptions` falls back to whatever is still
// persisted. If the clear-PATCH fails, a silent best-effort deploy would
// publish STALE robots/sitemap/canonical metadata. Only the clear-fallback
// case must abort; setting a real URL keeps today's best-effort (the deploy
// body carries the new value regardless of PATCH success).
describe("useBuilderDeployActions — handleConfirmDeploy aborts deploy on a failed SEO-fallback clear (#519 P2)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("aborts the deploy and shows an error toast when clearing siteUrl and the PATCH fails (500)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (typeof url === "string" && url.includes("/preferences")) {
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          json: async () => ({ url: "https://demo.vercel.app", id: "dep_1" }),
        } as Response;
      }),
    );
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: true, siteUrl: "   " },
      });
    });

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(findPreferencesCall(fetchMock)).toBeTruthy();
    expect(findDeployCall(fetchMock)).toBeFalsy();
    expect(toast.error).toHaveBeenCalled();
  });

  it("continues the deploy when clearing siteUrl and the PATCH succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (typeof url === "string" && url.includes("/preferences")) {
          return { ok: true, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          json: async () => ({ url: "https://demo.vercel.app", id: "dep_1" }),
        } as Response;
      }),
    );
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: true, siteUrl: "   " },
      });
    });

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(findPreferencesCall(fetchMock)).toBeTruthy();
    expect(findDeployCall(fetchMock)).toBeTruthy();
  });

  it("continues the deploy (best-effort) when setting a real siteUrl and the PATCH fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (typeof url === "string" && url.includes("/preferences")) {
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          json: async () => ({ url: "https://demo.vercel.app", id: "dep_1" }),
        } as Response;
      }),
    );
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));

    await act(async () => {
      await result.current.handleConfirmDeploy({
        seo: { optIn: true, siteUrl: "https://example.com" },
      });
    });

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(findPreferencesCall(fetchMock)).toBeTruthy();
    expect(findDeployCall(fetchMock)).toBeTruthy();
  });
});

// Prod 2026-09-08 (chat 4a2aa301): `done` selected the new version before the
// `/versions` refetch contained it, so the fresh-version guard cleared the
// selection and `activeVersionId` flickered v3 → v2 → v3. The done path must
// register the id as freshly created BEFORE selecting it.
describe("useBuilderDeployActions — handleGenerationComplete fresh-version grace", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({}) }) as Response),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks the completed versionId as pending-created before selecting it", async () => {
    const order: string[] = [];
    const pendingCreatedVersionRef: { current: { id: string; ts: number } | null } = {
      current: null,
    };
    const setSelectedVersionId = vi.fn((id: unknown) => {
      order.push(`select:${String(id)}:pending=${pendingCreatedVersionRef.current?.id ?? "none"}`);
    });
    const { result } = renderHook(() =>
      useBuilderDeployActions(makeArgs({ pendingCreatedVersionRef, setSelectedVersionId })),
    );

    await act(async () => {
      await result.current.handleGenerationComplete({ chatId: "chat_1", versionId: "ver_3" });
    });

    expect(pendingCreatedVersionRef.current?.id).toBe("ver_3");
    expect(order).toEqual(["select:ver_3:pending=ver_3"]);
  });

  it("only marks + selects when the user was on the latest version and the stream asks for that", async () => {
    const pendingCreatedVersionRef: { current: { id: string; ts: number } | null } = {
      current: null,
    };
    const setSelectedVersionId = vi.fn();
    const { result } = renderHook(() =>
      useBuilderDeployActions(
        makeArgs({
          pendingCreatedVersionRef,
          setSelectedVersionId,
          selectedVersionIdRef: { current: "ver_1" },
          latestVersionIdRef: { current: "ver_2" },
        }),
      ),
    );

    await act(async () => {
      await result.current.handleGenerationComplete({
        chatId: "chat_1",
        versionId: "ver_3",
        onlySelectVersionIfWasLatest: true,
      });
    });

    expect(setSelectedVersionId).not.toHaveBeenCalled();
    expect(pendingCreatedVersionRef.current).toBeNull();
  });
});

// Reviewer P3: a pending repair offer keeps the escapes (`verdictKept`, nothing
// written), so the diagnostics must not claim they were normalized.
describe("useBuilderDeployActions — handleGenerationComplete normalize-text log", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    persistVersionErrorLogsShared.mockClear();
  });

  async function completeWithNormalizeAnswer(payload: Record<string, unknown>) {
    const fetchMock = vi.fn(async (url: string) =>
      new Response(JSON.stringify(url.includes("/normalize-text") ? payload : {}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useBuilderDeployActions(makeArgs()));
    await act(async () => {
      await result.current.handleGenerationComplete({ chatId: "chat_1", versionId: "ver_3" });
    });
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/normalize-text"))).toBe(
        true,
      ),
    );
    // Let the response handler run.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function loggedMessages(): string[] {
    return persistVersionErrorLogsShared.mock.calls.flatMap((call) =>
      ((call as unknown[])[0] as { logs: Array<{ message: string }> }).logs.map((l) => l.message),
    );
  }

  it("does not log 'Unicode escapes normalized.' when nothing was written (verdictKept)", async () => {
    await completeWithNormalizeAnswer({
      normalized: true,
      changed: true,
      changedFiles: 1,
      replacements: 1,
      verdictKept: true,
    });
    expect(loggedMessages()).not.toContain("Unicode escapes normalized.");
  });

  it("logs 'Unicode escapes normalized.' when the clean-up was written", async () => {
    await completeWithNormalizeAnswer({
      normalized: true,
      changed: true,
      changedFiles: 1,
      replacements: 1,
      fixed: true,
    });
    expect(loggedMessages()).toContain("Unicode escapes normalized.");
  });
});

describe("useBuilderDeployActions — republishWithFix after isolate 504 (C2)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("shows abort copy on HTTP 504, not 'En reparation körs redan'", async () => {
    const mutateVersions = vi.fn();
    const mutateChat = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "Task timed out after 950 seconds" }), {
          status: 504,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const { result } = renderHook(() =>
      useBuilderDeployActions(makeArgs({ activeDeploymentId: "dep_1", mutateVersions, mutateChat })),
    );

    await act(async () => {
      await result.current.republishWithFix();
    });

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("avbröts"),
    );
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining("körs redan"));
    expect(mutateVersions).toHaveBeenCalled();
  });

  it("shows abort copy when fetch dies (status 0 / Failed to fetch)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { result } = renderHook(() =>
      useBuilderDeployActions(makeArgs({ activeDeploymentId: "dep_1" })),
    );

    await act(async () => {
      await result.current.republishWithFix();
    });

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("avbröts"),
    );
  });
});

// V-03 (2026-11-11): the dialog prefilled "Bygg en hemsida för Café Lindgren,
// ett" and the address followed it.
describe("useBuilderDeployActions — handleOpenDeployDialog prefill", () => {
  it("uses the project's own name", () => {
    const args = makeArgs({ appProjectName: "Café Lindgren" });
    const { result } = renderHook(() => useBuilderDeployActions(args));
    act(() => result.current.handleOpenDeployDialog());
    expect(args.setDeployNameInput).toHaveBeenCalledWith("Café Lindgren");
    expect(args.resolveSuggestedProjectName).not.toHaveBeenCalled();
    expect(args.setDeployNameDialogOpen).toHaveBeenCalledWith(true);
  });

  it("replaces the placeholder name with the prompt suggestion, hosting name as fallback", () => {
    const resolveSuggestedProjectName = vi.fn(() => "Café Lindgren");
    const args = makeArgs({
      appProjectName: "Namnlöst projekt",
      hydratedProjectName: "sajtmaskin-bygg-en-hemsida-for-cafe-lindg-4ee58be9",
      resolveSuggestedProjectName,
    });
    const { result } = renderHook(() => useBuilderDeployActions(args));
    act(() => result.current.handleOpenDeployDialog());
    expect(resolveSuggestedProjectName).toHaveBeenCalledWith(
      "sajtmaskin-bygg-en-hemsida-for-cafe-lindg-4ee58be9",
    );
    expect(args.setDeployNameInput).toHaveBeenCalledWith("Café Lindgren");
  });
});
