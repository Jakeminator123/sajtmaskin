/**
 * En input, två mottagare: komposern skickar frågor till Sajtagenten och
 * byggordrar till byggmotorn (`composer-route.ts`). Samma mock-harness som
 * ChatInterface.draft-retention.test.tsx.
 */
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { act, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSendMessage } from "@/lib/hooks/chat/useSendMessage";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import type { ChatMessage } from "@/lib/builder/types";
import { usePersistedChatMessages } from "@/lib/hooks/usePersistedChatMessages";
import type { MessageOptions } from "@/lib/hooks/chat/types";
import type { UploadedFile } from "@/components/media/file-upload-zone";
import type { SajtagentContextValue } from "./sajtagent/SajtagentProvider";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn(), dismiss: vi.fn() }),
}));

vi.mock("@/components/forms/voice-recorder", () => ({ VoiceRecorder: () => null }));

const uploadZone = vi.hoisted(() => ({
  snapshot: undefined as { files: UploadedFile[]; onFilesChange: (files: UploadedFile[]) => void } | undefined,
}));
vi.mock("@/components/media/file-upload-zone", async (original) => ({
  ...await original<typeof import("@/components/media/file-upload-zone")>(),
  FileUploadZone: ({ files, onFilesChange }: NonNullable<typeof uploadZone.snapshot>) => {
    uploadZone.snapshot = { files, onFilesChange };
    return null;
  },
}));

vi.mock("@/components/media/media-drawer", () => ({ MediaDrawer: () => null }));
const textUploader = vi.hoisted(() => ({
  ready: undefined as undefined | ((content: string, filename: string) => void | Promise<void>),
}));
vi.mock("@/components/media/text-uploader", () => ({
  TextUploader: ({ onContentReady }: { onContentReady: NonNullable<typeof textUploader.ready> }) => {
    textUploader.ready = onContentReady;
    return null;
  },
}));
vi.mock("@/components/openclaw/OpenClawPowersControl", () => ({
  OpenClawPowersControl: () => null,
}));

const sajtagent = vi.hoisted(() => ({ value: null as SajtagentContextValue | null }));
// Alinas scen frågar `/api/alina/config` vid montering; testerna här räknar
// sina egna fetch-anrop och gäller inte scenen (`SajtagentAvatar.test.tsx`).
vi.mock("@/lib/avatar/use-alina-config", () => ({ useAlinaAvatarEnabled: () => false }));
vi.mock("./sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => sajtagent.value,
}));

import { ChatInterface } from "./ChatInterface";
import { BUILDER_VIDEO_DRAFT_EVENT, prepareGeneratedVideoInBuilder, type BuilderVideoDraft } from "@/lib/media/video-builder-action";
import { useComposerMode } from "@/lib/builder/use-composer-mode";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { INSPECT_CAPTURE_EVENT } from "@/lib/builder/inspect-events";
import { FOCUS_POINT_MARKER } from "@/lib/builder/focus-point-prompt";
import { toAIElementsFormat } from "@/lib/builder/message-adapter";
import { getLatestPendingReply } from "./tooling/pending-replies";
import {
  hasMissionAwaitingResult,
  markMissionAwaitingResult,
  resetAgentMissionLedgerForTests,
} from "@/lib/openclaw/agent-action-consent";
import { useOpenClawChat, type OpenClawSendOptions } from "@/components/openclaw/useOpenClawChat";

function ComposerUnderTest(props: ComponentProps<typeof ChatInterface>) {
  const { composerMode, handleComposerModeChange } = useComposerMode(props.chatId);
  // Lägesväljaren bor i komposern intill Skicka; skalet äger bara läget.
  return <ChatInterface {...props} composerMode={composerMode} onComposerModeChange={handleComposerModeChange} />;
}

function BuildReceiptComposer({ chatId, projectId }: { chatId: string; projectId: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const serverMessages: ChatMessage[] = chatId === "chat_1" ? [{
    id: "awaiting-builder", role: "assistant", content: "Vill du fortsätta?",
    uiParts: [{ type: "tool:awaiting-input", state: "input-available", output: { question: "Vill du fortsätta?" } }],
  }] : [];
  usePersistedChatMessages({
    chatId, chatIdParam: chatId, appProjectId: projectId, messages, setMessages, serverMessages, serverMessagesChatId: chatId,
    cancelActiveGeneration: () => {}, isCreatingChat: false, isAnyStreaming: messages.some((message) => message.isStreaming),
  });
  const streamAbortRef = useRef<AbortController | null>(null);
  const lastSentSystemPromptRef = useRef<string | null>(null);
  const { sendMessage } = useSendMessage({
    chatId, appProjectId: projectId, setChatId: () => {}, chatIdParam: null, router: { replace: () => {} },
    selectedModelTier: DEFAULT_MODEL_TIER, enableImageGenerations: false, enableThinking: false,
    mutateVersions: () => {}, setCurrentPreviewUrl: () => {}, setMessages, resetBeforeCreateChat: () => {},
  }, {
    createNewChat: async () => false, streamAbortRef, lastSentSystemPromptRef,
    startStreamSafetyTimer: () => {}, touchStreamSafetyTimer: () => {}, clearStreamSafetyTimer: () => {},
  });
  return <ComposerUnderTest chatId={chatId} onSendMessage={sendMessage}
    builderAwaitingReply={Boolean(getLatestPendingReply(messages.map(toAIElementsFormat)))} />;
}

function makeAgent(overrides: Partial<SajtagentContextValue> = {}): SajtagentContextValue {
  return {
    available: true,
    messages: [],
    isStreaming: false,
    send: vi.fn(async (_text, options) => { options?.onDispatchAccepted?.(); }),
    stop: vi.fn(),
    clearConversation: vi.fn(),
    armedMandate: null,
    campaignScript: null,
    ...overrides,
  };
}

afterEach(() => {
  sajtagent.value = null;
  uploadZone.snapshot = undefined;
  textUploader.ready = undefined;
  resetAgentMissionLedgerForTests();
  useOpenClawStore.setState({
    messages: [],
    preparedFill: null,
    armedMandate: null,
    armedContinuation: null,
    editEnabled: false,
    powersOn: false,
    grantedPowers: [],
    carriedSourceImages: [],
  });
  delete window.__SITEMASKIN_CONTEXT;
  try {
    sessionStorage.clear();
  } catch {
    // ignore
  }
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { order: "Lägg in bilden och texten på startsidan.", includePicture: true },
  { order: "Använd texten från källan, utan bilder.", includePicture: false },
])("preserves source text and honours the image choice for $order", async ({ order, includePicture }) => {
  const build = vi.fn(async (_text: string, _options?: unknown) => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({
      url: "https://example.org/source", title: "Vald sida", passages: ["Välj den här exakta texten."],
      images: [{ url: "https://images.example/asset", alt: "Detalj" }],
    }))
    .mockResolvedValueOnce(Response.json({
      media: { id: 42, url: "https://blob.example/media/photo.png", filename: "photo.png", contentType: "image/png" },
    }));
  vi.stubGlobal("fetch", fetchMock);
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);
  const request = "Kan du gå till www.minbil.se och hämta bild X och textstycke Y?";
  await typeAndSend(request);
  expect(screen.getByTestId("composer-route-hint").textContent).toContain("Läser en webbsida");
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/openclaw/source-page", expect.objectContaining({
    body: JSON.stringify({ url: "https://www.minbil.se/" }),
  }));
  await screen.findByText("Vald sida");
  await typeAndSend(request);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(sajtagent.value.send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Textstycke"), { target: { value: "Välj den här exakta texten." } });
  fireEvent.change(screen.getByLabelText("Bild"), { target: { value: "https://images.example/asset" } });
  fireEvent.click(screen.getByLabelText("Jag får återanvända bilden"));
  fireEvent.click(screen.getByRole("button", { name: "Använd i utkastet" }));
  await screen.findByText("Vald källa https://example.org/source");
  expect(build).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend(order);
  const [message, options] = build.mock.calls[0];
  expect(message).toContain("Välj den här exakta texten.");
  if (includePicture) {
    expect(options).toMatchObject({ attachments: [expect.objectContaining({ url: "https://blob.example/media/photo.png" })] });
  } else {
    expect(options).not.toEqual(expect.objectContaining({ attachments: expect.anything() }));
    expect(JSON.stringify([message, options])).not.toContain("photo.png");
    expect(message).not.toContain("https://images.example/asset");
  }
  expect(sajtagent.value.send).not.toHaveBeenCalled();
});

it("keeps only the agent's selected picture when the customer edits a filled draft", async () => {
  const build = vi.fn(async (_text: string, _options?: unknown) => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg",
  };
  const other = { ...logo, url: "https://store.public.blob.vercel-storage.com/other.jpg", originalUrl: "https://www.dg97.se/other.jpg" };
  const text = "Lägg in den i sidhuvudet utan några andra bilder";
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  act(() => useOpenClawStore.setState({
    scopeKey: "builder::chat_1", carriedSourceImages: [logo, other],
    preparedFill: { target: "builder.chat.primary", value: text, sourceImageUrls: [logo.url] },
  }));
  await typeAndSend(text + ".");
  expect(build.mock.calls[0][1]).toMatchObject({ attachments: [expect.objectContaining({ url: logo.url })] });
  await waitFor(() => expect(useOpenClawStore.getState().carriedSourceImages).toEqual([other]));
});

it("hands a picture saved during a read turn to the next build and then stops carrying it", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", alt: "DG97 - Kontorshotell",
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);
  // The waiting picture is visible, and the customer's tick sends it along (H10).
  expect(screen.getByText("Sparad bild från dg97.se")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Använd i nästa bygge" }));
  expect(screen.getByText("Sparad bild från dg97.se följer med nästa bygge")).toBeTruthy();

  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Lägg in loggan i sidhuvudet.");
  expect(build).toHaveBeenCalledWith("Lägg in loggan i sidhuvudet.", expect.objectContaining({
    attachments: [expect.objectContaining({ url: logo.url, purpose: "bild som kunden valde från https://www.dg97.se/" })],
  }));
  await waitFor(() => expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]));
  expect(screen.queryByText("Sparad bild från dg97.se följer med nästa bygge")).toBeNull();
});

it("builds an order for no pictures without the saved picture and keeps the picture waiting", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", chosenForBuild: true,
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);

  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Bygg ett kontaktkort med ring och mejl, utan formulär eller bilder.");
  await waitFor(() => expect(build).toHaveBeenCalledWith(
    "Bygg ett kontaktkort med ring och mejl, utan formulär eller bilder.",
    expect.not.objectContaining({ attachments: expect.anything() }),
  ));
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  expect(screen.getByText("Sparad bild från dg97.se följer med nästa bygge")).toBeTruthy();
});

it("sends only the ticked logo when the order asks for the logo but no photos (H10)", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", kind: "logo" as const, chosenForBuild: true,
  };
  const photo = {
    url: "https://store.public.blob.vercel-storage.com/hero.jpg", filename: "hero.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/hero.jpg", chosenForBuild: true,
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo, photo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);

  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Lägg in loggan i sidhuvudet men inga foton.");
  await waitFor(() => expect(build).toHaveBeenCalledWith(
    "Lägg in loggan i sidhuvudet men inga foton.",
    expect.objectContaining({ attachments: [expect.objectContaining({ url: logo.url })] }),
  ));
  expect(JSON.stringify(build.mock.calls)).not.toContain(photo.url);
  await waitFor(() => expect(useOpenClawStore.getState().carriedSourceImages).toEqual([photo]));
});

it.each([
  "Ta bort bilden i footern.",
  "Byt telefonnumret till 08-123 45 67.",
])("keeps an unticked saved picture out of the composer's build «%s» (H10)", async (order) => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg",
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);
  expect((screen.getByRole("checkbox", { name: "Använd i nästa bygge" }) as HTMLInputElement).checked).toBe(false);

  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend(order);
  await waitFor(() => expect(build).toHaveBeenCalledWith(order, expect.not.objectContaining({ attachments: expect.anything() })));
  expect(JSON.stringify(build.mock.calls)).not.toContain(logo.url);
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
});

