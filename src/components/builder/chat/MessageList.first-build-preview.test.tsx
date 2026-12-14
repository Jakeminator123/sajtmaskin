/**
 * Fynd 9 (startytebygget på preview 2026-12-14): bygget var klart och
 * förhandsvisningen visade «Visar version 1», men chattkortet stod kvar på
 * «Arbetar med din sajt – Startar och kontrollerar förhandsvisningen…», också
 * efter omladdning. Versionen blev `promoted` först 07:55:57, efter båda
 * skärmbilderna (07:55:13 och 07:55:46): serverns kontroll pågick fortfarande.
 *
 * Tillståndet återskapas här med den riktiga logiken: SSE-strömmen för ett
 * första bygge, sparad chatt i webbläsaren, omladdning genom
 * `usePersistedChatMessages`, statuspollningen (`useVersionStatus`) mot en
 * serverinstans utan egen buss (serverless: tom buss, versionen ännu inte
 * godkänd i databasen) och förhandsvisningens versionsbesked.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { MessageList } from "./MessageList";
import { handleSseStream, type StreamContext } from "@/lib/hooks/chat/stream-handlers";
import { useVersionStatus } from "@/lib/hooks/chat/useVersionStatus";
import { usePersistedChatMessages } from "@/lib/hooks/usePersistedChatMessages";
import { persistMessages } from "@/lib/builder/messages-storage";
import { mapVersionStatusToDisplay } from "@/lib/builder/version-status-display";
import { selectVersionStatus } from "@/lib/logging/event-bus-projection";
import { reconcileTerminalDbState } from "@/lib/gen/verify/stale-verification";
import { resetPreviewVisibleVersionForTests, setPreviewVisibleVersion } from "@/lib/builder/preview-visible-version";
import type { ChatMessage } from "@/lib/builder/types";

vi.mock("streamdown", () => ({ Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock("@streamdown/code", () => ({ code: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn(), message: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), warnLog: vi.fn() }));

const CHAT = "chat-first";
const VERSION = "version-1";
const CLIENT_ASSISTANT_ID = "assistant-1765698664433";
const PREVIEW_STEP = "Startar och kontrollerar förhandsvisningen…";
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** The first build's stream as the server sends it: chat, code, `done`, then the preview start. */
async function streamFirstBuild(): Promise<ChatMessage[]> {
  let messages: ChatMessage[] = [
    { id: "user-1765698664433", role: "user", content: "Hemsida för Salong Lugnet" },
    { id: CLIENT_ASSISTANT_ID, role: "assistant", content: "", isStreaming: true, uiParts: [] },
  ];
  const ctx: StreamContext = {
    streamType: "create", assistantMessageId: CLIENT_ASSISTANT_ID, selectedModelTier: "max", chatId: null,
    setMessages: (next) => { messages = typeof next === "function" ? next(messages) : next; },
    setChatId: vi.fn(), touchStreamSafetyTimer: vi.fn(), setCurrentPreviewUrl: vi.fn(), setPreviewPending: vi.fn(),
    onGenerationComplete: vi.fn(), mutateVersions: vi.fn(),
  };
  const body = sse("chatId", { id: CHAT })
    + sse("progress", { step: "generation", phase: "start" })
    + sse("content", '```tsx file="app/page.tsx"\nexport default function Page(){return null;}\n```')
    + sse("progress", { step: "generation", phase: "done" })
    + sse("done", { chatId: CHAT, versionId: VERSION, messageId: "db-assistant", previewPending: true,
      releaseState: "draft", verificationState: "pending" })
    + sse("progress", { step: "preview", phase: "starting" });
  await handleSseStream(new Response(body), ctx, new AbortController().signal);
  return messages;
}

/** What the database holds for the chat: its own ids, one saved part on the answer. */
const serverMessages: ChatMessage[] = [
  { id: "db-user", role: "user", content: "Hemsida för Salong Lugnet" },
  { id: "db-assistant", role: "assistant", content: "", uiParts: [{ type: "version-design-plan" }] },
];

/** The database row the status route reads; the bus on the answering instance is empty. */
let db = { verificationState: "pending", releaseState: "draft" };

