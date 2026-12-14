import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { VersionDiagnosticsDialog } from "./VersionDiagnosticsDialog";
import { registerBuilderBridge } from "@/lib/openclaw/builder-bridge";

const { dispatchAutoFixEventMock } = vi.hoisted(() => ({
  dispatchAutoFixEventMock: vi.fn(),
}));

vi.mock("@/lib/hooks/chat/auto-fix-events", () => ({
  dispatchAutoFixEvent: dispatchAutoFixEventMock,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  dispatchAutoFixEventMock.mockReset();
});

describe("VersionDiagnosticsDialog — felbesked (F-27)", () => {
  const props = { chatId: "c1", versionId: "v1", open: true, onOpenChange: vi.fn() };

  it.each([
    [404, { error: "Version not found" }, "Versionen hittades inte. Den kan ha tagits bort."],
    [500, { error: "Failed to load version error logs" }, "Kunde inte ladda diagnostiken (HTTP 500). Försök igen."],
    [503, { error: "Herovalet kunde inte hämtas. Försök igen.", retryable: true }, "Herovalet kunde inte hämtas. Försök igen."],
  ])("visar ett svenskt besked för HTTP %s", async (status, body, expected) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
    render(<VersionDiagnosticsDialog {...props} />);
    expect(await screen.findByText(expected)).toBeTruthy();
    expect(screen.queryByText(/Failed|not found/)).toBeNull();
  });

  it("visar ett svenskt besked när anropet inte når fram", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    render(<VersionDiagnosticsDialog {...props} />);
    expect(
      await screen.findByText("Kunde inte ladda diagnostiken. Kontrollera anslutningen och försök igen."),
    ).toBeTruthy();
  });
});

