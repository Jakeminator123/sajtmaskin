/**
 * Draft retention on a handled rejection (outcome contract, BB#shadcn-lane1).
 *
 * `sendMessage` resolves rather than rejecting on 409 stale base / 412 tier-3
 * env, so the composer used to clear the draft — text, attachments, Figma link
 * and inspect points — for a send that never started a generation. With the
 * outcome contract the draft stays put on `rejected` and is still cleared once
 * a turn actually starts.
 *
 * Mounting ChatInterface pulls in heavy builder dependencies, so the ones that
 * need a browser runtime are mocked (same pattern as the base-badge test).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import {
  pendingInitDraftChoices,
  readPendingBuilderDraft,
  savePendingBuilderDraft,
} from "@/lib/builder/pending-builder-draft";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  getCurrentInitBuildChoices,
  resetInitBuildChoices,
  setCurrentInitBuildChoices,
} from "@/lib/builder/init-build-choices";

import { closePreparationSession, getPreparationSession } from "@/lib/builder/preparation/preparation-session";
import { getWelcomeComposerSnapshot } from "@/lib/builder/welcome-composer-bridge";
import type { MessageOptions } from "@/lib/hooks/chat/types";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/components/forms/voice-recorder", () => ({ VoiceRecorder: () => null }));

vi.mock("@/components/media/file-upload-zone", () => ({
  FileUploadZone: () => null,
  filesToAttachments: () => [],
  filesToPromptText: () => "",
}));

vi.mock("@/components/media/media-drawer", () => ({ MediaDrawer: () => null }));
vi.mock("@/components/media/text-uploader", () => ({ TextUploader: () => null }));

import { ChatInterface } from "./ChatInterface";

const DRAFT = "Gör hero-rubriken kortare";

async function typeAndSend(outcome: SendMessageOutcome) {
  const onSendMessage = vi.fn(async () => outcome);
  render(<ChatInterface chatId="chat_1" onSendMessage={onSendMessage} />);

  const textarea = screen.getByLabelText("Skriv en uppdatering");
  fireEvent.change(textarea, { target: { value: DRAFT } });
  expect((textarea as HTMLTextAreaElement).value).toBe(DRAFT);

  fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
  await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
  return textarea as HTMLTextAreaElement;
}

describe("ChatInterface draft retention", () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it("keeps the draft when the rejected turn was never written down", async () => {
    const textarea = await typeAndSend({
      status: "rejected",
      reason: "stale_base_version",
      turnRecorded: false,
    });
    await waitFor(() => expect(textarea.value).toBe(DRAFT));
  });

  it("keeps the draft when generation is refused for missing Sajtmaskin login", async () => {
    const textarea = await typeAndSend({
      status: "rejected",
      reason: "auth_required",
      turnRecorded: false,
    });
    await waitFor(() => expect(textarea.value).toBe(DRAFT));
  });

  it("clears the draft once a generation actually started", async () => {
    const textarea = await typeAndSend({ status: "started", via: "stream" });
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  // Ett bygge tar minuter och `onSendMessage` löser först när det är klart.
  // Förut låg den skickade texten kvar i en låst ruta hela den tiden, så det
  // gick varken att se att den gått iväg eller att fråga Sajtagenten under bygget.
  it("releases the draft and unlocks the input as soon as the server accepts the turn", async () => {
    let finishBuild: (outcome: SendMessageOutcome) => void = () => {};
    let accept: (() => void) | undefined;
    const onSendMessage = vi.fn((_message: string, options?: { onTurnAccepted?: () => void }) => {
      accept = options?.onTurnAccepted;
      return new Promise<SendMessageOutcome>((resolve) => { finishBuild = resolve; });
    });
    render(<ChatInterface chatId="chat_1" onSendMessage={onSendMessage} />);
    const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: DRAFT } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));

    // Innan servern svarat: utkastet ligger kvar och rutan är låst.
    expect(textarea.value).toBe(DRAFT);
    expect(textarea.disabled).toBe(true);

    act(() => accept?.());
    expect(textarea.value).toBe("");
    expect(textarea.disabled).toBe(false);

    // Det användaren skriver under bygget är nästa meddelande och rörs inte
    // när bygget till slut blir klart.
    fireEvent.change(textarea, { target: { value: "Hur går det?" } });
    await act(async () => { finishBuild({ status: "started", via: "stream" }); });
    expect(textarea.value).toBe("Hur går det?");
  });

  // Bugbot on #610: a rejection the server DID write down leaves the prompt in
  // the thread, so keeping the draft too would put it in two places and let a
  // resend duplicate the turn.
  it("clears the draft when the rejected turn was recorded server-side", async () => {
    const textarea = await typeAndSend({
      status: "rejected",
      reason: "tier3_env_not_ready",
      turnRecorded: true,
    });
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  // The F3 deterministic ReleaseGate round consumes the prompt (and may promote
  // a version), so it must NOT be treated as a rejection at all — that would
  // leave the whole draft behind for a turn that completed.
  it("restores a Google OAuth pending prompt into the same builder project context", async () => {
    window.history.replaceState({}, "", "/builder?project=proj_1");
    savePendingBuilderDraft({
      text: "Bygg en pizzeria i Malmö",
      returnTo: "/builder?project=proj_1",
    });
    render(<ChatInterface chatId={null} />);
    const textarea = await screen.findByLabelText("Beskriv vad du vill bygga");
    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe("Bygg en pizzeria i Malmö"));
  });

  describe("SM-144: Byggval and level over login, reload and return", () => {
    const CHOSEN = { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 3, siteType: "landing" as const, tone: "warm" as const };
    afterEach(() => resetInitBuildChoices());

    it("restores the customer's choices and level with the text after the Google return, once", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1", ...pendingInitDraftChoices("pro") });
      resetInitBuildChoices(); // the page reloads: the module starts over
      const onSelectedModelTierChange = vi.fn();
      const first = render(<ChatInterface chatId={null} selectedModelTier="max" onSelectedModelTierChange={onSelectedModelTierChange} />);
      const textarea = await screen.findByLabelText("Beskriv vad du vill bygga");
      await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe("Bygg en frisörsajt"));
      expect(getCurrentInitBuildChoices()).toMatchObject({ pageCount: 3, siteType: "landing", tone: "warm" });
      expect(onSelectedModelTierChange).toHaveBeenCalledExactlyOnceWith("pro");
      // Restored choices stay the customer's: a new draft keeps them.
      expect(pendingInitDraftChoices(null).initBuildChoices).toMatchObject({ pageCount: 3 });

      // A replayed return (back button, second mount) restores nothing again.
      first.unmount();
      resetInitBuildChoices();
      onSelectedModelTierChange.mockClear();
      render(<ChatInterface chatId={null} selectedModelTier="max" onSelectedModelTierChange={onSelectedModelTierChange} />);
      expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
      expect(onSelectedModelTierChange).not.toHaveBeenCalled();
    });

    it("keeps an unsent first order, its choices and the chosen level when the page is reloaded", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      setCurrentInitBuildChoices(CHOSEN);
      render(<ChatInterface chatId={null} customerModelTier="pro" />);
      fireEvent.change(screen.getByLabelText("Beskriv vad du vill bygga"), { target: { value: "Bygg en frisörsajt" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1",
        initBuildChoices: { pageCount: 3, siteType: "landing" }, modelTier: "pro",
      });
    });

    // Review of #2213, finding 3: the sent text is still in the box until the
    // chat id arrives, and a draft of it would be ready to send a second time.
    it("leaves no sendable draft when the page is reloaded while the first order is being sent", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      setCurrentInitBuildChoices(CHOSEN);
      const onCreateChat = vi.fn(() => new Promise<boolean>(() => {}));
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      fireEvent.change(screen.getByLabelText("Beskriv vad du vill bygga"), { target: { value: "Bygg en frisörsajt" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(onCreateChat).toHaveBeenCalledTimes(1));
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
    });

    it("leaves no sendable draft while the first order's brief is being prepared", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      render(<ChatInterface chatId={null} isPreparingPrompt />);
      fireEvent.change(screen.getByLabelText("Beskriv vad du vill bygga"), { target: { value: "Bygg en frisörsajt" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
    });

    // Finding 6: the login or credits gate saved the order as sent, Figma link included.
    const GATE_ATTACHMENT = "https://cdn.example.org/logo.png";
    async function sendIntoGate(boxText: string) {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      // The gate turns the order away and saves it as sent, like `useCreateChat`.
      const onCreateChat = vi.fn(async (message: string) => {
        savePendingBuilderDraft({
          text: `${message}\n\nFigma: https://www.figma.com/design/abc`,
          returnTo: "/builder?project=proj_1",
          attachmentUrls: [GATE_ATTACHMENT],
        });
        return false;
      });
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      const textarea = screen.getByLabelText("Beskriv vad du vill bygga") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: boxText } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(onCreateChat).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(textarea.disabled).toBe(false));
      return textarea;
    }

    it("keeps the gate's draft with its Figma link when the page then leaves for Google", async () => {
      await sendIntoGate("Bygg en frisörsajt");
      setCurrentInitBuildChoices(CHOSEN);
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en frisörsajt\n\nFigma: https://www.figma.com/design/abc", attachmentUrls: [GATE_ATTACHMENT],
        initBuildChoices: { pageCount: 3 }, modelTier: "pro",
      });
    });

    // SM-183: a shortened box is still part of the gate's longer text. The
    // customer's edit is what comes back, with the gate's attachments.
    it("saves the box as written when the customer shortened it after the gate", async () => {
      const textarea = await sendIntoGate("Bygg en frisörsajt i Malmö med bokning");
      fireEvent.change(textarea, { target: { value: "Bygg en frisörsajt" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1", attachmentUrls: [GATE_ATTACHMENT], modelTier: "pro",
      });
    });

    // Finding 5: an emptied box must not bring back the page's own older draft.
    it("withdraws this page's own draft when the box is emptied, and leaves other drafts alone", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      const first = render(<ChatInterface chatId={null} />);
      savePendingBuilderDraft({ text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1" });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
      first.unmount();

      // A draft for another page, saved before this one loaded, is not ours to drop.
      savePendingBuilderDraft({ text: "Bygg en bageri-sajt", returnTo: "/builder?project=proj_2", now: Date.now() - 60_000 });
      render(<ChatInterface chatId={null} />);
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({ text: "Bygg en bageri-sajt" });
    });

    // Review of #2238, finding 1: a second send turned away WITHOUT a gate
    // writes no draft. The gate's draft still holds the first text, and the
    // changed box must not count as unchanged.
    it("keeps a changed text when its own send was turned away without a gate (no chat)", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      let gated = false;
      const onCreateChat = vi.fn(async (message: string) => {
        if (!gated) {
          gated = true;
          savePendingBuilderDraft({ text: `${message}\n\nFigma: https://www.figma.com/design/abc`, returnTo: "/builder?project=proj_1", attachmentUrls: [GATE_ATTACHMENT] });
        }
        return false;
      });
      render(<ChatInterface chatId={null} onCreateChat={onCreateChat} />);
      const textarea = screen.getByLabelText("Beskriv vad du vill bygga") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Gör hero-rubriken kortare och lägg till bokning" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(textarea.disabled).toBe(false));
      fireEvent.change(textarea, { target: { value: "Gör hero-rubriken kortare" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(onCreateChat).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(textarea.disabled).toBe(false));
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({ text: "Gör hero-rubriken kortare", attachmentUrls: [GATE_ATTACHMENT] });
    });

    it("keeps a changed text when its own send met a running build (plan mode, 409)", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      const onSendMessage = vi.fn(async (message: string): Promise<SendMessageOutcome> => {
        if (onSendMessage.mock.calls.length === 1) {
          savePendingBuilderDraft({ text: `${message}\n\nFigma: https://www.figma.com/design/abc`, returnTo: "/builder?project=proj_1&chatId=chat_1" });
          return { status: "rejected", reason: "auth_required", turnRecorded: false };
        }
        return { status: "rejected", reason: "generation_in_progress", turnRecorded: false };
      });
      render(<ChatInterface chatId="chat_1" chatHasNoVersion onSendMessage={onSendMessage} />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Bygg enligt planen och lägg till bokning" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(textarea.disabled).toBe(false));
      fireEvent.change(textarea, { target: { value: "Bygg enligt planen" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(textarea.disabled).toBe(false));
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({ text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1" });
    });

    // Mutant M9: the memory of a sent box must end when that order goes through.
    it("does not let an accepted order's text stand for a later draft", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      const onSendMessage = vi.fn(async (): Promise<SendMessageOutcome> => ({ status: "started", via: "stream" }));
      render(<ChatInterface chatId="chat_1" chatHasNoVersion onSendMessage={onSendMessage} />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Bygg enligt planen" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(textarea.value).toBe(""));
      // Another order (not from this box) is turned away at the gate later.
      savePendingBuilderDraft({ text: "Use the following content from \"meny.txt\" as source text", returnTo: "/builder?project=proj_1&chatId=chat_1" });
      fireEvent.change(textarea, { target: { value: "Bygg enligt planen" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()?.text).toBe("Bygg enligt planen");
    });

    // Finding 2: switching chats without a reload keeps the same composer.
    it("never saves another chat's text under the gated chat's address", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      const onSendMessage = vi.fn(async (message: string): Promise<SendMessageOutcome> => {
        savePendingBuilderDraft({ text: message, returnTo: "/builder?project=proj_1&chatId=chat_1" });
        return { status: "rejected", reason: "insufficient_credits", turnRecorded: false };
      });
      const view = render(<ChatInterface chatId="chat_1" chatHasNoVersion onSendMessage={onSendMessage} />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Bygg frisörsajten" } });
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
      await waitFor(() => expect(textarea.disabled).toBe(false));

      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_2");
      view.rerender(<ChatInterface chatId="chat_2" chatHasNoVersion onSendMessage={onSendMessage} />);
      fireEvent.change(screen.getByLabelText("Skriv en uppdatering"), { target: { value: "Bygg bageriet" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({ text: "Bygg frisörsajten", returnTo: "/builder?project=proj_1&chatId=chat_1" });
    });

    // Review of #2238 round 2, finding 1 (P3): the same text sent again, or
    // sent back after another text, and turned away without a gate still
    // stands for the gate's draft with its Figma link.
    it.each([
      ["sent again", ["Bygg frisörsajten"]],
      ["back after another text", ["Bygg bageriet", "Bygg frisörsajten"]],
    ])("keeps the gate's Figma text when the box's text was %s and turned away without a gate", async (_case, later) => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      const figma = "Bygg frisörsajten\n\nFigma: https://www.figma.com/design/abc";
      const onSendMessage = vi.fn(async (message: string): Promise<SendMessageOutcome> => {
        if (onSendMessage.mock.calls.length === 1) {
          savePendingBuilderDraft({ text: `${message}\n\nFigma: https://www.figma.com/design/abc`, returnTo: "/builder?project=proj_1&chatId=chat_1" });
          return { status: "rejected", reason: "insufficient_credits", turnRecorded: false };
        }
        return { status: "rejected", reason: "generation_in_progress", turnRecorded: false };
      });
      render(<ChatInterface chatId="chat_1" chatHasNoVersion onSendMessage={onSendMessage} />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      for (const [index, value] of ["Bygg frisörsajten", ...later].entries()) {
        fireEvent.change(textarea, { target: { value } });
        fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
        await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(index + 1));
        await waitFor(() => expect(textarea.disabled).toBe(false));
      }
      fireEvent.change(textarea, { target: { value: "Bygg frisörsajten" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()?.text).toBe(figma);
    });

    // The page can be left and come back from the back/forward cache, so
    // pagehide can run twice: the kept gate text stays, and a draft the box
    // overwrote never stands for the old gated text again.
    it("keeps the gate's text over two pagehides, and the box's text once the box overwrote it", async () => {
      await sendIntoGate("Bygg en frisörsajt");
      const textarea = screen.getByLabelText("Beskriv vad du vill bygga") as HTMLTextAreaElement;
      const figma = "Bygg en frisörsajt\n\nFigma: https://www.figma.com/design/abc";
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()?.text).toBe(figma);

      fireEvent.change(textarea, { target: { value: "Bygg ett bageri" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()?.text).toBe("Bygg ett bageri");
      fireEvent.change(textarea, { target: { value: "Bygg en frisörsajt" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()?.text).toBe("Bygg en frisörsajt");
    });

    // Round 2, finding 2: the choices come back at once (a send while the chat
    // loads carries them) and go if the chat turns out to have its version.
    it("restores a chat draft's Byggval at once and drops them when the chat has its version", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1", ...pendingInitDraftChoices(null) });
      resetInitBuildChoices();
      const view = render(<ChatInterface chatId="chat_1" />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      await waitFor(() => expect(textarea.value).toBe("Bygg enligt planen"));
      expect(getCurrentInitBuildChoices()).toMatchObject({ pageCount: 3, siteType: "landing" });
      view.rerender(<ChatInterface chatId="chat_1" chatHasNoVersion />);
      expect(getCurrentInitBuildChoices()).toMatchObject({ pageCount: 3, siteType: "landing" });
      view.rerender(<ChatInterface chatId="chat_1" chatHasVersion />);
      expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
    });

    // Round 2, finding 4 (N6): restored choices never follow the page to
    // another chat or a new one.
    it.each([["another chat", "chat_2"], ["a new chat", null]] as const)("drops a chat draft's Byggval when the page moves to %s", async (_case, nextChatId) => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1", ...pendingInitDraftChoices(null) });
      resetInitBuildChoices();
      const view = render(<ChatInterface chatId="chat_1" chatHasNoVersion />);
      expect(getCurrentInitBuildChoices()).toMatchObject({ pageCount: 3 });
      view.rerender(<ChatInterface chatId={nextChatId} chatHasNoVersion={nextChatId !== null} />);
      expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
    });

    // SM-182: plan mode. The chat exists, its first version does not; the next
    // build is the first, and its order and Byggval are kept for that chat.
    it("keeps an unsent order and its Byggval when a chat without a version is left", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      setCurrentInitBuildChoices(CHOSEN);
      render(<ChatInterface chatId="chat_1" chatHasNoVersion />);
      fireEvent.change(screen.getByLabelText("Skriv en uppdatering"), { target: { value: "Bygg enligt planen" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      const draft = readPendingBuilderDraft();
      expect(draft).toMatchObject({
        text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1",
        initBuildChoices: { pageCount: 3, siteType: "landing", tone: "warm" },
      });
      // The chat keeps its own level (`chat-generation-settings`).
      expect(draft?.modelTier).toBeUndefined();
    });

    it("restores Byggval with the text in the same chat without a version, never in another chat", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1", ...pendingInitDraftChoices(null) });
      resetInitBuildChoices(); // the page reloads: the module starts over
      const onSelectedModelTierChange = vi.fn();
      const first = render(<ChatInterface chatId="chat_1" chatHasNoVersion onSelectedModelTierChange={onSelectedModelTierChange} />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      await waitFor(() => expect(textarea.value).toBe("Bygg enligt planen"));
      expect(getCurrentInitBuildChoices()).toMatchObject({ pageCount: 3, siteType: "landing", tone: "warm" });
      expect(pendingInitDraftChoices(null).initBuildChoices).toMatchObject({ pageCount: 3 });
      expect(onSelectedModelTierChange).not.toHaveBeenCalled();
      first.unmount();

      // A draft kept for another chat stays out of this one.
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg en annan sajt", returnTo: "/builder?project=proj_1&chatId=chat_2", ...pendingInitDraftChoices(null) });
      resetInitBuildChoices();
      render(<ChatInterface chatId="chat_1" chatHasNoVersion />);
      expect((screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement).value).toBe("");
      expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
      expect(readPendingBuilderDraft()).toMatchObject({ text: "Bygg en annan sajt" });
    });

    // SM-217: the restored draft left storage when the page loaded. Leaving
    // again while the chat still loads (its version state unknown) must save
    // the text and Byggval back, or they are gone before any saved start.
    it("saves a restored chat draft again when the page leaves before the chat's version state is known", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1", ...pendingInitDraftChoices(null) });
      resetInitBuildChoices(); // the page reloads: the module starts over
      const view = render(<ChatInterface chatId="chat_1" />);
      const textarea = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
      await waitFor(() => expect(textarea.value).toBe("Bygg enligt planen"));
      expect(readPendingBuilderDraft()).toBeNull(); // consumed on mount
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg enligt planen", returnTo: "/builder?project=proj_1&chatId=chat_1",
        initBuildChoices: { pageCount: 3, siteType: "landing", tone: "warm" },
      });

      // Once the chat turns out to have its version, the text is an ordinary
      // follow-up and nothing is kept on leaving.
      sessionStorage.clear();
      view.rerender(<ChatInterface chatId="chat_1" chatHasVersion />);
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
    });

    it("saves nothing on leaving an existing chat or an empty composer", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1&chatId=chat_1");
      const existing = render(<ChatInterface chatId="chat_1" />);
      fireEvent.change(screen.getByLabelText("Skriv en uppdatering"), { target: { value: DRAFT } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
      existing.unmount();
      render(<ChatInterface chatId={null} />);
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toBeNull();
    });
  });

  it("clears the draft when the turn settled as an F3 ReleaseGate round", async () => {
    const textarea = await typeAndSend({
      status: "settled",
      as: "f3_deterministic_release",
    });
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  // L5b PR M, prov 5: the guest pressed «Förbered» and leaves for the sign-in.
  describe("the guest's preparation over the sign-in", () => {
    const SAVE_ID = "0b5c1f6e-8a3d-4c2b-9e7f-1a2b3c4d5e6f";
    afterEach(() => {
      closePreparationSession();
      resetInitBuildChoices();
    });

    it("keeps the preparation when the page leaves with an empty box", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      render(<ChatInterface chatId={null} />);
      savePendingBuilderDraft({ text: "", returnTo: "/builder?project=proj_1", preparationOpen: true, preparationSaveId: SAVE_ID });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({ text: "", preparationOpen: true, preparationSaveId: SAVE_ID });
    });

    it("keeps the preparation when the page leaves with text in the box", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      render(<ChatInterface chatId={null} />);
      savePendingBuilderDraft({ text: "", returnTo: "/builder?project=proj_1", preparationOpen: true, preparationSaveId: SAVE_ID });
      fireEvent.change(screen.getByLabelText("Beskriv vad du vill bygga"), { target: { value: "Bygg en frisörsajt" } });
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en frisörsajt", preparationOpen: true, preparationSaveId: SAVE_ID,
      });
    });

    it("opens the preparation again after the return, with the save id for the hook", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      savePendingBuilderDraft({
        text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1", preparationOpen: true, preparationSaveId: SAVE_ID,
      });
      render(<ChatInterface chatId={null} />);
      const textarea = await screen.findByLabelText("Beskriv vad du vill bygga");
      await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe("Bygg en frisörsajt"));
      expect(getPreparationSession()).toMatchObject({ open: true, projectId: null, resumeSaveId: SAVE_ID });
    });

    it("opens nothing for a draft without a preparation", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      savePendingBuilderDraft({ text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1" });
      render(<ChatInterface chatId={null} />);
      const textarea = await screen.findByLabelText("Beskriv vad du vill bygga");
      await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe("Bygg en frisörsajt"));
      expect(getPreparationSession().open).toBe(false);
    });
  });

  // Review of #2255, F-B: the server builds a confirmed preparation only from
  // its frozen basis, so a web address or a video order in the box must not
  // turn «Bekräfta och bygg» off or send the start elsewhere.
  describe("a confirmed preparation starts past the chat text's routing", () => {
    it.each([
      ["a web address", "Läs https://exempel.se"],
      ["a video order", "Skapa en video om vårt kafé"],
    ])("starts from the basis with %s in the box", async (_case, text) => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      const onCreateChat = vi.fn(async (_message: string, _options?: MessageOptions) => true);
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      fireEvent.change(screen.getByLabelText("Beskriv vad du vill bygga"), { target: { value: text } });
      await waitFor(() => expect(getWelcomeComposerSnapshot().startPrepared).not.toBeNull());
      // The plain start still follows the routing: Skicka would not build this text.
      expect(getWelcomeComposerSnapshot().start).toBeNull();

      act(() => getWelcomeComposerSnapshot().startPrepared!({ preparation: { revision: 4 } }));
      await waitFor(() => expect(onCreateChat).toHaveBeenCalledTimes(1));
      expect(onCreateChat.mock.calls[0][0]).toBe(text);
      expect(onCreateChat.mock.calls[0][1]).toMatchObject({ preparation: { revision: 4 } });
    });
  });

  // Browser build 2026-12-14: the whole order stayed in the box as «Ändring –
  // skickas» while the confirmed build ran. The box empties once the server
  // has accepted the start, never before, so a refused start keeps the text.
  describe("the box after a start from the confirmed basis", () => {
    const text = "Bygg en frisörsajt i Lund";
    const box = () => screen.getByLabelText("Beskriv vad du vill bygga") as HTMLTextAreaElement;

    it("empties the box when the server accepts the start, not before", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      let accept: (() => void) | undefined;
      let finish: (value: boolean) => void = () => {};
      const onCreateChat = vi.fn((_message: string, options?: MessageOptions) => {
        accept = (options as { onTurnAccepted?: () => void } | undefined)?.onTurnAccepted;
        return new Promise<boolean>((resolve) => { finish = resolve; });
      });
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      fireEvent.change(box(), { target: { value: text } });
      await waitFor(() => expect(getWelcomeComposerSnapshot().startPrepared).not.toBeNull());

      act(() => { void getWelcomeComposerSnapshot().startPrepared!({ preparation: { revision: 2 } }); });
      await waitFor(() => expect(onCreateChat).toHaveBeenCalledTimes(1));
      expect(accept).toBeTypeOf("function");
      expect(box().value).toBe(text);

      act(() => accept!());
      expect(box().value).toBe("");
      await act(async () => { finish(true); });
      expect(box().value).toBe("");
    });

    it("keeps the text when the start is refused", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      const onCreateChat = vi.fn(async (_message: string, _options?: MessageOptions) => false);
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      fireEvent.change(box(), { target: { value: text } });
      await waitFor(() => expect(getWelcomeComposerSnapshot().startPrepared).not.toBeNull());

      await act(async () => { await getWelcomeComposerSnapshot().startPrepared!({ preparation: { revision: 2 } }); });
      expect(onCreateChat).toHaveBeenCalledTimes(1);
      expect(box().value).toBe(text);
    });

    it("leaves the plain start as before, without the early release", async () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      const onCreateChat = vi.fn(async (_message: string, _options?: MessageOptions) => true);
      render(<ChatInterface chatId={null} customerModelTier="pro" onCreateChat={onCreateChat} />);
      fireEvent.change(box(), { target: { value: text } });
      await waitFor(() => expect(getWelcomeComposerSnapshot().start).not.toBeNull());

      await act(async () => { getWelcomeComposerSnapshot().start!(); });
      expect(onCreateChat).toHaveBeenCalledTimes(1);
      expect(onCreateChat.mock.calls[0][1]).not.toHaveProperty("onTurnAccepted");
    });
  });
});