it("removes a saved picture so the next build goes without it", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", chosenForBuild: true,
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled onSendMessage={build} />);

  fireEvent.click(screen.getByRole("button", { name: "Ta bort bilden" }));
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Lägg in loggan i sidhuvudet.");
  await waitFor(() => expect(build).toHaveBeenCalledWith(
    "Lägg in loggan i sidhuvudet.",
    expect.not.objectContaining({ attachments: expect.anything() }),
  ));
});

it("shows no saved picture from another chat and lets the customer remove one", async () => {
  sajtagent.value = makeAgent();
  const logo = {
    url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg",
    pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg",
  };
  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_2", carriedSourceImages: [logo] }));
  const view = render(<ComposerUnderTest chatId="chat_1" mediaEnabled />);
  expect(screen.queryByText("Sparad bild från dg97.se följer med nästa bygge")).toBeNull();
  view.unmount();

  act(() => useOpenClawStore.setState({ scopeKey: "builder::chat_1", carriedSourceImages: [logo] }));
  render(<ComposerUnderTest chatId="chat_1" mediaEnabled />);
  fireEvent.click(screen.getByRole("button", { name: "Ta bort bilden" }));
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]);
});

it("behåller ett uttryckligt valt läsuppdrag medan byggmotorn väntar på företagssvar", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  const agent = makeAgent();
  sajtagent.value = agent;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    url: "https://example.org/source", title: "Vald sida", passages: ["Företagets beskrivning."], images: [],
  })));
  render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply />);
  await typeAndSend("Läs https://example.org/source");
  await screen.findByText("Vald sida");
  fireEvent.change(screen.getByLabelText("Textstycke"), { target: { value: "Företagets beskrivning." } });
  fireEvent.click(screen.getByRole("button", { name: "Använd i utkastet" }));
  await screen.findByText("Vald källa https://example.org/source");
  await typeAndSend("Solrosen AB");
  expect(build).not.toHaveBeenCalled();
  expect(agent.send).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.objectContaining({
    allowBuild: false, readTask: { source: expect.objectContaining({ url: "https://example.org/source" }) },
  }));
});

it("orders an exact BIGINT start image and prepares the saved MP4 through the ordinary composer", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  sajtagent.value = makeAgent();
  const startId = "9007199254740993";
  const start = {
    id: startId, projectId: "project_1", fileType: "image", mimeType: "image/png",
    url: "https://files.public.blob.vercel-storage.com/owner/start.png", filename: "start.png",
  };
  const output = {
    id: "9223372036854775807", filename: "skogen.mp4", mimeType: "video/mp4",
    url: "https://files.public.blob.vercel-storage.com/owner/skogen.mp4",
  };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: true, projectId: "project_1", items: [start] }))
    .mockResolvedValueOnce(Response.json({
      enabled: true, quotes: [
      { model: "gen4_turbo", durationSeconds: 5, credits: 18, creditsWithSourceImage: 18, requiresSourceImage: true },
      { model: "veo3.1_fast", durationSeconds: 4, credits: 24, creditsWithSourceImage: 24, requiresSourceImage: false },
      { model: "gen4.5", durationSeconds: 5, credits: 30, creditsWithSourceImage: 30, requiresSourceImage: false },
    ], jobs: [],
    }))
    .mockResolvedValueOnce(Response.json({
      job: { id: "job-1", projectId: "project_1", status: "succeeded", credits: 18, media: output },
    }));
  vi.stubGlobal("fetch", fetchMock);
  render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={build} />);
  act(() => uploadZone.snapshot?.onFilesChange([{ ...start, status: "success", size: 0, isPublicUrl: true }]));
  await typeAndSend("Kan du skapa en video: panorera över skogen och lägg in den i heron?");
  const purchase = await screen.findByRole("button", { name: "Beställ video för 18 krediter" });
  expect(screen.getByLabelText<HTMLSelectElement>("Startbild (valfri)").value).toBe(startId);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/media/upload?projectId=project_1&chatId=chat_1",
    "/api/media/video-generations?projectId=project_1",
  ]);
  expect(build).not.toHaveBeenCalled();
  expect(sajtagent.value.send).not.toHaveBeenCalled();

  fireEvent.click(purchase);
  expect((await screen.findByRole("link", { name: "Öppna skogen.mp4" })).getAttribute("href")).toBe(output.url);
  expect(fetchMock.mock.lastCall?.[0]).toBe("/api/media/video-generations");
  expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))).toMatchObject({ sourceMediaId: startId, model: "gen4_turbo" });
  fireEvent.click(screen.getByRole("button", { name: "Öppna i byggaren" }));
  expect(uploadZone.snapshot?.files).toContainEqual(expect.objectContaining({ id: `media-${output.id}`, url: output.url }));
  expect(build).not.toHaveBeenCalled();
});

it("keeps the exact saved MP4 in a free draft until the user uses the ordinary builder send", async () => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  const url = "https://files.public.blob.vercel-storage.com/owner/video.mp4";
  const prompt = "Lägg in den färdiga bifogade MP4-videon på sajten.";
  const view = render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={build} />);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
  fireEvent.change(input, { target: { value: "Behåll rubriken." } });
  await act(async () => {
    window.dispatchEvent(new CustomEvent<BuilderVideoDraft>(BUILDER_VIDEO_DRAFT_EVENT, {
      cancelable: true,
      detail: { chatId: "chat_1", projectId: "project_1", prompt, media: { id: "9007199254740993", url, filename: "video.mp4", mimeType: "video/mp4" } },
    }));
  });
  view.rerender(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled avatarElsewhere onSendMessage={build} />);
  expect(input.value).toBe(`Behåll rubriken.\n\n${prompt}`);
  expect(uploadZone.snapshot?.files).toEqual([expect.objectContaining({ id: "media-9007199254740993", url })]);
  expect(build).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend(input.value);
  expect(build).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(prompt),
    expect.objectContaining({ attachments: [expect.objectContaining({ url, mimeType: "video/mp4" })] }));
});

it.each(["chat_2", "chat_1"])("keeps a prepared video out of another project's build with chat %s", async (nextChatId) => {
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  const textarea = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
  const displayedBeforePassiveEffects: string[] = [];
  function ScopedComposer({ chatId, projectId }: { chatId: string; projectId: string }) {
    useLayoutEffect(() => {
      displayedBeforePassiveEffects.push(textarea().value);
    }, [chatId, projectId]);
    return <ComposerUnderTest chatId={chatId} projectId={projectId} mediaEnabled onSendMessage={build} />;
  }
  const view = render(<ScopedComposer chatId="chat_1" projectId="project_1" />);
  const draft: BuilderVideoDraft = {
    chatId: "chat_1",
    projectId: "project_1",
    prompt: "Lägg in endast A:s video.",
    media: { id: "42", url: "https://files.public.blob.vercel-storage.com/owner/a.mp4", filename: "a.mp4", mimeType: "video/mp4" },
  };
  const submitPreparedVideo = () => act(() => {
    window.dispatchEvent(new CustomEvent<BuilderVideoDraft>(BUILDER_VIDEO_DRAFT_EVENT, { cancelable: true, detail: draft }));
  });
  submitPreparedVideo();
  expect(textarea().value).toBe(draft.prompt);
  fireEvent.change(textarea(), { target: { value: "Omskriven instruktion om A:s film." } });
  const oldUploadZone = uploadZone.snapshot;
  expect(oldUploadZone?.files.map((file) => file.url)).toEqual([draft.media.url]);

  view.rerender(<ScopedComposer chatId={nextChatId} projectId="project_2" />);
  expect(displayedBeforePassiveEffects.at(-1)).toBe("");
  submitPreparedVideo(); // A's late handoff event cannot refill the new scope.
  act(() => oldUploadZone?.onFilesChange(oldUploadZone.files)); // A's upload completion republishes its entire original list.
  expect(textarea().value).toBe("");
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Ändra rubriken för B.");
  expect(build).toHaveBeenCalledExactlyOnceWith("Ändra rubriken för B.", expect.objectContaining({
    attachments: undefined,
    attachmentPrompt: "",
  }));

  view.rerender(<ScopedComposer chatId="chat_1" projectId="project_1" />);
  act(() => oldUploadZone?.onFilesChange(oldUploadZone.files));
  expect(textarea().value).toBe("");
  expect(uploadZone.snapshot?.files).toEqual([]);
});

it("drops a late job response after the same composer switches site", async () => {
  const target = { chatId: "chat_1", projectId: "project_1" };
  const job = {
    id: "job-a", projectId: target.projectId, status: "succeeded" as const, credits: 18,
    media: { id: "42", url: "https://files.public.blob.vercel-storage.com/owner/a.mp4", filename: "a.mp4", mimeType: "video/mp4" },
  };
  const handoff = prepareGeneratedVideoInBuilder(job, target, new AbortController().signal, { allowHandoff: true });
  if (handoff.kind !== "handoff") throw new Error("Fristående videohandoff saknas");
  handoff.prepare();
  let finish!: (response: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  const view = render(<ComposerUnderTest {...target} mediaEnabled onSendMessage={build} />);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    "/api/media/video-generations/job-a?projectId=project_1",
    { signal: expect.any(AbortSignal) },
  );
  view.rerender(<ComposerUnderTest chatId="chat_2" projectId="project_2" mediaEnabled onSendMessage={build} />);
  await act(async () => finish(Response.json({ job })));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" }).value).toBe("");
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  await typeAndSend("Ändra B.");
  expect(build).toHaveBeenCalledExactlyOnceWith("Ändra B.", expect.objectContaining({ attachments: undefined }));
});

