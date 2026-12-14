// @vitest-environment node
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent } from "@/lib/alina-library/contract";
import type { RunLibraryTurnInput } from "@/lib/alina-library/library-loop.server";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  libraryConfigured: vi.fn(),
  gatewayConfigured: vi.fn(),
  run: vi.fn(),
  studioTools: vi.fn(),
  presentation: vi.fn(),
  sketch: vi.fn(),
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, call: () => Promise<Response>) => call(),
}));
vi.mock("@/lib/config", () => ({ OPENCLAW: { gatewayUrl: "https://gateway.invalid", gatewayToken: "test-signature" } }));
vi.mock("@/lib/alina-library/library-client.server", () => ({
  isLibraryConfigured: mocks.libraryConfigured,
  libraryProblemText: () => "Registerbiblioteket gick inte att nå just nu.",
}));
vi.mock("@/lib/alina-library/library-gateway.server", () => ({ isLibraryGatewayConfigured: mocks.gatewayConfigured }));
vi.mock("@/lib/alina-library/library-loop.server", () => ({ runLibraryTurn: mocks.run }));
vi.mock("@/lib/alina-library/library-facts.server", () => ({ readExistingLibraryItemSource: vi.fn() }));
vi.mock("@/lib/alina-library/providers/studio.server", () => ({
  createStudioToolProvider: () => ({ id: "studio", tools: mocks.studioTools, run: vi.fn() }),
}));
vi.mock("@/lib/alina-library/providers/sajtmaskin.server", () => ({
  createSajtmaskinToolProvider: () => ({ id: "sajtmaskin", tools: vi.fn(), run: vi.fn() }),
}));
vi.mock("@/lib/alina-library/providers/presentation.server", () => ({ createPresentationToolProvider: mocks.presentation }));
vi.mock("@/lib/alina-library/sketch/tools.server", () => ({ createSketchToolProvider: mocks.sketch }));

import { POST } from "./route";

function request(data: unknown = { question: "Vilken FAQ passar?" }, contentType = "application/json") {
  return new NextRequest("https://preview.example/api/admin/alina-library/chat", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: JSON.stringify(data),
  });
}

async function lines(response: Response): Promise<LibraryChatEvent[]> {
  const text = await response.text();
  expect(text.endsWith("\n")).toBe(true);
  return text.trim().split("\n").map((line) => JSON.parse(line) as LibraryChatEvent);
}

const usage = { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 1, completionTokens: 1, ms: 1 } as const;