describe("VersionDiagnosticsDialog", () => {
  it("sends the current receipt's revision through the normal chat only on explicit confirmation", async () => {
    const revision = "a".repeat(32);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      success: true, logs: [], summary: { heroCorrectionRevision: revision,
        heroReceipt: { requested: { kind: "none" }, status: "mismatch" } },
    })));
    const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" } as const));
    const unregister = registerBuilderBridge({
      getChatId: () => "c1", getActiveVersionId: () => "v1", canSend: () => true, sendMessage, cancelGeneration: vi.fn(),
    });
    try {
      const props = { chatId: "c1", versionId: "v1", open: true, onOpenChange: vi.fn() };
      const view = render(<VersionDiagnosticsDialog {...props} />);
      await screen.findByRole("heading", { name: "Ditt heroval" });
      expect(screen.queryByRole("button", { name: "Tillämpa mitt heroval" })).toBeNull();
      view.rerender(<VersionDiagnosticsDialog {...props} isLatestVersion />);
      expect(sendMessage).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Tillämpa mitt heroval" }));
      expect(sendMessage).toHaveBeenCalledWith("Tillämpa mitt heroval på startsidan.", {
        engineBaseVersionIdOverride: "v1", heroCorrectionFilesRevision: revision,
      });
    } finally { unregister(); }
  });
  it("explicitly confirms a prior order for a separate current base", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, logs: [], summary: {
      heroReceipt: { requested: null, status: "unverified" }, heroCorrectionRevision: "r2",
      heroCorrectionSource: { versionId: "v1", filesRevision: "r1", versionNumber: 1 },
    } })));
    const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" } as const));
    const unregister = registerBuilderBridge({ getChatId: () => "c", getActiveVersionId: () => "v2", canSend: () => true, sendMessage, cancelGeneration: vi.fn() });
    try {
      render(<VersionDiagnosticsDialog chatId="c" versionId="v2" isLatestVersion open onOpenChange={vi.fn()} />);
      fireEvent.click(await screen.findByRole("button", { name: "Tillämpa herovalet från v1" }));
      expect(sendMessage).toHaveBeenCalledWith("Tillämpa herovalet från v1 på startsidan.", {
        engineBaseVersionIdOverride: "v2", heroCorrectionFilesRevision: "r2", heroCorrectionSource: { versionId: "v1", filesRevision: "r1" },
      });
    } finally { unregister(); }
  });
  it("shows the requested medium, placement and current verdict in version diagnostics", async () => {
    const fetcher = vi.fn(async () => Response.json({
      success: true,
      logs: [],
      summary: { heroReceipt: { requested: { kind: "video", placement: "after-title" }, status: "mismatch" } },
    }));
    vi.stubGlobal("fetch", fetcher);
    render(<VersionDiagnosticsDialog chatId="chat-1" versionId="version-1" open onOpenChange={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "Ditt heroval" })).toBeTruthy();
    expect(screen.getByText(/video efter rubriken/)).toBeTruthy();
    expect(screen.getByText(/filrevisionen · Avviker/)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/versions/version-1/error-log?includeHero=1"), expect.anything());
  });

  it("labels the selected version and separates current, unscoped, and historical logs", async () => {
    const logs = [
      {
        id: "unscoped",
        level: "info",
        category: "preview",
        message: "Current unscoped observation",
        meta: {},
      },
      {
        id: "current",
        level: "info",
        category: "editorial",
        message: "Current pass observation",
        meta: { logPassId: "pass-new" },
      },
      {
        id: "historical",
        level: "error",
        category: "quality-gate:typecheck",
        message: "Historical failure",
        meta: { logPassId: "pass-old" },
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          success: true,
          logs,
          summary: {
            latestPassId: "pass-new",
            activeTotal: 2,
            activeByLevel: { info: 2, warning: 0, error: 0 },
          },
        }),
      ),
    );

    render(
      <VersionDiagnosticsDialog
        chatId="chat-1"
        versionId="version-1"
        versionLabel="v7.1"
        open
        onOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("Current pass observation")).toBeTruthy();
    expect(screen.getByText(/Vald version:/).textContent).toContain("v7.1");
    expect(screen.getByRole("heading", { name: "Aktuellt körpass" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Observationer utan körpass" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Historiska körpass" })).toBeTruthy();
    expect(screen.getByText("Current unscoped observation")).toBeTruthy();

    const historicalDetails = screen.getByText(/Tidigare körpass · pass-old/).closest("details");
    expect(historicalDetails?.hasAttribute("open")).toBe(false);
    expect((screen.getByRole("button", { name: "Kör autofix" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("Historical failure")).toBeTruthy();
  });

  it("hides stale diagnostics and blocks autofix while a new version is loading", async () => {
    let resolveSecondResponse: (response: Response) => void = () => {
      throw new Error("Second diagnostics response was not initialized");
    };
    const secondResponse = new Promise<Response>((resolve) => {
      resolveSecondResponse = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          logs: [
            {
              id: "v1-error",
              level: "error",
              category: "quality-gate:typecheck",
              message: "Fix version one",
              meta: { logPassId: "pass-v1" },
            },
          ],
          summary: {
            latestPassId: "pass-v1",
            activeTotal: 1,
            activeByLevel: { info: 0, warning: 0, error: 1 },
          },
        }),
      )
      .mockImplementationOnce(() => secondResponse);
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <VersionDiagnosticsDialog
        chatId="chat-1"
        versionId="version-1"
        versionLabel="v1"
        open
        onOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("Fix version one")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Kör autofix" }) as HTMLButtonElement).disabled).toBe(
      false,
    );

    rerender(
      <VersionDiagnosticsDialog
        chatId="chat-1"
        versionId="version-2"
        versionLabel="v2"
        open
        onOpenChange={vi.fn()}
      />,
    );

    expect(screen.queryByText("Fix version one")).toBeNull();
    expect(screen.getByText(/Vald version:/).textContent).toContain("v2");
    expect((screen.getByRole("button", { name: "Kör autofix" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    resolveSecondResponse(
      Response.json({
        success: true,
        logs: [
          {
            id: "v2-error",
            level: "error",
            category: "quality-gate:lint",
            message: "Fix version two",
            meta: { logPassId: "pass-v2" },
          },
        ],
        summary: {
          latestPassId: "pass-v2",
          activeTotal: 1,
          activeByLevel: { info: 0, warning: 0, error: 1 },
        },
      }),
    );

    expect(await screen.findByText("Fix version two")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kör autofix" }));
    expect(dispatchAutoFixEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat-1",
        versionId: "version-2",
        reasons: ["Fix version two"],
      }),
    );
  });
});
