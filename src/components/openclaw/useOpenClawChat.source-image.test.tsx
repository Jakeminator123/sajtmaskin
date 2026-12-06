// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { useOpenClawChat } from "./useOpenClawChat";

const saved = { url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg" };
const source = {
  url: "https://www.dg97.se/",
  passage: "",
  image: { url: "https://www.dg97.se/logga.jpg", alt: "DG97 - Kontorshotell", saved },
};

function answer(content: string): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>, call: number) {
  return JSON.parse(String(fetchMock.mock.calls[call][1].body)) as {
    readTask?: unknown; carriedSourceImages?: unknown; messages: Array<{ role: string; content: string }>;
  };
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  act(() => useOpenClawStore.setState({ messages: [], isStreaming: false, carriedSourceImages: [], campaignScript: null }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useOpenClawStore.setState({ messages: [], isStreaming: false, carriedSourceImages: [] }));
});

it("keeps a picture saved from a read page after the read turn and tells the agent it follows the next build", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(answer("Det är DG97:s logga. Vill du att jag lägger in den?"))
    .mockResolvedValueOnce(answer("Jag lägger in den i sidhuvudet."));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useOpenClawChat());

  await act(async () => {
    await result.current.send("använd den här loggan", { restrictBuild: true, readTask: { source } });
  });
  // The read turn itself carries the selection, not a note about a later build.
  expect(sentBody(fetchMock, 0).readTask).toEqual({ source });
  expect(sentBody(fetchMock, 0)).not.toHaveProperty("carriedSourceImages");
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([{
    ...saved, pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", alt: "DG97 - Kontorshotell",
  }]);

  await act(async () => { await result.current.send("ja"); });
  // Its own field: the customer's words reach every rule that reads them as typed.
  expect(sentBody(fetchMock, 1).carriedSourceImages).toEqual([{ url: saved.url, fromPage: "https://www.dg97.se/" }]);
  expect(sentBody(fetchMock, 1).messages.at(-1)?.content).toBe("ja");
});

it("carries nothing from a read turn whose picture was only described", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(answer("Sidan visar en logga."));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useOpenClawChat());

  await act(async () => {
    await result.current.send("vad visar källan?", {
      restrictBuild: true,
      readTask: { source: { ...source, image: { url: source.image.url, alt: source.image.alt } } },
    });
  });
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]);
});

it("does not carry a picture when the read turn was never received", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ error: "Källan gick inte att läsa just nu." }, { status: 502 }));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useOpenClawChat());

  await act(async () => {
    await result.current.send("använd den här loggan", { restrictBuild: true, readTask: { source } });
  });
  expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]);
});