function ReloadedBuilder({ refreshNonce = 0, previewLifecycleLive = false }: { refreshNonce?: number; previewLifecycleLive?: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  usePersistedChatMessages({
    chatId: CHAT, chatIdParam: CHAT, cancelActiveGeneration: () => {}, isCreatingChat: false, isAnyStreaming: false,
    messages, setMessages, serverMessages, serverMessagesChatId: CHAT,
  });
  const { status, identity } = useVersionStatus({ chatId: CHAT, versionId: VERSION, pollIntervalMs: 0, refreshNonce });
  const display = mapVersionStatusToDisplay(status, { isLatest: true, releaseState: db.releaseState });
  return (
    <>
      <output data-testid="message-ids">{messages.map((message) => message.id).join(",")}</output>
      <output data-testid="canonical">{identity ? display.status : "none"}</output>
      <MessageList chatId={CHAT} versionId={VERSION} messages={messages} previewVisible={previewLifecycleLive}
        canonicalVersionStatus={identity ? { ...identity, status: display.status, isLatest: true } : null} />
    </>
  );
}

beforeEach(async () => {
  localStorage.clear();
  resetPreviewVisibleVersionForTests();
  db = { verificationState: "pending", releaseState: "draft" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    ok: true, versionId: VERSION,
    status: reconcileTerminalDbState(selectVersionStatus([]), db.verificationState, db.releaseState),
  }))));
  // The persistence effect writes the live tab's turn under the chat's key.
  persistMessages(CHAT, await streamFirstBuild());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("fynd 9: arbetskortet efter ett första bygge", () => {
  it("keeps the client's message id after a reload, so the preview step stays bound to its turn", async () => {
    render(<ReloadedBuilder />);
    await waitFor(() => expect(screen.getByTestId("message-ids").textContent).toBe(`user-1765698664433,${CLIENT_ASSISTANT_ID}`));
    await waitFor(() => expect(screen.getByTestId("canonical").textContent).toBe("idle"));
    // Nothing on screen yet: the preview step is honestly still running.
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("true");
    expect(screen.getByText(PREVIEW_STEP)).toBeTruthy();
  });

  it("lets go of the preview step once the preview shows the version, while the server check still runs", async () => {
    render(<ReloadedBuilder />);
    await waitFor(() => expect(screen.getByTestId("canonical").textContent).toBe("idle"));
    act(() => setPreviewVisibleVersion({ chatId: CHAT, versionId: VERSION, state: "showing" }));
    await waitFor(() => expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("false"));
    expect(screen.queryByText("Arbetar med din sajt")).toBeNull();
    expect(screen.queryByText(PREVIEW_STEP)).toBeNull();
  });

  it("does the same for a verifying status while the preview session still counts as pending", async () => {
    render(<MessageList chatId={CHAT} versionId={VERSION} previewVisible={false}
      messages={(await streamFirstBuild())}
      canonicalVersionStatus={{ chatId: CHAT, versionId: VERSION, status: "verifying", isLatest: true }} />);
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("true");
    act(() => setPreviewVisibleVersion({ chatId: CHAT, versionId: VERSION, state: "showing" }));
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("false");
  });

  it("does not let a preview of another version close the card", async () => {
    render(<ReloadedBuilder />);
    await waitFor(() => expect(screen.getByTestId("canonical").textContent).toBe("idle"));
    act(() => setPreviewVisibleVersion({ chatId: CHAT, versionId: "older-version", state: "showing" }));
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("true");
  });

  it("closes the card when the database has passed the version, with or without a preview", async () => {
    const view = render(<ReloadedBuilder />);
    await waitFor(() => expect(screen.getByTestId("canonical").textContent).toBe("idle"));
    db = { verificationState: "passed", releaseState: "promoted" };
    view.rerender(<ReloadedBuilder refreshNonce={1} />);
    await waitFor(() => expect(screen.getByTestId("canonical").textContent).toBe("promoted"));
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("false");
    expect(screen.queryByText("Arbetar med din sajt")).toBeNull();
  });
});