beforeEach(() => {
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "admin-1", name: "Eva" } });
  mocks.libraryConfigured.mockReturnValue(true);
  mocks.gatewayConfigured.mockReturnValue(true);
  mocks.studioTools.mockResolvedValue([]);
  mocks.presentation.mockImplementation(() => ({ id: "presentation", tools: vi.fn(), run: vi.fn() }));
  mocks.sketch.mockReturnValue(null);
  mocks.run.mockImplementation(async (input: RunLibraryTurnInput) => {
    input.emit({ type: "round", round: 1 });
    input.emit({ type: "answer", text: "Här är tre förslag." });
    input.emit({ type: "done", usage });
    input.emit({ type: "answer", text: "efter done" });
    return { ok: true, usage };
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("registerlabbets chatt", () => {
  it.each([401, 403])("släpper inte igenom den som inte är admin (%s)", async (status) => {
    mocks.admin.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status }) });
    expect((await POST(request())).status).toBe(status);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("kräver JSON och en giltig fråga", async () => {
    expect((await POST(request({ question: "x" }, "text/plain"))).status).toBe(415);
    for (const data of [{ question: "  " }, { question: "Hej", extra: 1 }, { question: "Hej", lane: "turbo" }, {}]) {
      expect((await POST(request(data))).status).toBe(400);
    }
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("säger att labbet inte är inställt utan att nämna infrastrukturen", async () => {
    mocks.libraryConfigured.mockReturnValue(false);
    const response = await POST(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({ error: "Registerlabbet är inte inställt i den här miljön." });
    mocks.libraryConfigured.mockReturnValue(true);
    mocks.gatewayConfigured.mockReturnValue(false);
    expect((await POST(request())).status).toBe(503);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("svarar 503 när biblioteket inte går att nå", async () => {
    mocks.studioTools.mockRejectedValue(new Error("down"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Registerbiblioteket gick inte att nå just nu." });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("nekar en biljett som inte går att verifiera", async () => {
    const response = await POST(request({ question: "Hej", session: "not-a-ticket" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Starta ett nytt samtal." });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("strömmar NDJSON: session först, done sist och inget efter done", async () => {
    const response = await POST(request({ question: "Vilken FAQ passar?", project: "Tandläkare" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const events = await lines(response);
    expect(events.map((event) => event.type)).toEqual(["session", "round", "answer", "done"]);

    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input).toMatchObject({
      question: "Vilken FAQ passar?",
      project: "Tandläkare",
      lane: "fast",
      isNewSession: true,
      userName: "Eva",
      userId: "admin-1",
      sketchTools: false,
    });
    expect(input.sessionUser).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(input.providers.map((provider) => provider.id)).toEqual(["studio", "sajtmaskin", "presentation"]);
    const withoutSketch = mocks.presentation.mock.calls[0][0] as { sketchRevision: () => number | null };
    expect(withoutSketch.sketchRevision()).toBeNull();

    // The ticket continues the same conversation, without a new system prompt.
    const session = events[0].type === "session" ? events[0].session : "";
    await lines(await POST(request({ question: "Och priser?", session, lane: "strong" })));
    const next = mocks.run.mock.calls[1][0] as RunLibraryTurnInput;
    expect(next).toMatchObject({ isNewSession: false, lane: "strong", sessionUser: input.sessionUser });
  });

  it("avslutar alltid med ett fel när turen slutar utan slutsignal", async () => {
    mocks.run.mockImplementationOnce(async (input: RunLibraryTurnInput) => {
      input.emit({ type: "round", round: 1 });
      throw new Error("unexpected");
    });
    const events = await lines(await POST(request()));
    expect(events.map((event) => event.type)).toEqual(["session", "round", "error"]);
    expect(events.at(-1)).toEqual({ type: "error", message: "Alina kunde inte svara just nu. Försök igen." });
  });

  it("tar med skissverktygen och skissens revision när en skiss skickas", async () => {
    const sketch = { revision: 3, name: "Tandläkaren", routes: [], parts: [] };
    let current = { ...sketch };
    mocks.sketch.mockReturnValue({ id: "sketch", tools: vi.fn(), run: vi.fn(), current: () => current });
    await lines(await POST(request({ question: "Lägg till en FAQ.", sketch })));
    expect(mocks.sketch).toHaveBeenCalledWith(sketch, { readSource: expect.any(Function) });
    // The directive carries the sketch's revision as it stands when it is written, not as it was sent.
    const withSketch = mocks.presentation.mock.calls[0][0] as { sketchRevision: () => number | null };
    expect(withSketch.sketchRevision()).toBe(3);
    current = { ...sketch, revision: 5 };
    expect(withSketch.sketchRevision()).toBe(5);
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input.providers.map((provider) => provider.id)).toEqual(["studio", "sajtmaskin", "presentation", "sketch"]);
    expect(input.sketchTools).toBe(true);
  });

  it("stämplar varje skissändring med underlagets revision från frågetillfället", async () => {
    const sketch = { revision: 3, name: "Tandläkaren", routes: [], parts: [] };
    mocks.sketch.mockReturnValue({ id: "sketch", tools: vi.fn(), run: vi.fn(), current: () => sketch });
    mocks.run.mockImplementation(async (input: RunLibraryTurnInput) => {
      input.emit({ type: "sketch", sketch: sketch as never, label: "Lade till FAQ" });
      input.emit({ type: "sketch", sketch: sketch as never, label: "Flyttade FAQ" });
      input.emit({ type: "done", usage });
      return { ok: true, usage };
    });
    const withBase = await lines(await POST(request({ question: "Lägg till en FAQ.", sketch, baseRevision: 4 })));
    expect(withBase.filter((event) => event.type === "sketch").map((event) => event.type === "sketch" && event.baseRevision))
      .toEqual([4, 4]);
    const withoutBase = await lines(await POST(request({ question: "Lägg till en FAQ.", sketch })));
    expect(withoutBase.find((event) => event.type === "sketch")).toMatchObject({ baseRevision: null });
    for (const baseRevision of [0, 1.5, "4"]) {
      expect((await POST(request({ question: "Hej", baseRevision }))).status).toBe(400);
    }
  });
});