async function typeAndSend(text: string) {
  const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
  await act(async () => {
    fireEvent.change(textarea, { target: { value: text } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
  });
}

const SCREENSHOT_QUESTION = "Granska designen på sajten. Utgå från skärmbilderna för dator och mobil. " +
  "Vad ser du i sidans topp på respektive bild? Beskriv rubriken, färgerna och vad som syns i bildytan. " +
  "Nämn ett konkret problem om du ser något, och säg om något underlag saknas.";

describe("ChatInterface — Alina i samma input", () => {
  it("svarar före en första sajt utan att skapa ett bygge", async () => {
    useOpenClawStore.setState({ scopeKey: "/builder::builder" });
    const agent = makeAgent();
    sajtagent.value = agent;
    const create = vi.fn();
    render(<ComposerUnderTest chatId={null} welcomeConversation onCreateChat={create} />);
    const input = screen.getByRole("textbox", { name: "Beskriv vad du vill bygga" });
    fireEvent.change(input, { target: { value: "Hur är läget?" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(agent.send).toHaveBeenCalledWith("Hur är läget?", expect.objectContaining({
      allowBuild: false, allowArming: false, restrictBuild: true,
    })));
    act(() => useOpenClawStore.setState({ messages: [
      { id: "question", role: "user", content: "Hur kan jag planera min sajt?", timestamp: 1 },
      { id: "answer", role: "assistant", content: "Vilken stad gäller det?", timestamp: 2, delivery: "complete" },
    ] }));
    fireEvent.change(input, { target: { value: "Stockholm" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(agent.send).toHaveBeenCalledWith("Stockholm", expect.objectContaining({ restrictBuild: true })));
    expect(create).not.toHaveBeenCalled();
  });

  it("kombinerar Bygg den med både samtalets projektidé och den bifogade Figma-referensen", async () => {
    const design = "https://www.figma.com/design/ref/Kafe?node-id=1-2";
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ imageUrl: "https://assets.example.test/kafe.png", fileName: "Design" })));
    useOpenClawStore.setState({ scopeKey: "/builder::builder", messages: [
      { id: "q", role: "user", content: "Jag vill ha en kafésajt för Stockholm.", timestamp: 1 },
      { id: "a", role: "assistant", content: "Förstasidan kan visa dagens meny.", timestamp: 2, delivery: "complete" },
    ] });
    sajtagent.value = makeAgent();
    const create = vi.fn().mockResolvedValue(true);
    render(<ComposerUnderTest chatId={null} welcomeConversation isFigmaInputOpen onCreateChat={create} />);
    fireEvent.change(screen.getByPlaceholderText("Figma-länk (delningslänk)"), { target: { value: design } });
    fireEvent.change(screen.getByRole("textbox", { name: "Beskriv vad du vill bygga" }), { target: { value: "Bygg den" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const [prompt, options] = create.mock.calls[0];
    expect(prompt).toContain("kafésajt för Stockholm");
    expect(prompt).toContain("dagens meny");
    expect(prompt).toContain(design);
    expect(options.attachments).toEqual([expect.objectContaining({ purpose: "figma-reference" })]);
  });

  it("tar frågor och köar den uttryckliga ordern från samma fält medan bygget pågår", async () => {
    sajtagent.value = makeAgent();
    const queue = vi.fn(() => true);
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" welcomeConversation isBusy queueUserBuild={queue} onSendMessage={build} />);
    await typeAndSend("Hur är läget?");
    expect(sajtagent.value.send).toHaveBeenCalledWith("Hur är läget?", expect.objectContaining({ allowBuild: false }));
    await typeAndSend("Kan du lägga till en sektion för kundomdömen?");
    expect(queue).toHaveBeenCalledExactlyOnceWith("chat_1", "Kan du lägga till en sektion för kundomdömen?", expect.any(Object));
    expect(build).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" }).value).toBe("");
  });

  it("låser upp chatten vid första chatt-ID och bevarar nästa utkast när det ursprungliga bygget avslutas", async () => {
    const pending = Promise.withResolvers<boolean>();
    const create = vi.fn(() => pending.promise);
    const agent = makeAgent();
    sajtagent.value = agent;
    const view = render(<ComposerUnderTest chatId={null} welcomeConversation onCreateChat={create} />);
    const welcome = screen.getByRole("textbox", { name: "Beskriv vad du vill bygga" });
    fireEvent.change(welcome, { target: { value: "Bygg en kaffesajt" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    view.rerender(<ComposerUnderTest chatId="chat_1" welcomeConversation isBusy onCreateChat={create} />);
    await typeAndSend("Hur går det?");
    expect(agent.send).toHaveBeenCalledWith("Hur går det?", expect.objectContaining({ allowBuild: false }));
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
    fireEvent.change(field, { target: { value: "Mitt nya utkast" } });
    await act(async () => pending.resolve(true));
    expect(field.value).toBe("Mitt nya utkast");
  });

  it("visar vilken godkänd ändring som byggs och ber om en punkt när det finns flera", async () => {
    const target = { chatId: "chat_1", versionId: "v1" };
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: target.chatId, activeVersionId: target.versionId } as typeof window.__SITEMASKIN_CONTEXT;
    const advice = { id: "advice", role: "assistant", timestamp: 1, delivery: "complete", builderTarget: target } as const;
    useOpenClawStore.setState({ messages: [{ ...advice, content: "1. Byt rubriken.\n2. Flytta menyn." }] });
    sajtagent.value = makeAgent();
    const build = vi.fn().mockResolvedValue({ status: "settled" });
    render(<ComposerUnderTest chatId="chat_1" welcomeConversation onSendMessage={build} />);
    await typeAndSend("Gör det");
    expect(await screen.findByText(/Vilken ändring menar du/)).toBeTruthy();
    expect(build).not.toHaveBeenCalled();
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
    fireEvent.change(field, { target: { value: "Gör punkt 2" } });
    expect(screen.getByText("Ändring – skapar en ny version")).toBeTruthy();
    await typeAndSend("Gör punkt 2");
    expect(build).toHaveBeenCalledExactlyOnceWith("Flytta menyn.", expect.any(Object));
    expect(sajtagent.value.send).not.toHaveBeenCalled();
  });

  // B9: a yes builds Alina's point, so the send carries her mark for the
  // register-address guard. The customer's own free text never does.
  describe("Alina's mark on a yes to her proposal (B9)", () => {
    const target = { chatId: "chat_1", versionId: "v1" };
    const advise = (content: string) => {
      window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: target.chatId, activeVersionId: target.versionId } as typeof window.__SITEMASKIN_CONTEXT;
      useOpenClawStore.setState({ messages: [{ id: "advice", role: "assistant", timestamp: 1, delivery: "complete", builderTarget: target, content }] });
    };

    it("marks a yes to a proposal with the register street", async () => {
      advise("1. Lägg till besöksadressen Kafégatan 1 i sidfoten.");
      sajtagent.value = makeAgent();
      const build = vi.fn().mockResolvedValue({ status: "settled" });
      render(<ComposerUnderTest chatId="chat_1" welcomeConversation onSendMessage={build} />);
      await typeAndSend("Ja");
      expect(build).toHaveBeenCalledExactlyOnceWith("Lägg till besöksadressen Kafégatan 1 i sidfoten.", expect.objectContaining({ agentAuthored: true }));
      expect(sajtagent.value.send).not.toHaveBeenCalled();
    });

    it("marks a chosen point", async () => {
      advise("1. Byt rubriken.\n2. Flytta menyn.");
      sajtagent.value = makeAgent();
      const build = vi.fn().mockResolvedValue({ status: "settled" });
      render(<ComposerUnderTest chatId="chat_1" welcomeConversation onSendMessage={build} />);
      await typeAndSend("Gör punkt 2");
      expect(build).toHaveBeenCalledExactlyOnceWith("Flytta menyn.", expect.objectContaining({ agentAuthored: true }));
    });

    it("leaves the customer's free text in the same box unmarked", async () => {
      advise("1. Lägg till besöksadressen Kafégatan 1 i sidfoten.");
      const agent = makeAgent();
      sajtagent.value = agent;
      const build = vi.fn().mockResolvedValue({ status: "settled" });
      render(<ComposerUnderTest chatId="chat_1" welcomeConversation onSendMessage={build} />);
      await typeAndSend("Ja, och skriv Kafégatan 1, 411 01 Göteborg som vår adress i sidfoten.");
      // Not a yes in the reference grammar: the customer's words go to Alina
      // as they are, and her order later carries them as originalCustomerPrompt.
      await waitFor(() => expect(agent.send).toHaveBeenCalledOnce());
      expect(vi.mocked(agent.send).mock.calls[0][0]).toBe("Ja, och skriv Kafégatan 1, 411 01 Göteborg som vår adress i sidfoten.");
      expect(build).not.toHaveBeenCalled();
    });
  });
  it.each([
    ["Auto", SCREENSHOT_QUESTION],
    ["Fråga", SCREENSHOT_QUESTION],
    ["Auto", "Granska designen på sajten. Saknas kontrast i mobilvyn?"],
    ["Auto", "Granska designen på sajten. Beskriv rubriken och skriv inte om den."],
    ["Auto", "Granska designen på sajten. Kan du se vad som står på knappen?"],
    ["Auto", "Granska designen på sajten. Ändra inte färgerna men skriv vad du ser på bilden."],
    ["Auto", "Granska designen på sajten. Ändra inte färgerna men skriv en kort analys av designen."],
    ["Auto", "Granska designen på sajten. Ändra inte färgerna men korta absolut inte rubriken."],
    ["Auto", "Granska designen på sajten. Använd skärmbilderna som underlag för din bedömning."],
    ["Auto", "Granska designen på sajten. Skriv om dina observationer kring sidans rubriker."],
    ["Auto", "Granska designen på sajten. Skriv inte om sidans rubriker."],
    ["Auto", "Granska designen på sajten. Gör en lista över de tre största problemen."],
    ["Auto", "Granska designen på sajten. Gör den sammanfattningen."],
    ["Auto", "Granska designen på sajten. Sätt ingen ny rubrik."],
    ["Auto", "Granska designen på sajten. Sätt inga nya rubriker."],
    ["Auto", "Granska designen på sajten. Sätt ingen bild till höger."],
    ["Auto", "Granska designen på sajten. Ta inte bort bilden som inte laddas."],
  ])("skickar bildfrågan till läsvägen i %s: %s", async (mode, text) => {
    const context = { page: "builder", chatId: "chat_1", activeVersionId: "v1" };
    window.__SITEMASKIN_CONTEXT = context as typeof window.__SITEMASKIN_CONTEXT;
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    const answer = "Datorvyn har text och en bild bredvid varandra, mobilvyn staplar dem.";
    const delta = JSON.stringify({ choices: [{ delta: { content: answer } }] });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      `data: ${delta}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    sajtagent.value = makeAgent({ send: result.current.send });
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    if (mode === "Fråga") fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));

    await typeAndSend(text);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/openclaw/chat", expect.anything());
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      context,
      messages: [{ role: "user", content: text }],
      readTask: { reviewCurrentSite: true },
      buildConsent: false,
    });
    expect(useOpenClawStore.getState().messages.at(-1)?.content).toBe(answer);
    expect(build).not.toHaveBeenCalled();
  });

  it.each([
    "Granska designen på sajten. Beskriv rubriken och byt den till Välkommen.",
    "Granska designen på sajten. Beskriv rubriken och skriv om den till Välkommen.",
    "Granska designen på sajten. Skriv om texterna på startsidan.",
    "Granska designen på sajten. Skriv om sidans rubrik till Välkommen.",
    "Granska designen på sajten. Sätt rubriken till Välkommen.",
    "Granska designen på sajten. Gör den mörkare.",
    "Granska designen på sajten. Gör den blå.",
    "Granska designen på sajten. Gör den grön.",
    "Granska designen på sajten. Gör den mer modern.",
    "Granska designen på sajten. Gör den större så att texten inte klipps.",
    "Granska designen på sajten. Gör den lite större.",
    "Granska designen på sajten. Sätt rubriken till Ingen stress.",
    "Granska designen på sajten. Ta bort bilden som inte laddas.",
    "Granska designen på sajten. Beskriv rubriken och korta ner den till tre ord.",
    "Granska sajten. Ändra inte färgerna men skriv om rubriken till Välkommen.",
  ])("behåller ändringsmedgivandet när en granskning även beställer en ändring: %s", async text => {
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("data: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    sajtagent.value = makeAgent({ send: result.current.send });
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);

    await typeAndSend(text);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/openclaw/chat", expect.anything());
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.readTask).toBeUndefined();
    expect(body.buildConsent).toBe(true);
    expect(build).not.toHaveBeenCalled();
  });

  it("bevarar hela ändringsordern på 8060 tecken via den vanliga Auto-inmatningen", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    const ending = " Sista krav: behåll kontaktformuläret.";
    const prefix = "Ändra startsidans layout. ";
    const text = prefix + "a".repeat(8060 - prefix.length - ending.length) + ending;
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);

    await typeAndSend(text);

    expect(text).toHaveLength(8060);
    expect(build).toHaveBeenCalledExactlyOnceWith(text, expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
  });

  it.each(["Fråga", "Auto"])("behåller långt utkast och visar längdgränsen i %s", async mode => {
    const { toast } = await import("sonner");
    const agent = makeAgent();
    sajtagent.value = agent;
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    if (mode === "Fråga") fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    const text = (mode === "Fråga" ? "Ändra layouten. " : "Vad tycker du om sajten? ") + "a".repeat(8060);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
    await act(async () => { fireEvent.change(textarea, { target: { value: text } }); });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("8 000");
    await act(async () => { fireEvent.keyDown(textarea, { key: "Enter" }); });

    expect(textarea.value).toBe(text);
    // The customer's own text, never the sketch's phrase «Skissen finns kvar» (felsyftning 4, 2026-12-10).
    expect(vi.mocked(toast)).toHaveBeenCalledWith(expect.stringContaining("Din text finns kvar"));
    expect(agent.send).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it.each([
    SCREENSHOT_QUESTION,
    "Läs koden",
    "Kan du granska projektet",
    "Jag funderar på en mörkare startsida",
    "Byt rubriken till Ny – vänta tills jag godkänner.",
    "Byt rubriken till Ny först efter mitt godkännande.",
    "Byt rubriken till Ny. Stopp!",
  ])("tar emot en ny lästur i Auto medan en byggfråga väntar: %s", async (text) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    useOpenClawStore.setState({ messages: [
      { id: "prior", role: "user", content: "Byt rubriken till Sommaröppet", timestamp: 1, allowBuild: true },
    ] });
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply />);

    await typeAndSend(text);

    expect(build).not.toHaveBeenCalled();
    expect(agent.send).toHaveBeenCalledExactlyOnceWith(text, expect.objectContaining({ allowBuild: false }));
    expect(useOpenClawStore.getState().messages.find((message) => message.id === "prior")?.allowBuild).toBe(false);
  });

  it.each([
    ["Auto", "Byt rubriken till Sommar först när jag säger till."],
    ["Bygg", "Lägg till bokning när jag ger dig klartecken."],
    ["Auto", "Lägg till en ruta som visas när jag säger till kunden att ordern är klar, men bygg först när jag ger er klartecken."],
    ["Bygg", "Lägg till en kolumn som visar priset (jag vill godkänna ändringen först)."],
    ["Auto", "Add a column that shows the price (I need to approve the change first)."],
  ])("skickar ändringen utan byggmedgivande i %s: %s", async (mode, text) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply />);
    fireEvent.click(screen.getByRole("radio", { name: mode }));

    await typeAndSend(text);
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).toHaveBeenCalledExactlyOnceWith(text, expect.objectContaining({ allowBuild: false, restrictBuild: true }));
  });

  it.each([
    "Add a column that shows if I approved the booking.",
    "Lägg till ett meddelande som visas när jag säger till kunden att ordern är klar.",
  ])("skickar ordern att bygga ett villkor i sajten: %s", async (text) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));

    await typeAndSend(text);
    expect(build).toHaveBeenCalledExactlyOnceWith(text, expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
  });

  it.each(["Läs koden", "Ja", "Jag funderar på en mörkare startsida"])(
    "behåller samtalsutkastet utan att bygga när agenten är nere: %s",
    async (text) => {
      sajtagent.value = makeAgent({ available: false, configured: true });
      const build = vi.fn();
      const queue = vi.fn();
      render(<ComposerUnderTest chatId="chat_1" isBusy onSendMessage={build} queueUserBuild={queue} />);
      await typeAndSend(text);
      expect(build).not.toHaveBeenCalled();
      expect(queue).not.toHaveBeenCalled();
      expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" }).value).toBe(text);
    },
  );

  it.each(["Jag funderar på en mörkare startsida", "Jag vill diskutera min portfolio"])(
    "diskuterar en första Studio-idé utan att skapa ett projekt: %s", async (text) => {
      useOpenClawStore.setState({ scopeKey: "/builder::builder" });
      const agent = makeAgent();
      sajtagent.value = agent;
      const create = vi.fn();
      render(<ComposerUnderTest chatId={null} welcomeConversation onCreateChat={create} />);
      fireEvent.change(screen.getByRole("textbox", { name: "Beskriv vad du vill bygga" }), { target: { value: text } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Skicka" })); });
      expect(agent.send).toHaveBeenCalledExactlyOnceWith(text, expect.objectContaining({ allowBuild: false }));
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each(["Gör en sammanfattning av dokumentet", "Gör en bedömning av bilden"])(
    "behandlar bilagan som läsunderlag när kunden ber om %s",
    async (text) => {
      const agent = makeAgent();
      sajtagent.value = agent;
      const build = vi.fn();
      render(<ComposerUnderTest chatId="chat_1" projectId="p1" mediaEnabled onSendMessage={build} builderAwaitingReply />);
      act(() => uploadZone.snapshot?.onFilesChange([{
        id: "12", url: "https://cdn.example/logga.png", filename: "logga.png", mimeType: "image/png", size: 10, status: "success",
      }]));
      await typeAndSend(text);
      expect(agent.send).toHaveBeenCalledExactlyOnceWith(text, expect.objectContaining({
        allowBuild: false, readTask: { attachmentIds: [12] },
      }));
      expect(build).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Gör punkt två och tre", "auto"], ["Gör punkt 2 och punkt 3", "auto"],
    ["Gör punkt två och tre", "build"], ["Gör punkt 2 och punkt 3", "build"],
    ["Gör punkt 2: gör det", "auto"], ["Gör punkt 2: byt enligt ditt förslag", "auto"],
    ["Gör punkt 2: gör det", "build"], ["Gör punkt 2: byt enligt ditt förslag", "build"],
    ["Gör punkt 2: byt ut det", "auto"], ["Gör punkt 2: byt ut det", "build"],
    ["Gör punkt 2: gör om det", "auto"], ["Gör punkt 2: gör om det", "build"],
    ["Gör punkt 2: gor om det", "auto"], ["Gör punkt 2: gor om det", "build"],
  ] as const)("clarifies multiple references without raw builder dispatch: %s, %s", async (text, mode) => {
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v1" } as typeof window.__SITEMASKIN_CONTEXT;
    useOpenClawStore.setState({ messages: [{ id: "advice-1", role: "assistant", timestamp: 1,
      content: "1. Behåll färgerna\n2. Byt CTA till Boka rum\n3. Ta bort sidfoten",
      builderTarget: { chatId: "chat_1", versionId: "v1" } }],
      preparedFill: { target: "builder.chat.primary", value: text } });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    if (mode === "build") fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    await typeAndSend(text);
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value).toBe(text);
  });

  it.each([
    "Gör punkt 2: byt rubriken till Välkommen",
    "Gör punkt 2: byt ut rubriken mot Välkommen",
    "Gör punkt 2: gör om kontaktsektionen med telefon och e-post",
    "Gör punkt 2: gor om kontaktsektionen med telefon och e-post",
    "Gör punkt 2: gör knappen större",
    "Gör punkt 2: lägg till en kontaktsektion med telefon och e-post",
    "Apply suggestion 2: add a contact section with phone and email",
  ])("preserves a self-contained colon instruction without advice: %s", async text => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend(text);
    expect(build).toHaveBeenCalledExactlyOnceWith(text, expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
  });

  it("executes the new scoped order once while revoking older automatic work", async () => {
    useOpenClawStore.setState({ armedMandate: { mode: "followups", remaining: 3, createdAt: 1, reason: "Old order" },
      messages: [{ id: "old-user", role: "user", content: "Byt alla färger", timestamp: 1, allowBuild: true }] });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    const text = "Byt rubriken till Välkommen, ändra inget annat";
    await typeAndSend(text);
    expect(build).toHaveBeenCalledExactlyOnceWith(text, expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();
  });

  it("keeps an unavailable-agent question in the draft without calling the builder", async () => {
    const agent = makeAgent({ available: false, configured: true, healthStatus: "unavailable" });
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend("Vad tycker du? Ändra ingenting.");
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value)
      .toBe("Vad tycker du? Ändra ingenting.");
  });

  // Beskedet «försök igen om en stund» gick förut bara att följa genom att
  // ladda om sidan: inget frågade någonsin health på nytt.
  it("låter användaren försöka nå en otillgänglig agent igen", async () => {
    const recheckHealth = vi.fn();
    sajtagent.value = makeAgent({ available: false, configured: true, healthStatus: "unavailable", recheckHealth });
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
    expect(screen.queryByRole("button", { name: "Försök igen" })).toBeNull();
    await act(async () => {
      fireEvent.change(textarea, { target: { value: "Vad tycker du om startsidan?" } });
    });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Alina svarar inte just nu");

    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    expect(recheckHealth).toHaveBeenCalledTimes(1);
    // Enter i rutan ger samma besked och samma nya koll.
    await act(async () => { fireEvent.keyDown(textarea, { key: "Enter" }); });
    expect(recheckHealth).toHaveBeenCalledTimes(2);
    expect((textarea as HTMLTextAreaElement).value).toBe("Vad tycker du om startsidan?");

    sajtagent.value = makeAgent({ available: false, configured: true, healthStatus: "checking", recheckHealth });
    view.rerender(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Kontrollerar…" }).hasAttribute("disabled")).toBe(true);
  });

  // Punkterna pekar på element i en viss chatts förhandsvisning. De följde
  // med till nästa chatt och hade lagts till i den chattens byggprompt.
  it("släpper markerade punkter när chatten byts, men behåller utkastet", () => {
    sajtagent.value = makeAgent();
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} onCreateChat={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Gör den här knappen större" } });
    act(() => {
      window.dispatchEvent(new CustomEvent(INSPECT_CAPTURE_EVENT, { detail: {
        id: "p1", demoUrl: "https://preview.example/chat_1", xPercent: 10, yPercent: 20,
        viewportWidth: 1200, viewportHeight: 800, pointSummary: "Knappen Boka i chat_1",
      } }));
    });
    expect(screen.getByText("Markerade punkter från preview")).toBeTruthy();

    view.rerender(<ComposerUnderTest chatId="chat_2" onSendMessage={vi.fn()} onCreateChat={vi.fn()} />);
    expect(screen.queryByText("Markerade punkter från preview")).toBeNull();
    expect(input.value).toBe("Gör den här knappen större");
  });

  // Med en läsbar bilaga går turen ut som läsuppdrag utan byggmedgivande.
  // Etiketten lovade ändå «kan ändra sajten».
  it("lovar inte att agenten kan ändra sajten när turen är ett läsuppdrag med bilaga", () => {
    sajtagent.value = makeAgent({ configured: true });
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy", "quick_edit"] });
    render(<ComposerUnderTest chatId="chat_1" projectId="p1" mediaEnabled onSendMessage={vi.fn()} />);
    const text = "Titta på loggan och lägg in den i sidhuvudet om den passar";
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: text } });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("kan ändra sajten");

    act(() => uploadZone.snapshot?.onFilesChange([{
      id: "12", url: "https://cdn.example/logga.png", filename: "logga.png", mimeType: "image/png", size: 10, status: "success",
    }]));
    const hint = screen.getByTestId("composer-route-hint").textContent ?? "";
    expect(hint).not.toContain("kan ändra sajten");
    expect(hint).toContain("Fråga – ändrar inget");
  });

  // Textuppladdningen skickar alltid till byggmotorn. I Fråga-läget, där
  // etiketten lovar «ändrar inget», startade den ändå ett bygge.
  it("kräver ett uttryckligt val av filbygget och stoppar det i Fråga", async () => {
    sajtagent.value = makeAgent({ configured: true });
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" projectId="p1" mediaEnabled onSendMessage={build} />);
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    fireEvent.change(input, { target: { value: "Vad tycker du om tonen i texten?" } });
    await act(async () => { await textUploader.ready?.("Vi öppnar kl 9.", "oppettider.txt"); });
    expect(build).not.toHaveBeenCalled();
    expect(input.value).toBe("Vad tycker du om tonen i texten?");

    // TextUploader skickar innehållet först efter ”Bygg med filtexten”.
    fireEvent.click(screen.getByRole("radio", { name: "Auto" }));
    await act(async () => { await textUploader.ready?.("Vi öppnar kl 9.", "oppettider.txt"); });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
  });

  it("keeps real build orders working when the configured agent is down", async () => {
    sajtagent.value = makeAgent({ available: false, configured: true });
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend("Byt rubriken till Välkommen");
    expect(build).toHaveBeenCalledWith("Byt rubriken till Välkommen", expect.anything());
  });

  it("a prepared field marker cannot turn a question into a build", async () => {
    const question = "Vad tycker du om startsidan?";
    useOpenClawStore.setState({ preparedFill: { target: "builder.chat.primary", value: question } });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend(question);
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).toHaveBeenCalledWith(question, expect.objectContaining({ allowBuild: false }));
  });

  it("does not clear an agent draft until positive dispatch acceptance", async () => {
    let accepted: (() => void) | undefined;
    const agent = makeAgent({ send: vi.fn(async (_text, options) => { accepted = options?.onDispatchAccepted; }) });
    sajtagent.value = agent;
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const fill = { target: "builder.chat.primary" as const, value: "Vad tycker du om startsidan?", sourceImageUrls: [] };
    act(() => useOpenClawStore.setState({ preparedFill: fill }));
    await typeAndSend(fill.value);
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    expect(input.value).toBe("Vad tycker du om startsidan?");
    expect(useOpenClawStore.getState().preparedFill).toBe(fill);
    // Bara därför får ett 429 säga att texten ligger kvar i rutan (granskningen av #2176, F3).
    expect(agent.send).toHaveBeenCalledWith(fill.value, expect.objectContaining({ keepsDraftUntilAccepted: true }));
    act(() => accepted?.());
    expect(input.value).toBe("");
    expect(useOpenClawStore.getState().preparedFill).toBeNull();
  });

  it.each([true, false])("keeps a replacement image choice when a previous question is accepted (same text: %s)", async (sameText) => {
    let accepted: (() => void) | undefined;
    sajtagent.value = makeAgent({ send: vi.fn(async (_text, options) => { accepted = options?.onDispatchAccepted; }) });
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const first = { target: "builder.chat.primary" as const, value: "Vad tycker du om startsidan?", sourceImageUrls: [] };
    const next = { ...first, value: sameText ? first.value : "Lägg loggan i sidhuvudet.", sourceImageUrls: ["https://store.public.blob.vercel-storage.com/logo.png"] };
    act(() => useOpenClawStore.setState({ preparedFill: first }));
    await typeAndSend(first.value);
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    act(() => useOpenClawStore.setState({ preparedFill: next }));
    fireEvent.change(input, { target: { value: next.value } });
    act(() => accepted?.());
    expect(input.value).toBe(next.value);
    expect(useOpenClawStore.getState().preparedFill).toBe(next);
    fireEvent.change(input, { target: { value: "" } });
    expect(useOpenClawStore.getState().preparedFill).toBeNull();
  });

  // Frågan syns i tidslinjen direkt men ligger kvar i rutan tills agenten
  // tagit emot den. Under väntan ska den synas som «skickas», inte som oskickad.
  it("marks the draft as being sent while the agent has not yet accepted it", async () => {
    let accepted: (() => void) | undefined;
    let finish: () => void = () => {};
    sajtagent.value = makeAgent({ send: vi.fn((_text, options) => {
      accepted = options?.onDispatchAccepted;
      return new Promise<void>((resolve) => { finish = resolve; });
    }) });
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    expect(input.getAttribute("aria-busy")).toBeNull();
    await typeAndSend("Vad tycker du om startsidan?");
    expect(input.getAttribute("aria-busy")).toBe("true");
    expect(input.value).toBe("Vad tycker du om startsidan?");
    // Rutan är inte låst: man kan fortsätta skriva medan frågan är på väg.
    expect(input.disabled).toBe(false);

    act(() => accepted?.());
    expect(input.getAttribute("aria-busy")).toBeNull();
    expect(input.value).toBe("");
    await act(async () => { finish(); });
    expect(input.getAttribute("aria-busy")).toBeNull();
  });

  it("returns the draft to an ordinary draft when the agent never accepts it", async () => {
    sajtagent.value = makeAgent({ send: vi.fn(async () => {}) });
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    await typeAndSend("Vad tycker du om startsidan?");
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    await waitFor(() => expect(input.getAttribute("aria-busy")).toBeNull());
    expect(input.value).toBe("Vad tycker du om startsidan?");
  });

  it("does not erase a new draft when an earlier agent dispatch is accepted", async () => {
    let accepted: (() => void) | undefined;
    sajtagent.value = makeAgent({ send: vi.fn(async (_text, options) => { accepted = options?.onDispatchAccepted; }) });
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    await typeAndSend("Vad tycker du om startsidan?");
    const input = screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "En ny fråga" } });
    act(() => accepted?.());
    expect(input.value).toBe("En ny fråga");
  });

  it.each([false, true])("sends exactly the referenced advice as agent context, hydrated=%s", async (hydrated) => {
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v1" } as typeof window.__SITEMASKIN_CONTEXT;
    useOpenClawStore.setState({ messages: [{ id: "advice-1", role: "assistant", timestamp: 1,
      content: "1. Behåll färgerna\n2. Byt CTA till Boka rum\n3. Ta bort sidfoten",
      builderTarget: { chatId: "chat_1", versionId: "v1" }, hydrated }] });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend("Gör punkt två");
    expect(build).not.toHaveBeenCalled();
    const options = vi.mocked(agent.send).mock.calls[0]?.[1] as OpenClawSendOptions;
    // Ägarbeslut 2026-11-20: «gör punkt två» är en beställning av just den
    // punkten, så turen bär medgivande och agenten får bygga den direkt.
    expect(options.allowBuild).toBe(true);
    expect(options.proposalReference).toEqual({ agentMessageId: "advice-1", selectedPart: "2",
      instruction: "Byt CTA till Boka rum", builderTarget: { chatId: "chat_1", versionId: "v1" } });
  });

  it.each(["v-old", "missing"])("keeps stale or missing advice unresolved: %s", async (version) => {
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v1" } as typeof window.__SITEMASKIN_CONTEXT;
    useOpenClawStore.setState({ messages: version === "missing" ? [] : [{ id: "advice-old", role: "assistant", timestamp: 1,
      content: "1. A\n2. B", builderTarget: { chatId: "chat_1", versionId: version } }] });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend("Gör punkt två");
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value).toBe("Gör punkt två");
  });

  it("revokes an older automatic mandate even when the agent is still streaming", async () => {
    useOpenClawStore.setState({ armedMandate: { mode: "followups", remaining: 2, createdAt: 1, reason: "Explicit order" },
      messages: [{ id: "old-user", role: "user", content: "Byt rubriken", timestamp: 1, allowBuild: true }] });
    const agent = makeAgent({ isStreaming: true });
    sajtagent.value = agent;
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    await typeAndSend("Ändra ingenting. Ge bara råd.");
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
    expect(agent.send).not.toHaveBeenCalled();
  });

  it("skickar en fråga till Alina och lämnar byggmotorn orörd", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    await typeAndSend("Vad tycker du om startsidan?");

    expect(agent.send).toHaveBeenCalledWith("Vad tycker du om startsidan?", expect.objectContaining({ allowBuild: false }));
    expect(onSendMessage).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        (screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value,
      ).toBe(""),
    );
  });

  // Ägarbeslut 2026-11-20: agenten är orkestrator. En artig begäran når
  // agenten med medgivande att agera direkt — den går varken tyst till
  // byggmotorn eller fastnar bakom ett kort.
  it.each([
    "Kan du lägga till en karta på kontaktsidan?",
    "Jag vill ha en rosa knapp i headern",
    "Byt rubriken till Välkommen",
    "Gör om hela sajten till en mörk portfolio",
  ])("skickar en artig begäran till Alina med handlingsmedgivande: %s", async (text) => {
    act(() => {
      useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    });
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn();

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    await typeAndSend(text);

    expect(agent.send).toHaveBeenCalledWith(text, expect.objectContaining({ allowBuild: true, restrictBuild: false }));
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("säger före klicket om Alina kan ändra sajten på den här texten", () => {
    sajtagent.value = makeAgent();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const hint = () => screen.getByTestId("composer-route-hint");
    const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
    const polite = "Kan du lägga till en karta på kontaktsidan?";

    // Utan befogenhet: agenten kan bara svara.
    fireEvent.change(textarea, { target: { value: polite } });
    expect(hint().textContent).toContain("Ändring – skapar en ny version");

    act(() => {
      useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    });
    expect(hint().textContent).toContain("Till Alina – kan ändra sajten");
    expect(hint().textContent).not.toContain("ändrar inget");

    fireEvent.change(textarea, { target: { value: "Sök efter https://example.org/produkt?id=42&typ=1#bild på webben." } });
    expect(hint().textContent).toContain("Fråga – ändrar inget");

    // En fråga med frågeord bär aldrig medgivande, så löftet står kvar.
    fireEvent.change(textarea, { target: { value: "Vad tycker du om startsidan?" } });
    expect(hint().textContent).toContain("Fråga – ändrar inget");

    // Läget Fråga ändrar aldrig något.
    fireEvent.change(textarea, { target: { value: polite } });
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    expect(hint().textContent).toContain("Fråga – ändrar inget");
  });

  it("sends the armed agent's prepared build to the builder without dispatching it back to the agent", async () => {
    const text = "Gör om hela sajten till en mörk portfolio";
    useOpenClawStore.setState({
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy"],
      preparedFill: { target: "builder.chat.primary", value: text },
    });
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);

    await typeAndSend(text);

    expect(agent.send).not.toHaveBeenCalled();
    expect(build).toHaveBeenCalledExactlyOnceWith(text, expect.objectContaining({ promptSource: "openclaw-prepared" }));
  });

  it("återkallar uppdraget när man skriver stopp i Bygg-läget", async () => {
    sajtagent.value = makeAgent();
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    act(() => {
      useOpenClawStore.setState({
        messages: [{ id: "mission", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: true }],
      });
    });

    // Stoppet står i andra meningen: routningen läser bara den första, men
    // återkallandet räknar varje mening.
    await typeAndSend("Det blev fel. Sluta!");

    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
  });

  it("släpper agentens väntan när användaren själv bygger från komposern", async () => {
    const scopeKey = useOpenClawStore.getState().scopeKey;
    markMissionAwaitingResult("mission", scopeKey);
    expect(hasMissionAwaitingResult(scopeKey)).toBe(true);
    sajtagent.value = makeAgent();
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);

    await typeAndSend("Byt rubriken till Välkommen");

    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
  });

  it("återkallar ett pågående uppdrag redan när läget Fråga väljs", () => {
    useOpenClawStore.setState({
      armedMandate: { mode: "followups", remaining: 2, createdAt: 1, reason: "Explicit order" },
      messages: [{ id: "mission", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: true }],
    });
    sajtagent.value = makeAgent();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);

    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
  });

  it("skickar en byggorder till byggmotorn", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    await typeAndSend("Byt rubriken till Välkommen");

    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(onSendMessage.mock.calls[0][0]).toBe("Byt rubriken till Välkommen");
    expect(agent.send).not.toHaveBeenCalled();
  });

  it("tvingar mottagaren via lägesväljaren", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    await typeAndSend("Byt rubriken till Välkommen");

    expect(agent.send).toHaveBeenCalledWith("Byt rubriken till Välkommen", expect.objectContaining({ allowBuild: false, restrictBuild: true }));
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it("visar att agenten svarar och en stoppknapp medan agenten svarar", async () => {
    const agent = makeAgent({ isStreaming: true });
    sajtagent.value = agent;

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    expect(screen.getByTestId("composer-agent-streaming").textContent).toContain("Alina svarar");
    fireEvent.click(screen.getByRole("button", { name: "Stoppa Alina" }));
    expect(agent.stop).toHaveBeenCalledTimes(1);
  });

  it("visar alltid vad Skicka gör, från samma beslut som utskicket", async () => {
    sajtagent.value = makeAgent();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={vi.fn()} />);
    const hint = () => screen.getByTestId("composer-route-hint");
    const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
    expect(hint().getAttribute("data-route-tone")).toBe("neutral");
    fireEvent.change(textarea, { target: { value: "Vad tycker du om startsidan?" } });
    expect(hint().textContent).toContain("Fråga – ändrar inget");
    fireEvent.change(textarea, { target: { value: "Byt rubriken till Välkommen" } });
    expect(hint().textContent).toContain("Ändring – skapar en ny version");
    expect(screen.getByRole("button", { name: "Skicka" }).getAttribute("aria-describedby")).toBe(
      hint().id,
    );
  });

  it("låter inte Bygg-läget följa med till en annan chatt", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    const { rerender } = render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    expect(screen.getByRole("radio", { name: "Bygg" }).getAttribute("aria-checked")).toBe("true");

    rerender(<ComposerUnderTest chatId="chat_2" onSendMessage={build} />);
    expect(screen.getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
    await typeAndSend("Vad tycker du om startsidan?");
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).toHaveBeenCalledWith("Vad tycker du om startsidan?", expect.anything());

    // Tillbaka i första chatten gäller dess eget val.
    rerender(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Bygg" }).getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("ignorerar ett gammalt globalt Bygg-läge från före 2026-11-11", async () => {
    sessionStorage.setItem("sajtmaskin:composerMode", "build");
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} />);
    await typeAndSend("Vad tycker du om startsidan?");
    expect(build).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("sajtmaskin:composerMode")).toBeNull();
  });

  it("blockerar en fråga med bilaga i stället för att bygga, och säger vad man kan göra", async () => {
    const { toast } = await import("sonner");
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} isFigmaInputOpen />);
    fireEvent.change(screen.getByPlaceholderText("Figma-länk (delningslänk)"), {
      target: { value: "https://example.com/logo.png" },
    });
    const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
    await act(async () => {
      fireEvent.change(textarea, { target: { value: "Vad tycker du om den här loggan?" } });
    });
    // Skicka ser avstängd ut när utskicket är blockerat; Enter ger beskedet.
    expect(screen.getByRole("button", { name: "Skicka" }).hasAttribute("disabled")).toBe(true);
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter" });
    });
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    expect(vi.mocked(toast)).toHaveBeenCalledWith(expect.stringContaining("Ta bort Figma-länken"));
    const hint = screen.getByTestId("composer-route-hint");
    expect(hint.getAttribute("data-route-tone")).toBe("blocked");
    expect(hint.textContent).toContain("Figma-länk");
  });

  it("bygger en artig begäran med bilaga och säger det före klicket", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} isFigmaInputOpen />);
    fireEvent.change(screen.getByPlaceholderText("Figma-länk (delningslänk)"), {
      target: { value: "https://example.com/logo.png" },
    });
    const text = "Kan du lägga in den här loggan i sidhuvudet?";
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), {
      target: { value: text },
    });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain(
      "Ändring – skapar en ny version",
    );
    await typeAndSend(text);
    expect(agent.send).not.toHaveBeenCalled();
    expect(build).toHaveBeenCalledTimes(1);
  });

  // Lägesväljaren låg under Mer → Inställningar → Chattläge. Den sitter nu
  // intill Skicka, där etiketten under rutan säger vad nästa utskick gör.
  it("kan välja Fråga mitt i ett bygge och återkallar automation direkt", () => {
    sajtagent.value = makeAgent();
    useOpenClawStore.setState({ armedMandate: { mode: "followups", reason: "Test", remaining: 1, createdAt: 1 } });
    render(<ComposerUnderTest chatId="chat_1" isBusy />);
    const group = screen.getByRole("radiogroup", { name: "Mottagare för nästa meddelande" });
    expect(within(group).getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
    expect(within(group).getByRole("radio", { name: "Bygg" }).hasAttribute("disabled")).toBe(true);

    fireEvent.click(within(group).getByRole("radio", { name: "Fråga" }));
    expect(within(group).getByRole("radio", { name: "Fråga" }).getAttribute("aria-checked")).toBe("true");
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
    expect(sessionStorage.getItem("sajtmaskin:composerMode:chat_1")).toBe("agent");
  });

  it("byter läge med piltangenterna och hoppar över ett spärrat läge", () => {
    sajtagent.value = makeAgent();
    render(<ComposerUnderTest chatId="chat_1" isBusy />);
    const group = screen.getByRole("radiogroup", { name: "Mottagare för nästa meddelande" });
    const checked = () => within(group).getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")?.textContent;

    // Bygg är spärrat under ett bygge: höger från Fråga går runt till Auto.
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(checked()).toBe("Fråga");
    expect(document.activeElement?.textContent).toBe("Fråga");
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(checked()).toBe("Auto");
    // Bara det valda läget ligger i tabbordningen.
    expect(within(group).getByRole("radio", { name: "Auto" }).getAttribute("tabindex")).toBe("0");
    expect(within(group).getByRole("radio", { name: "Fråga" }).getAttribute("tabindex")).toBe("-1");
  });

  // I Bygg-läget under ett bygge är det valda läget spärrat. Då måste ett
  // annat läge bära tabbstoppet, annars går väljaren inte att nå med
  // tangentbordet just när man behöver byta till Auto eller Fråga.
  it("behåller ett tabbstopp i lägesväljaren när det valda läget är spärrat", () => {
    sajtagent.value = makeAgent();
    const view = render(<ComposerUnderTest chatId="chat_1" />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    view.rerender(<ComposerUnderTest chatId="chat_1" isBusy />);
    const group = screen.getByRole("radiogroup", { name: "Mottagare för nästa meddelande" });
    const bygg = within(group).getByRole("radio", { name: "Bygg" });
    expect(bygg.getAttribute("aria-checked")).toBe("true");
    expect(bygg.hasAttribute("disabled")).toBe(true);
    expect(bygg.getAttribute("tabindex")).toBe("-1");
    expect(within(group).getByRole("radio", { name: "Auto" }).getAttribute("tabindex")).toBe("0");

    // Pilarna byter härifrån till ett valbart läge.
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(within(group).getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
  });

  // ALINAPEK3 (staging 2026-12-10, steg 5): utkastet ligger kvar tills
  // byggmotorn tagit emot turen. Under tiden sa etiketten «väntar på pågående
  // bygge», som om ändringen skulle skickas en gång till.
  it("säger att ändringen skickas medan bygget den startade tar emot den", async () => {
    sajtagent.value = makeAgent();
    let accept: (() => void) | undefined;
    const onSendMessage = vi.fn((_m: string, options?: MessageOptions) => {
      accept = options?.onTurnAccepted;
      return new Promise<never>(() => {});
    });
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    await typeAndSend("Byt rubriken till Välkommen");
    expect(onSendMessage).toHaveBeenCalledTimes(1);
    view.rerender(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} isBusy />);
    const hint = () => screen.getByTestId("composer-route-hint").textContent ?? "";
    expect(hint()).toContain("Ändring – skickas");
    expect(hint()).not.toContain("väntar på pågående bygge");
    act(() => accept?.());
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value).toBe("");
  });

  it("håller inputen öppen under ett bygge för frågor, men spärrar byggvägen", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} isBusy />);
    expect(screen.getByRole("radio", { name: "Bygg" }).hasAttribute("disabled")).toBe(true);

    await typeAndSend("Byt rubriken till Välkommen");
    expect(onSendMessage).not.toHaveBeenCalled();

    await typeAndSend("Hur lång tid tar bygget?");
    expect(agent.send).toHaveBeenCalledWith("Hur lång tid tar bygget?", expect.objectContaining({ allowBuild: false }));
  });

  // Ändrat 2026-11-11 (UX-06): förut gick även en fråga till byggmotorn när
  // Sajtagenten saknades, och kostade en generation. Nu blockeras frågan och
  // Bygg-läget finns kvar som uttryckligt val.
  it("utan Alina: ändringar byggs, en fråga blockeras, Bygg skickar uttryckligen", async () => {
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));

    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);
    expect(screen.getByRole("radio", { name: "Fråga" }).hasAttribute("disabled")).toBe(true);
    await typeAndSend("Vad tycker du om startsidan?");
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Alina finns inte här");

    await typeAndSend("Byt rubriken till Välkommen");
    expect(onSendMessage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    await typeAndSend("Vad tycker du om startsidan?");
    expect(onSendMessage).toHaveBeenCalledTimes(2);
  });

  // MATBYGGE 2026-12-10: vid återbesöket stod «Fråga – Alina finns inte här» i
  // cirka 3 s, innan svaret från health hade kommit.
  it.each([
    ["innan sidan vet om ytan finns", { configured: false }],
    ["medan första health-kollen pågår", { configured: true }],
  ])("säger att Alina ansluter, inte att hon saknas, %s", async (_when, state) => {
    sajtagent.value = makeAgent({ available: false, healthStatus: "pending", ...state });
    const onSendMessage = vi.fn(async (_m: string, _o?: MessageOptions) => ({
      status: "started" as const,
      via: "stream" as const,
    }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} />);

    const hint = screen.getByTestId("composer-route-hint");
    expect(hint.textContent).toContain("Alina ansluter");
    expect(hint.textContent).not.toContain("finns inte här");
    expect(hint.textContent).not.toContain("svarar inte just nu");
    expect(hint.dataset.routeTone).toBe("neutral");

    // En fråga går ändå inte till byggmotorn medan Alina ansluter.
    await typeAndSend("Vad tycker du om startsidan?");
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Alina ansluter");

    // Svaret kom: ytan finns inte, och då stämmer det gamla beskedet.
    sajtagent.value = makeAgent({ available: false, configured: false, healthStatus: "disabled" });
    await act(async () => {
      fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: "Vad tycker du?" } });
    });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Alina finns inte här");
  });

  it("utan Alina och utan chatt: första bygget går som förut", async () => {
    const onCreateChat = vi.fn(async () => true);
    render(<ComposerUnderTest chatId={null} onCreateChat={onCreateChat} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const textarea = screen.getByRole("textbox", { name: "Beskriv vad du vill bygga" });
    await act(async () => {
      fireEvent.change(textarea, { target: { value: "Kan du göra en sida för mitt kafé?" } });
    });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Första bygget");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skicka" }));
    });
    expect(onCreateChat).toHaveBeenCalledTimes(1);
  });

  it.each(["plan", "question"])("låter kunden besvara en väntande %s med valfri text i Auto", async (kind) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onSendMessage = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage}
      continuePlanMode={kind === "plan"} builderAwaitingReply={kind === "question"} />);
    const text = kind === "plan" ? "Mörkblå" : "Solrosen AB";
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: text } });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Svar till bygget");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Skicka" })); });
    expect(agent.send).not.toHaveBeenCalled();
    expect(onSendMessage).toHaveBeenCalledWith(text, expect.objectContaining({
      planMode: kind === "plan" ? true : undefined,
    }));
  });

  it("besvarar motorns väntande företagsfråga med Enter utan att gå via Alina", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    const question = toAIElementsFormat({ id: "question", role: "assistant", content: "Vad heter företaget?",
      uiParts: [{ type: "tool:awaiting-input", state: "input-available", output: { question: "Vad heter företaget?" } }],
    });
    const pending = getLatestPendingReply([question]);
    expect(pending?.question).toBe("Vad heter företaget?");
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply={Boolean(pending)} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" });
    fireEvent.change(textarea, { target: { value: "Vi heter Solrosen AB." } });
    await act(async () => { fireEvent.keyDown(textarea, { key: "Enter" }); });
    expect(build).toHaveBeenCalledExactlyOnceWith("Vi heter Solrosen AB.", expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
    expect(textarea.value).toBe("");

    const answered = getLatestPendingReply([question,
      toAIElementsFormat({ id: "answer", role: "user", content: "Vi heter Solrosen AB." }),
    ]);
    expect(answered).toBeNull();
    view.rerender(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply={Boolean(answered)} />);
    await typeAndSend("Solrosen AB");
    expect(build).toHaveBeenCalledTimes(1);
    expect(agent.send).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.objectContaining({ allowBuild: false }));
  });

  it("behåller företagssvaret medan byggmotorn är låst och skickar först när den är ledig", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    const queue = vi.fn(() => true);
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} queueUserBuild={queue} builderAwaitingReply isBusy />);
    await typeAndSend("Solrosen AB");
    expect(build).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Skriv en uppdatering" }).value).toBe("Solrosen AB");
    view.rerender(<ComposerUnderTest chatId="chat_1" onSendMessage={build} queueUserBuild={queue} builderAwaitingReply />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Skicka" })); });
    expect(build).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.anything());
    expect(queue).not.toHaveBeenCalled();
  });

  it.each(["chat_1", "chat_2"])("ärver ingen väntande byggfråga efter att den försvunnit i %s", async (nextChatId) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    const view = render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply />);
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: "Solrosen AB" } });
    view.rerender(<ComposerUnderTest chatId={nextChatId} onSendMessage={build} />);
    await typeAndSend("Solrosen AB");
    expect(build).not.toHaveBeenCalled();
    expect(agent.send).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.objectContaining({ allowBuild: false }));
  });

  it.each(["Fråga", "Bygg"])("behåller det uttryckliga läget %s för ett fritt svar", async (mode) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} builderAwaitingReply />);
    fireEvent.click(screen.getByRole("radio", { name: mode }));
    await typeAndSend("Solrosen AB");
    if (mode === "Fråga") {
      expect(build).not.toHaveBeenCalled();
      expect(agent.send).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.objectContaining({ allowBuild: false }));
    } else {
      expect(build).toHaveBeenCalledExactlyOnceWith("Solrosen AB", expect.anything());
      expect(agent.send).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["Ja", "1. Byt CTA till Boka tid"],
    ["Ja", "1. Byt CTA till Boka tid\n2. Ta bort sidfoten"],
    ["Ja, gör det", "1. Byt CTA till Boka tid\n2. Ta bort sidfoten"],
  ])("ber om mottagare för %s när både byggfråga och försvarbart förslag väntar", async (text, content) => {
    const agent = makeAgent();
    sajtagent.value = agent;
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v1" } as typeof window.__SITEMASKIN_CONTEXT;
    useOpenClawStore.setState({ messages: [
      { id: "advice", role: "assistant", content, timestamp: 1, builderTarget: { chatId: "chat_1", versionId: "v1" } },
    ] });
    const onSendMessage = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={onSendMessage} builderAwaitingReply />);

    await typeAndSend(text);
    expect(screen.getByText(/Menar du frågan från byggmotorn/)).toBeTruthy();
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Svara på byggfrågan" })); });
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("ChatInterface — kvitto när ett utskick gått iväg (byggkuben)", () => {
  it("says so once per sent turn, to Alina and to the build engine", async () => {
    const agent = makeAgent();
    sajtagent.value = agent;
    const onTurnSent = vi.fn();
    const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} onTurnSent={onTurnSent} />);

    await typeAndSend("Vad tycker du om startsidan?");
    expect(agent.send).toHaveBeenCalledTimes(1);
    expect(onTurnSent).toHaveBeenCalledTimes(1);

    await typeAndSend("Byt rubriken till Välkommen");
    expect(build).toHaveBeenCalledTimes(1);
    expect(onTurnSent).toHaveBeenCalledTimes(2);
  });

  it("says so again when the build engine refused the turn and the draft stays", async () => {
    sajtagent.value = makeAgent();
    const onTurnSent = vi.fn();
    const onTurnKept = vi.fn();
    const build = vi.fn(async () => ({
      status: "rejected" as const,
      reason: "stale_base_version" as const,
      turnRecorded: false,
    }));
    render(
      <ComposerUnderTest chatId="chat_1" onSendMessage={build} onTurnSent={onTurnSent} onTurnKept={onTurnKept} />,
    );

    await typeAndSend("Byt rubriken till Välkommen");
    expect(build).toHaveBeenCalledTimes(1);
    expect(onTurnSent).toHaveBeenCalledTimes(1);
    expect(onTurnKept).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value).toBe(
      "Byt rubriken till Välkommen",
    );
  });

  it("says nothing when the turn never left the composer", async () => {
    const agent = makeAgent({ isStreaming: true });
    sajtagent.value = agent;
    const onTurnSent = vi.fn();
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" onSendMessage={build} onTurnSent={onTurnSent} isBusy />);

    // Sajtagenten is still answering, and a build is running.
    await typeAndSend("Vad tycker du om startsidan?");
    await typeAndSend("Byt rubriken till Välkommen");
    expect(agent.send).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    expect(onTurnSent).not.toHaveBeenCalled();
  });
});

it("återhämtar byggfrågans kvitto via vanligt Skicka efter transportfel och bevarar nya frågor och chattbyte", async () => {
  localStorage.clear();
  const projectId = crypto.randomUUID();
  const reply = "Ja";
  const agent = makeAgent();
  sajtagent.value = agent;
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(new ReadableStream({
    pull(controller) { controller.error(new TypeError("network error")); },
  }), { headers: { "content-type": "text/event-stream" } }))
    // The broken stream reads its receipt; unreachable here, so the order is kept.
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  let view = render(<BuildReceiptComposer key="chat_1" chatId="chat_1" projectId={projectId} />);

  await typeAndSend(reply);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toBe("/api/engine/chats/chat_1/build-request");
  expect(agent.send).not.toHaveBeenCalled();
  const first = fetchMock.mock.calls[0][1] as RequestInit;
  await typeAndSend("Vad tycker du om färgerna?");
  expect(agent.send).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fetchMock.mockResolvedValueOnce(new Response('event: error\ndata: {"message":"Provider failed"}\n\nevent: done\ndata: {"buildRequestOutcome":"unknown"}\n\n', {
    headers: { "content-type": "text/event-stream" },
  }));
  await typeAndSend(reply);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(agent.send).toHaveBeenCalledTimes(1);
  const interruptedRetry = fetchMock.mock.calls[2][1] as RequestInit;
  expect(interruptedRetry.headers).toEqual(first.headers);
  expect(interruptedRetry.body).toEqual(first.body);
  expect(JSON.parse(localStorage.getItem("sajtmaskin:messages:chat_1")!).find((message: ChatMessage) => message.role === "user")
    .pendingBuildRequestId).toBe((first.headers as Record<string, string>)["x-build-request-id"]);
  // A fresh mount starts empty and restores the real cache + session receipt.
  view.unmount();
  view = render(<BuildReceiptComposer key="chat_1" chatId="chat_1" projectId={projectId} />);

  view.rerender(<BuildReceiptComposer key="chat_2" chatId="chat_2" projectId={projectId} />);
  await typeAndSend(reply);
  expect(agent.send).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenCalledTimes(3);

  view.rerender(<BuildReceiptComposer key="chat_1" chatId="chat_1" projectId={projectId} />);
  fetchMock.mockResolvedValueOnce(Response.json({ id: "chat_1", reusedBuildRequest: true }));
  fetchMock.mockResolvedValueOnce(Response.json({ state: "completed" }));
  fetchMock.mockResolvedValueOnce(Response.json({ id: "chat_1", messages: [
    { id: "awaiting-builder", role: "assistant", content: "Vill du fortsätta?",
      uiParts: [{ type: "tool:awaiting-input", state: "input-available", output: { question: "Vill du fortsätta?" } }],
    },
    { id: "saved-user", role: "user", content: reply },
    { id: "saved-answer", role: "assistant", content: "Klar" },
  ] }));
  await typeAndSend(reply);
  expect(fetchMock).toHaveBeenCalledTimes(6);
  expect(agent.send).toHaveBeenCalledTimes(2);
  const recovered = fetchMock.mock.calls[3][1] as RequestInit;
  expect(recovered.headers).toEqual(first.headers);
  expect(recovered.body).toEqual(first.body);
  expect(fetchMock.mock.calls[4][0]).toBe("/api/engine/chats/chat_1/build-request");
  expect((fetchMock.mock.calls[4][1] as RequestInit).headers).toEqual({
    "x-build-request-id": (first.headers as Record<string, string>)["x-build-request-id"],
  });
  expect(fetchMock.mock.calls[5][0]).toBe("/api/engine/chats/chat_1");
  await typeAndSend(reply);
  expect(agent.send).toHaveBeenCalledTimes(3);
  expect(fetchMock).toHaveBeenCalledTimes(6);
});


const CAPTURE_PIXELS = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwyBNBAw/AcAR8oI+ItOQ4UAAAAASUVORK5CYII=";
const CAPTURE_URL = "https://fixture.public.blob.vercel-storage.com/owner/capture.png";
function completedCapture(id = "region-pixels", detail: Partial<import("@/lib/builder/inspect-events").InspectCaptureEventDetail> = {}) {
  window.dispatchEvent(new CustomEvent(INSPECT_CAPTURE_EVENT, { detail: {
    id, demoUrl: "https://preview.example/chat_1", xPercent: 50, yPercent: 50,
    viewportWidth: 32, viewportHeight: 24, previewDataUrl: CAPTURE_PIXELS,
    clip: { x: 8, y: 6, width: 16, height: 12 }, pointSummary: "Markerad yta", ...detail,
  } }));
}

it.each(["Fråga", "Auto"])("sends a completed captured image as an owned read-only attachment in %s", async mode => {
  const agent = makeAgent(); sajtagent.value = agent;
  const build = vi.fn();
  const upload = vi.fn(async (_url, init: RequestInit) => {
    const file = (init.body as FormData).get("file") as File;
    expect(file.type).toBe("image/png");
    expect(file.size).toBe(atob(CAPTURE_PIXELS.split(",")[1]).length);
    return Response.json({ success: true, media: { id: 42, url: CAPTURE_URL, mimeType: "image/png", storageType: "blob" } });
  });
  vi.stubGlobal("fetch", upload);
  render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={build} />);
  fireEvent.click(screen.getByRole("radio", { name: mode }));
  act(() => completedCapture());
  await waitFor(() => expect(uploadZone.snapshot?.files).toContainEqual(expect.objectContaining({ id: "42", url: CAPTURE_URL, status: "success" })));
  await typeAndSend("Vad visar den markerade ytan?");
  expect(agent.send).toHaveBeenCalledExactlyOnceWith("Vad visar den markerade ytan?", expect.objectContaining({
    allowBuild: false, restrictBuild: true, readTask: { attachmentIds: [42], focusPoints: [{
      demoUrl: "https://preview.example/chat_1", capturedUrl: undefined, xPercent: 50, yPercent: 50,
      viewportWidth: 32, viewportHeight: 24, pointSummary: "Markerad yta", element: undefined,
      clip: { x: 8, y: 6, width: 16, height: 12 }, source: undefined,
    }] },
  }));
  expect(build).not.toHaveBeenCalled();
  expect(screen.queryByText("Markerade punkter från preview")).toBeNull();
  expect(uploadZone.snapshot?.files).toEqual([]);
  await typeAndSend("Vad tycker du om texten?");
  expect(agent.send).toHaveBeenCalledTimes(2);
  // F5: markeringen följer med en gång. Byggmotorns tillägg ligger inte i
  // Alinas text, och nästa fråga skickar inte samma markering igen.
  const [firstText] = vi.mocked(agent.send).mock.calls[0]!;
  expect(firstText).not.toContain(FOCUS_POINT_MARKER);
  expect(vi.mocked(agent.send).mock.calls[1]![1]?.readTask).toBeUndefined();
});

it("ger Alina markeringens element och källfil, men inte bildens pixlar som text", async () => {
  const agent = makeAgent(); sajtagent.value = agent;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, media: { id: 42, url: CAPTURE_URL, mimeType: "image/png", storageType: "blob" } })));
  render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={vi.fn()} />);
  fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
  const element = { tag: "h1", id: null, className: "hero-title", text: "Välkommen", ariaLabel: null, role: null, href: null,
    selector: "main > h1:nth-of-type(1)", nearestHeading: "Välkommen", sourcePath: "app/page.tsx", sourceLine: 14 };
  act(() => completedCapture("with-element", { element, source: "local" }));
  await waitFor(() => expect(uploadZone.snapshot?.files).toHaveLength(1));
  await typeAndSend("Vilket element är det här och i vilken fil finns det?");
  const readTask = vi.mocked(agent.send).mock.calls[0]?.[1]?.readTask;
  expect(readTask?.focusPoints).toEqual([expect.objectContaining({ element, source: "local" })]);
  expect(JSON.stringify(readTask)).not.toContain("data:image");
});

// ALINAPEK3 (staging 2026-12-10, steg 4a): «Skicka punkt till chatten» från
// inspektörsbron ger en punkt utan bild. Läget Fråga spärrade den, så selektor
// och källfil nådde aldrig Alina.
describe("en punkt från inspektörsbron, utan bild", () => {
  const element = { tag: "span", id: null, className: "font-semibold", text: "Se lediga lektionstider", ariaLabel: null,
    role: null, href: null, selector: "main > section > a > span", nearestHeading: "Privatlektioner i tennis",
    sourcePath: "app/page.tsx", sourceLine: 41 };
  const bridgePoint = (detail: Record<string, unknown> = {}) => act(() => {
    window.dispatchEvent(new CustomEvent(INSPECT_CAPTURE_EVENT, { detail: {
      id: "bridge-1", demoUrl: "https://preview.example/chat_1", xPercent: 12, yPercent: 70,
      viewportWidth: 1200, viewportHeight: 800, pointSummary: "Bridge: <span> vid 12%/70%", element, source: "local", ...detail,
    } }));
  });

  it.each(["Fråga", "Auto"])("når Alina i %s med selektor, text och källfil, och rutan töms", async (mode) => {
    const agent = makeAgent(); sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" onSendMessage={build} />);
    fireEvent.click(screen.getByRole("radio", { name: mode }));
    bridgePoint();
    const question = "Vilket element är det här och i vilken fil finns det?";
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: question } });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("Fråga – ändrar inget");
    await typeAndSend(question);
    expect(agent.send).toHaveBeenCalledExactlyOnceWith(question, expect.objectContaining({
      allowBuild: false, restrictBuild: true,
      readTask: { focusPoints: [expect.objectContaining({ element, source: "local", demoUrl: "https://preview.example/chat_1" })] },
    }));
    expect(build).not.toHaveBeenCalled();
    expect(screen.queryByText("Markerade punkter från preview")).toBeNull();
    expect((screen.getByRole("textbox", { name: "Skriv en uppdatering" }) as HTMLTextAreaElement).value).toBe("");
  });

  // ALINAPEK4 (staging 2026-12-10, fel 11): med en punkt och tom ruta var
  // Skicka avstängd i alla lägen, och standardfrågan nåddes aldrig.
  it.each(["Fråga", "Auto"])("skickar standardfrågan till Alina när rutan är tom i %s", async (mode) => {
    const agent = makeAgent(); sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" onSendMessage={build} />);
    fireEvent.click(screen.getByRole("radio", { name: mode }));
    bridgePoint();
    const send = screen.getByRole("button", { name: "Skicka" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await act(async () => { fireEvent.click(send); });
    expect(agent.send).toHaveBeenCalledExactlyOnceWith("Vad är det jag har markerat?", expect.objectContaining({
      allowBuild: false, restrictBuild: true,
      readTask: { focusPoints: [expect.objectContaining({ element, source: "local" })] },
    }));
    expect(build).not.toHaveBeenCalled();
  });

  // Den tomma texten som fanns före ALINAPEK4: audit-överlämningen bygger direkt.
  it("audit-överlämningen får fortfarande skicka tom text", async () => {
    const agent = makeAgent(); sajtagent.value = agent;
    const build = vi.fn(async () => true);
    render(<ComposerUnderTest chatId={null} projectId="project_1" onCreateChat={build}
      auditHandoff={{ payloadKind: "audit", domain: "exempel.se" }} />);
    const send = screen.getByRole("button", { name: "Skicka" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await act(async () => { fireEvent.click(send); });
    expect(build).toHaveBeenCalledWith(expect.stringContaining("exempel.se"), expect.anything());
    expect(agent.send).not.toHaveBeenCalled();
  });

  it("Enter med tom ruta och en punkt skickar standardfrågan i Fråga", async () => {
    const agent = makeAgent(); sajtagent.value = agent;
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" onSendMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    bridgePoint();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { key: "Enter" });
    });
    expect(agent.send).toHaveBeenCalledExactlyOnceWith("Vad är det jag har markerat?", expect.anything());
  });

  // Tom text släpps bara när standardfrågan når Alina. När hon inte nås ska
  // Enter inte heller göra något (förut gick turen till spärren och ett besked).
  it("släpper inte tom text när Alina inte nås", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast).mockClear();
    const agent = makeAgent({ available: false, configured: true }); sajtagent.value = agent;
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" onSendMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    bridgePoint();
    expect((screen.getByRole("button", { name: "Skicka" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { key: "Enter" });
    });
    expect(agent.send).not.toHaveBeenCalled();
    expect(vi.mocked(toast)).not.toHaveBeenCalled();
  });

  it("Bygg-läget spärrar tom text med en punkt, och knappen ser avstängd ut", async () => {
    const agent = makeAgent(); sajtagent.value = agent;
    const build = vi.fn();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" onSendMessage={build} />);
    fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
    bridgePoint();
    const send = screen.getByRole("button", { name: "Skicka" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.className).toContain("disabled:bg-secondary");
    const textarea = screen.getByRole("textbox", { name: "Skriv en uppdatering" });
    await act(async () => {
      fireEvent.click(send);
      fireEvent.keyDown(textarea, { key: "Enter" });
    });
    expect(agent.send).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  // Spärren står kvar där den har ett skäl (#1937): en bild som laddas upp
  // eller inte kom fram skulle annars tyst saknas i frågan. Se också
  // «does not silently omit a … capture when asking Alina».
  it("spärrar fortfarande en punkt vars bild laddas upp", async () => {
    const agent = makeAgent(); sajtagent.value = agent;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
    act(() => completedCapture("uploading", { element, source: "local" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: "Vad är det här?" } });
    expect(screen.getByTestId("composer-route-hint").textContent).toContain("kan inte skickas med markerade punkter");
    expect(agent.send).not.toHaveBeenCalled();
  });
});

describe("capture uploads belong to the current composer and point instance", () => {
  function uploads() {
    const pending: Array<{ resolve: (response: Response) => void; reject: (error: Error) => void }> = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve, reject) => pending.push({ resolve, reject }))));
    return pending;
  }
  const normal: UploadedFile = { id: "99", url: "https://files.example/normal.png", filename: "normal.png",
    mimeType: "image/png", size: 12, status: "success", isPublicUrl: true };
  function success(id: number) {
    return Response.json({ success: true, media: { id, url: `${CAPTURE_URL}?id=${id}`, mimeType: "image/png", storageType: "blob" } });
  }
  async function settle(pending: ReturnType<typeof uploads>, index: number, outcome: string, id = 42) {
    await act(async () => {
      if (outcome === "network-error") pending[index].reject(new Error("Old upload failed"));
      else pending[index].resolve(outcome === "success" ? success(id) : Response.json({ error: "Old upload failed" }, { status: 500 }));
    });
  }

  it.each(["chat", "project", "A→B→A", "unmount"])("drops late upload success/error after %s while a new capture remains usable", async change => {
    const pending = uploads();
    const view = render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => uploadZone.snapshot?.onFilesChange([normal]));
    act(() => completedCapture("same-id"));
    expect(pending).toHaveLength(1);
    if (change === "unmount") {
      view.unmount();
      await settle(pending, 0, "server-error");
      expect(toast.error).not.toHaveBeenCalled();
      return;
    }
    const next = change === "project" ? { chatId: "chat_1", projectId: "project_2" }
      : { chatId: "chat_2", projectId: "project_1" };
    view.rerender(<ComposerUnderTest {...next} mediaEnabled />);
    if (change === "A→B→A") view.rerender(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    expect(screen.queryByText("Markerade punkter från preview")).toBeNull();
    act(() => completedCapture("same-id", { pointSummary: "Ny markering" }));
    await settle(pending, 0, "success");
    expect(uploadZone.snapshot?.files).toEqual([normal]);
    await settle(pending, 1, "success", 43);
    expect(uploadZone.snapshot?.files?.map(file => file.id)).toEqual(["43", "99"]);
    expect(screen.getByText("Ny markering")).toBeTruthy();
  });

  it.each(["server-error", "network-error"])("ignores a late %s after A→B→A without changing a new pending point", async outcome => {
    const pending = uploads();
    const view = render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => completedCapture("same-id"));
    view.rerender(<ComposerUnderTest chatId="chat_2" projectId="project_2" mediaEnabled />);
    view.rerender(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => completedCapture("same-id", { pointSummary: "Ny markering" }));
    await settle(pending, 0, outcome);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText("Old upload failed")).toBeNull();
    expect(screen.getByText("Laddar upp punktbild...")).toBeTruthy();
    await settle(pending, 1, "success", 43);
    expect(uploadZone.snapshot?.files?.map(file => file.id)).toEqual(["43"]);
  });

  it.each(["success", "server-error", "network-error"])("ignores %s for a removed point and completes the other capture", async outcome => {
    const pending = uploads();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => uploadZone.snapshot?.onFilesChange([normal]));
    act(() => { completedCapture("removed", { xPercent: 10 }); completedCapture("kept", { xPercent: 70 }); });
    const removed = screen.getByTitle("Punkt 2: x 10.0% y 50.0%").parentElement!;
    fireEvent.click(within(removed).getByTitle("Ta bort punkt"));
    await settle(pending, 0, outcome);
    expect(uploadZone.snapshot?.files).toEqual([normal]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByText("Laddar upp punktbild...")).toBeTruthy();
    await settle(pending, 1, "success", 43);
    expect(uploadZone.snapshot?.files?.map(file => file.id)).toEqual(["43", "99"]);
  });

  it.each(["success", "server-error"])("keeps only the replacement when a repeated capture id gets a late %s", async outcome => {
    const pending = uploads();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => completedCapture("same-id"));
    act(() => completedCapture("same-id", { pointSummary: "Ersatt markering", xPercent: 70 }));
    expect(screen.getByText("Ersatt markering")).toBeTruthy();
    await settle(pending, 1, "success", 43);
    await settle(pending, 0, outcome);
    expect(uploadZone.snapshot?.files?.map(file => file.id)).toEqual(["43"]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not resurrect the ninth capture's evicted point and keeps concurrent captures", async () => {
    const pending = uploads();
    render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled />);
    act(() => { for (let index = 0; index < 9; index++) completedCapture(`point-${index}`); });
    expect(screen.getAllByTitle("Ta bort punkt")).toHaveLength(8);
    await settle(pending, 0, "success", 40);
    expect(uploadZone.snapshot?.files).toEqual([]);
    for (let index = 8; index > 0; index--) await settle(pending, index, "success", 40 + index);
    expect(uploadZone.snapshot?.files).toHaveLength(8);
    expect(uploadZone.snapshot?.files?.some(file => file.id === "40")).toBe(false);
  });
});

it("keeps the exact completed capture URL in an ordinary builder send", async () => {
  sajtagent.value = makeAgent();
  const build = vi.fn(async () => ({ status: "started" as const, via: "stream" as const }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, media: { id: 42, url: CAPTURE_URL, mimeType: "image/png", storageType: "blob" } })));
  render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={build} />);
  fireEvent.click(screen.getByRole("radio", { name: "Bygg" }));
  act(() => completedCapture());
  await waitFor(() => expect(uploadZone.snapshot?.files).toHaveLength(1));
  await typeAndSend("Gör den markerade ytan större");
  expect(build).toHaveBeenCalledWith(expect.stringContaining("Gör den markerade ytan större"), expect.objectContaining({
    attachments: [expect.objectContaining({ url: CAPTURE_URL, mimeType: "image/png", purpose: "inspect point x=50.0 y=50.0" })],
  }));
});

it.each(["pending", "failed", "unowned"])("does not silently omit a %s capture when asking Alina", async state => {
  const agent = makeAgent(); sajtagent.value = agent;
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => state === "pending" ? new Promise<Response>(resolve => { release = resolve; }) : Promise.resolve(
    state === "failed" ? Response.json({ error: "Upload failed" }, { status: 500 })
      : Response.json({ success: true, media: { id: "capture-without-media-id", url: CAPTURE_URL, mimeType: "image/png", storageType: "blob" } }),
  )));
  const build = vi.fn();
  render(<ComposerUnderTest chatId="chat_1" projectId="project_1" mediaEnabled onSendMessage={build} />);
  fireEvent.click(screen.getByRole("radio", { name: "Fråga" }));
  act(() => completedCapture());
  await act(async () => {});
  fireEvent.change(screen.getByRole("textbox", { name: "Skriv en uppdatering" }), { target: { value: "Vad visar bilden?" } });
  expect(screen.getByRole("button", { name: "Skicka" }).hasAttribute("disabled")).toBe(true);
  expect(agent.send).not.toHaveBeenCalled();
  expect(build).not.toHaveBeenCalled();
  if (state === "pending") await act(async () => { release(Response.json({ error: "Fixture closed" }, { status: 500 })); });
});
