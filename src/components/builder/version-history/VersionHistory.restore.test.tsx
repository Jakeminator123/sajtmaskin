import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VersionHistory } from "../VersionHistory";
import { WRITE_WAITS_FOR_BUILD_MESSAGE } from "@/lib/builder/build-in-progress";

// Minimal stubs so the component renders in isolation.
vi.mock("@/lib/auth/auth-store", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "t@test.dev" },
    isAuthenticated: true,
    hasGitHub: false,
    isInitialized: true,
    fetchUser: vi.fn(),
  }),
}));

vi.mock("@/lib/hooks/useVersions", () => ({
  useVersions: () => ({ versions: [], isLoading: false, mutate: vi.fn() }),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();
vi.mock("sonner", () => ({
  toast: Object.assign(
    (..._args: unknown[]) => undefined,
    {
      success: (...a: unknown[]) => toastSuccess(...a),
      error: (...a: unknown[]) => toastError(...a),
      info: (...a: unknown[]) => toastInfo(...a),
      message: vi.fn(),
    },
  ),
}));

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({}), { status: 200 }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("VersionHistory — restore → preview-resync (fas 4)", () => {
  beforeEach(() => {
    toastSuccess.mockReset();
    toastError.mockReset();
    toastInfo.mockReset();
  });

  it("säger lugnt att bygget pågår när servern svarar 409 generation_in_progress, och byter ingen version", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/versions") && init?.method === "POST") {
        // The chat lock's own 409 body (`chatGenerationLockFailureResponse("held")`).
        return new Response(JSON.stringify({
          error: "generation_in_progress", reason: "generation_in_progress",
          message: "En generation pågår redan för den här sajten. Vänta tills den är klar.", chatId: "chat_1",
        }), { status: 409, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const onVersionSelect = vi.fn();
    const onPreviewResync = vi.fn();
    render(
      <VersionHistory
        chatId="chat_1"
        selectedVersionId={null}
        onVersionSelect={onVersionSelect}
        onPreviewResync={onPreviewResync}
        versions={[
          {
            id: "ver_old",
            versionId: "ver_old",
            canPin: false,
            versionNumber: 1,
            createdAt: new Date("2026-07-01T10:00:00Z").toISOString(),
            releaseState: "draft",
            verificationState: "pending",
          } as never,
        ]}
        mutateVersions={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Återställ som ny draftversion/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Återställ$/ }));

    await waitFor(() => {
      expect(toastInfo).toHaveBeenCalledWith(WRITE_WAITS_FOR_BUILD_MESSAGE);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(onVersionSelect).not.toHaveBeenCalled();
    expect(onPreviewResync).not.toHaveBeenCalled();
  });

  it("anropar onVersionSelect OCH onPreviewResync med den nya versionId efter lyckad restore", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/versions") && init?.method === "POST") {
        return new Response(JSON.stringify({ success: true, versionId: "ver_new" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // Alla övriga (SWR: collaboration-summaries, preview-status, …) → tomt ok-svar.
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.mocked(globalThis.fetch).mockImplementation(fetchMock);

    const onVersionSelect = vi.fn();
    const onPreviewResync = vi.fn();

    render(
      <VersionHistory
        chatId="chat_1"
        selectedVersionId={null}
        onVersionSelect={onVersionSelect}
        onPreviewResync={onPreviewResync}
        versions={[
          {
            id: "ver_old",
            versionId: "ver_old",
            canPin: false,
            versionNumber: 1,
            createdAt: new Date("2026-07-01T10:00:00Z").toISOString(),
            releaseState: "draft",
            verificationState: "pending",
          } as never,
        ]}
        mutateVersions={vi.fn(async () => undefined)}
      />,
    );

    // Öppna bekräftelsedialogen via radens restore-knapp.
    fireEvent.click(screen.getByRole("button", { name: /Återställ som ny draftversion/i }));

    // Bekräfta i dialogen.
    const confirmButton = await screen.findByRole("button", { name: /^Återställ$/ });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(onVersionSelect).toHaveBeenCalledWith("ver_new");
    });
    await waitFor(() => {
      expect(onPreviewResync).toHaveBeenCalledWith("ver_new");
    });

    // Ordning: onVersionSelect innan onPreviewResync.
    expect(onVersionSelect.mock.invocationCallOrder[0]).toBeLessThan(
      onPreviewResync.mock.invocationCallOrder[0],
    );
  });

  it("låter inte radklick byta version när selectDisabled är satt", () => {
    const onVersionSelect = vi.fn();
    render(
      <VersionHistory
        chatId="chat_1"
        selectedVersionId="ver_old"
        onVersionSelect={onVersionSelect}
        selectDisabled
        versions={[
          {
            id: "ver_old",
            versionId: "ver_old",
            canPin: false,
            versionNumber: 1,
            createdAt: new Date("2026-07-01T10:00:00Z").toISOString(),
            releaseState: "draft",
            verificationState: "pending",
          } as never,
        ]}
      />,
    );

    fireEvent.click(screen.getByText("v1"));
    expect(onVersionSelect).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: /Återställ som ny draftversion/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});

const PREVIEW_URL = "https://demo.example/cafe-lindgren";

/**
 * V-11 (rig test 2026-11-11): the card showed "Degraderad", "Ej verifierad",
 * "F2 Product Postcheck skipped (product_postcheck_skipped:…" and the raw
 * preview URL. Codes and URL now live behind "Tekniska detaljer".
 */
describe("VersionHistory — kortet på begriplig svenska", () => {
  it("visar ingen intern kod eller rå URL utanför detaljvyn", () => {
    render(
      <VersionHistory
        chatId="chat_1"
        selectedVersionId={null}
        onVersionSelect={vi.fn()}
        versions={[
          {
            id: "ver_1",
            versionId: "ver_1",
            canPin: false,
            versionNumber: 1,
            createdAt: new Date("2026-11-11T14:23:00Z").toISOString(),
            releaseState: "draft",
            verificationState: "pending",
            demoUrl: PREVIEW_URL,
            verificationSummary:
              "F2 Product Postcheck skipped (product_postcheck_skipped: preview_not_running).",
            busStatus: {
              phase: "done",
              degradations: [
                {
                  kind: "product_postcheck_skipped",
                  message:
                    "F2 Product Postcheck skipped (product_postcheck_skipped: preview_not_running).",
                  meta: { skippedReason: "preview_not_running" },
                },
              ],
            },
          } as never,
        ]}
        mutateVersions={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByText("Klar med anmärkning")).toBeTruthy();
    expect(
      screen.getByText(
        "Produktkontrollen hoppades över: förhandsvisningen var inte igång för den här versionen.",
      ),
    ).toBeTruthy();
    for (const jargon of ["Degraderad", "Ej verifierad", "Preview-URL finns", "VM live"]) {
      expect(screen.queryByText(jargon)).toBeNull();
    }

    const details = screen.getByText("Tekniska detaljer").closest("details");
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    const url = screen.getByText(PREVIEW_URL);
    expect(url.closest("details")).toBe(details);
    for (const node of screen.getAllByText(/product_postcheck_skipped/)) {
      expect(node.closest("details")).toBe(details);
    }
  });
});

// Ägarbeslut 2026-12-10: HTML-sidan före bygget heter «skiss» överallt. Version 1
// från mejllänken bär märket «Skiss», och inget i listan heter «Utkast» längre.
describe("VersionHistory — skissens version", () => {
  it("märker mejllänkens version 1 «Skiss» och visar inget «Utkast» bredvid", () => {
    render(
      <VersionHistory
        chatId="chat_1"
        selectedVersionId={null}
        onVersionSelect={vi.fn()}
        versions={[
          {
            id: "ver_sketch",
            versionId: "ver_sketch",
            canPin: false,
            versionNumber: 1,
            createdAt: new Date("2026-12-10T10:00:00Z").toISOString(),
            releaseState: "draft",
            verificationState: "pending",
            editKind: "kostnadsfri_draft",
          } as never,
        ]}
        mutateVersions={vi.fn(async () => undefined)}
      />,
    );

    const badge = screen.getByText("Skiss");
    expect(badge.getAttribute("title")).toContain("förlaga");
    expect(screen.queryByText("Utkast")).toBeNull();
  });
});
