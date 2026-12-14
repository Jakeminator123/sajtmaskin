/**
 * L5b PR M, prov 1 and 2: «Bygg direkt» and «Förbered» in the welcome before
 * the first build. The existing welcome tests (`PreviewPanelEmptyState.test.tsx`)
 * render without a preparation entry and keep today's welcome.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetInitBuildChoices } from "@/lib/builder/init-build-choices";
import { readPendingBuilderDraft } from "@/lib/builder/pending-builder-draft";
import {
  closePreparationSession,
  getPreparationSession,
} from "@/lib/builder/preparation/preparation-session";
import { publishWelcomeComposer } from "@/lib/builder/welcome-composer-bridge";

const searchParamsMock = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParamsMock.current,
}));

import { PreviewPanelEmptyState } from "./PreviewPanelEmptyState";

const BUILD_DIRECT = { name: /^Bygg direkt/ };
const PREPARE = { name: /^Förbered/ };

const fetchMock = vi.fn(async () => new Response("{}", { status: 404 }));

function renderWelcome(
  props: Partial<React.ComponentProps<typeof PreviewPanelEmptyState>> = {},
  entry: { signedIn?: boolean; projectId?: string | null } = {},
) {
  const onRequestSignIn = vi.fn();
  const preparation = { projectId: entry.projectId === undefined ? "proj_1" : entry.projectId, signedIn: entry.signedIn ?? true, onRequestSignIn };
  const view = render(
    <PreviewPanelEmptyState
      chatId={null}
      versionId={null}
      externalLoading={false}
      awaitingInput={false}
      awaitingInputOptions={[]}
      previewPending={false}
      preparation={preparation}
      {...props}
    />,
  );
  return { ...view, onRequestSignIn };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockClear();
  searchParamsMock.current = new URLSearchParams();
  publishWelcomeComposer(null);
  closePreparationSession();
  resetInitBuildChoices();
  sessionStorage.clear();
});

describe("Välkomsten: Bygg direkt och Förbered (prov 1)", () => {
  it("shows both buttons in the empty start with a description in the chat", () => {
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start: vi.fn() });
    renderWelcome();
    expect(screen.getByRole("button", BUILD_DIRECT)).toBeTruthy();
    expect(screen.getByRole("button", PREPARE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Skapa första utkastet/ })).toBeNull();
    // Byggförval stays where it was.
    expect(screen.getByRole("button", { name: /Byggförval/ })).toBeTruthy();
  });

  it("offers «Förbered» before anything is written, without a dead «Bygg direkt»", () => {
    renderWelcome();
    expect(screen.queryByRole("button", BUILD_DIRECT)).toBeNull();
    expect(screen.getByRole("button", PREPARE)).toBeTruthy();
  });

  it.each([
    ["an error", { previewBuildError: { stage: "preview-start" as const, message: "Live-preview kunde inte starta." } }],
    ["a question from the builder", { awaitingInput: true, awaitingInputQuestion: "Vilken stad?" }],
    ["a plan waiting for approval", { chatId: "chat_1", awaitingPlanApproval: true }],
    ["a return visit with a chat", { chatId: "chat_1", openingChat: true }],
    ["a build being created", { externalLoading: true }],
  ])("shows neither button for %s", (_case, props) => {
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start: vi.fn() });
    renderWelcome(props);
    expect(screen.queryByRole("button", BUILD_DIRECT)).toBeNull();
    expect(screen.queryByRole("button", PREPARE)).toBeNull();
  });

  it("shows neither button during a template import", () => {
    searchParamsMock.current = new URLSearchParams("templateId=tpl_1");
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start: vi.fn() });
    renderWelcome();
    expect(screen.queryByRole("button", BUILD_DIRECT)).toBeNull();
    expect(screen.queryByRole("button", PREPARE)).toBeNull();
  });

  it("keeps today's welcome without a preparation entry (guided, kostnadsfri, audit)", () => {
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start: vi.fn() });
    renderWelcome({ preparation: null });
    expect(screen.getByRole("button", { name: /Skapa första utkastet/ })).toBeTruthy();
    expect(screen.queryByRole("button", PREPARE)).toBeNull();
  });
});

describe("Välkomsten: Bygg direkt är dagens start (prov 2)", () => {
  it("calls the composer's start without an argument and no preparation route", () => {
    const start = vi.fn();
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", BUILD_DIRECT));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getPreparationSession().open).toBe(false);
  });

  it("«Skapa första utkastet» (no preparation entry) still calls start without an argument", () => {
    const start = vi.fn();
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start });
    renderWelcome({ preparation: null });
    fireEvent.click(screen.getByRole("button", { name: /Skapa första utkastet/ }));
    expect(start.mock.calls[0]).toEqual([]);
  });
});

describe("Välkomsten: Förbered", () => {
  it("opens the panel for a signed-in customer", () => {
    renderWelcome();
    fireEvent.click(screen.getByRole("button", PREPARE));
    expect(getPreparationSession()).toMatchObject({ open: true, projectId: "proj_1" });
    expect(screen.getByRole("region", { name: "Förbered bygget" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Funktioner och utseende" })).toBeTruthy();
  });

  it("sends a guest to the sign-in with the preparation saved in the draft (prov 5)", () => {
    publishWelcomeComposer({ draft: "Ett kafé i Malmö", start: vi.fn() });
    const { onRequestSignIn } = renderWelcome({}, { signedIn: false, projectId: null });
    fireEvent.click(screen.getByRole("button", PREPARE));
    expect(onRequestSignIn).toHaveBeenCalledTimes(1);
    const draft = readPendingBuilderDraft();
    expect(draft).toMatchObject({ text: "Ett kafé i Malmö", preparationOpen: true });
    expect(getPreparationSession()).toMatchObject({ open: true, projectId: null, resumeSaveId: draft?.preparationSaveId });
    // Nothing opens or loads before the sign-in.
    expect(screen.queryByRole("region", { name: "Förbered bygget" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
