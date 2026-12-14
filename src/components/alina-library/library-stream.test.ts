import { describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent, LibraryChatRequest } from "@/lib/alina-library/contract";
import {
  createLibraryTransport,
  LibraryStreamError,
  parseLibraryEventLine,
  readErrorMessage,
  readLibraryEvents,
  streamLibraryChat,
} from "./library-stream";

const encoder = new TextEncoder();

/** A byte stream that delivers exactly these chunks. */
function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function collect(stream: AsyncIterable<LibraryChatEvent>): Promise<LibraryChatEvent[]> {
  const out: LibraryChatEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

const line = (event: LibraryChatEvent) => `${JSON.stringify(event)}\n`;

describe("parseLibraryEventLine", () => {
  it("reads a known event and ignores blank, broken and unknown lines", () => {
    expect(parseLibraryEventLine('{"type":"round","round":2}')).toEqual({ type: "round", round: 2 });
    expect(parseLibraryEventLine("   ")).toBeNull();
    expect(parseLibraryEventLine("{not json")).toBeNull();
    expect(parseLibraryEventLine('{"type":"telemetry"}')).toBeNull();
    expect(parseLibraryEventLine("[1,2]")).toBeNull();
    expect(parseLibraryEventLine('"done"')).toBeNull();
  });
});

describe("readLibraryEvents", () => {
  it("joins a line split across chunks, also inside a multi-byte character", async () => {
    const answer = line({ type: "answer", text: "Här är två förslag." });
    const bytes = encoder.encode(answer);
    // Split inside "ä" (two bytes in UTF-8).
    const cut = encoder.encode('{"type":"answer","text":"H').length + 1;
    const events = await collect(
      readLibraryEvents(
        streamOf([
          line({ type: "session", session: "s1" }).slice(0, 10),
          line({ type: "session", session: "s1" }).slice(10),
          bytes.slice(0, cut),
          bytes.slice(cut),
        ]),
      ),
    );
    expect(events).toEqual([
      { type: "session", session: "s1" },
      { type: "answer", text: "Här är två förslag." },
    ]);
  });

  it("reads several events in one chunk and a trailing line without newline", async () => {
    const done = JSON.stringify({
      type: "done",
      usage: { lane: "balanced", rounds: 2, toolCalls: 3, promptTokens: 10, completionTokens: 5, ms: 900 },
    });
    const events = await collect(
      readLibraryEvents(streamOf([`${line({ type: "round", round: 1 })}\n${line({ type: "round", round: 2 })}`, done])),
    );
    expect(events.map((e) => e.type)).toEqual(["round", "round", "done"]);
  });

  it("skips garbage between events instead of failing", async () => {
    const events = await collect(
      readLibraryEvents(streamOf([line({ type: "round", round: 1 }), "oops\n", '{"type":"nope"}\n', line({ type: "error", message: "Stopp" })])),
    );
    expect(events).toEqual([
      { type: "round", round: 1 },
      { type: "error", message: "Stopp" },
    ]);
  });

  it("cancels the body when the consumer stops early", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(line({ type: "round", round: 1 })));
      },
      cancel,
    });
    for await (const event of readLibraryEvents(body)) {
      expect(event.type).toBe("round");
      break;
    }
    expect(cancel).toHaveBeenCalled();
  });
});

describe("readErrorMessage", () => {
  it("prefers the JSON error, then short plain text, then a fallback", async () => {
    expect(await readErrorMessage(new Response(JSON.stringify({ error: "Biblioteket svarar inte." }), { status: 502 }))).toBe(
      "Biblioteket svarar inte.",
    );
    expect(await readErrorMessage(new Response("För många frågor", { status: 429 }))).toBe("För många frågor");
    expect(await readErrorMessage(new Response("<html>boom</html>", { status: 500 }))).toBe(
      "Servern svarade med fel (500).",
    );
    expect(await readErrorMessage(new Response("", { status: 403 }))).toBe("Du behöver vara inloggad som admin.");
  });

  it("says why a conversation ticket was refused (409), and asks for an admin login on 401 and 403 whatever the body says", async () => {
    expect(await readErrorMessage(new Response(JSON.stringify({ error: "Starta ett nytt samtal." }), { status: 409 }))).toBe(
      "Starta ett nytt samtal.",
    );
    for (const status of [401, 403]) {
      for (const body of [JSON.stringify({ error: "Forbidden" }), JSON.stringify({ error: "origin_not_allowed" }), "Nej"]) {
        expect(await readErrorMessage(new Response(body, { status }))).toBe("Du behöver vara inloggad som admin.");
      }
    }
  });
});

describe("session events", () => {
  it("passes a null session through: the conversation cannot be continued", () => {
    expect(parseLibraryEventLine('{"type":"session","session":null}')).toEqual({ type: "session", session: null });
  });
});

describe("streamLibraryChat", () => {
  const request: LibraryChatRequest = { question: "Hitta en hero", lane: "fast", session: "s1" };

  it("posts the question as JSON and yields the events", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(streamOf([line({ type: "session", session: "s2" }), line({ type: "answer", text: "Klart" })]), {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      }),
    );
    const events = await collect(
      streamLibraryChat(request, new AbortController().signal, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    );
    expect(events.map((e) => e.type)).toEqual(["session", "answer"]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/admin/alina-library/chat");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(request);
  });

  it("posts to the endpoint it is given, with its own text for a missing login (L5c PR N)", async () => {
    const fetchImpl = vi.fn(async () => new Response(streamOf([line({ type: "answer", text: "Hej" })]), { status: 200 }));
    const transport = createLibraryTransport({
      endpoint: "/api/projects/p1/preparation/alina",
      authMessage: "Logga in för att fråga Alina.",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect((await collect(transport({ question: "Hej" }, new AbortController().signal))).map((e) => e.type)).toEqual(["answer"]);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("/api/projects/p1/preparation/alina");

    fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ error: "Forbidden" }), { status: 401 }));
    await expect(collect(transport({ question: "Hej" }, new AbortController().signal))).rejects.toMatchObject({
      message: "Logga in för att fråga Alina.",
      status: 401,
    });
  });

  it("throws the server's error text on a non-2xx answer", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "Frågan är för lång." }), { status: 400 }));
    const run = collect(
      streamLibraryChat(request, new AbortController().signal, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    );
    await expect(run).rejects.toBeInstanceOf(LibraryStreamError);
    await expect(
      collect(streamLibraryChat(request, new AbortController().signal, { fetchImpl: fetchImpl as unknown as typeof fetch })),
    ).rejects.toMatchObject({ message: "Frågan är för lång.", status: 400 });
  });
});
