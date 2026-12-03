import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenClawStore, type OpenClawMessage } from "./openclaw-store";
import {
  AGENT_MESSAGES_MAX_PER_POST,
  AGENT_MESSAGE_MAX_CONTENT_CHARS,
  bindStudioWelcomeHistory,
  studioFirstBuildBrief,
  hydrateAgentHistory,
  persistAgentMessages,
  resetAgentHistoryForTests,
} from "./agent-history";

const fetchMock = vi.fn();

function message(id: string, content = id): OpenClawMessage {
  return { id, role: "assistant", content, timestamp: 1, kind: "chat" };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  resetAgentHistoryForTests();
  useOpenClawStore.setState({ messages: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("studions första konversation", () => {
  function start() {
    useOpenClawStore.setState({ scopeKey: "/builder::builder", messages: [
      { ...message("q", "Hur skulle en sajt för mitt kafé se ut?"), role: "user", allowBuild: false },
      { ...message("a", "Jag föreslår en meny med dagens kaffe."), delivery: "complete", consentAtSend: true },
      { ...message("draft", "Pågående svar"), delivery: "streaming" },
      { ...message("technical", "Byggstatus"), kind: "internal" },
    ] });
    fetchMock.mockImplementation(async (_url, init) => Response.json(init ? { persisted: true } : { messages: [] }));
    bindStudioWelcomeHistory("created-chat");
  }

  it("visar välkomstsamtalet före första byggmeddelandet i just den nya chatten", async () => {
    start();
    const posted = JSON.parse(fetchMock.mock.calls[0][1].body).messages;
    expect(posted.map((item: { id: string }) => item.id)).toEqual(["q", "a"]);
    useOpenClawStore.getState().setScope("/builder::builder::created-chat");
    await hydrateAgentHistory("created-chat", () => true);
    const messages = useOpenClawStore.getState().messages;
    expect(messages.map((item) => item.id)).toEqual(["q", "a"]);
    expect(messages.every((item) => item.hydrated && item.anchorBuilderMessageIndex === 0 && !item.consentAtSend && !item.allowBuild)).toBe(true);
  });

  it("överför inte välkomstsamtalet när en annan sajt öppnas", async () => {
    start();
    useOpenClawStore.getState().setScope("/builder::builder::another-chat");
    await hydrateAgentHistory("another-chat", () => true);
    expect(useOpenClawStore.getState().messages).toEqual([]);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url)).toEqual([
      expect.stringContaining("/created-chat/agent-messages"),
    ]);
  });
  it("binder Bygg den till synlig projektidé och skiljer en fristående ny beställning", () => {
    start();
    expect(studioFirstBuildBrief("Bygg den")).toContain("Hur skulle en sajt för mitt kafé se ut?");
    expect(studioFirstBuildBrief("Bygg den")).toContain("Jag föreslår en meny med dagens kaffe.");
    expect(studioFirstBuildBrief("Bygg den, tack!")).toContain("Jag föreslår en meny med dagens kaffe.");
    expect(studioFirstBuildBrief("Kan du bygga den nu?")).toContain("Hur skulle en sajt för mitt kafé se ut?");
    expect(studioFirstBuildBrief("Bygg den enligt vår diskussion")).toContain("Hur skulle en sajt för mitt kafé se ut?");
    expect(studioFirstBuildBrief("Bygg den med en bokningssida")).toContain("Jag föreslår en meny med dagens kaffe.");
    expect(studioFirstBuildBrief("Bygg en bokningsportal enligt vår diskussion")).toContain("Hur skulle en sajt för mitt kafé se ut?");
    expect(studioFirstBuildBrief("Bygg den")).not.toContain("Byggstatus");
    expect(studioFirstBuildBrief("Skapa en ny restaurangsajt")).toBe("Skapa en ny restaurangsajt");
    expect(studioFirstBuildBrief("Bygg den nya restaurangsajten enligt WCAG")).toBe("Bygg den nya restaurangsajten enligt WCAG");
    useOpenClawStore.getState().setScope("/builder::builder::another-chat");
    expect(studioFirstBuildBrief("Bygg den")).toBeNull();
  });
  it("kräver en projektidé även om användaren redan sagt bygg den i frågeläget", () => {
    useOpenClawStore.setState({ scopeKey: "/builder::builder", messages: [
      { ...message("hello", "Hur är läget?"), role: "user" },
      { ...message("order", "Bygg den!"), role: "user" },
      { ...message("answer", "Vad vill du bygga?"), delivery: "complete" },
    ] });
    expect(studioFirstBuildBrief("Bygg den nu")).toBeNull();
  });
  it("försöker spara välkomsten igen med nästa tur och återläser den efter omladdning", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    start();
    await vi.waitFor(() => expect(fetchMock.mock.calls).toHaveLength(1));
    useOpenClawStore.getState().setScope("/builder::builder::created-chat");
    await hydrateAgentHistory("created-chat", () => true);
    const local = useOpenClawStore.getState().messages;
    expect(local.every((item) => item.hydrated)).toBe(true);
    expect(await persistAgentMessages("created-chat", [...local, message("next")])).toBe(true);
    const rows = JSON.parse(fetchMock.mock.calls.at(-1)![1].body).messages;
    expect(rows.map((row: { id: string }) => row.id)).toEqual(["q", "a", "next"]);
    useOpenClawStore.setState({ messages: [] });
    fetchMock.mockResolvedValueOnce(Response.json({ messages: rows.map((row: { timestamp: number }) => ({ ...row, createdAt: new Date(row.timestamp).toISOString() })) }));
    await hydrateAgentHistory("created-chat", () => true);
    expect(useOpenClawStore.getState().messages.map((row) => row.id)).toEqual(["q", "a", "next"]);
  });
});

describe("persistAgentMessages", () => {
  it("round-trips a propose_components reply as text and drops a legacy registry receipt on hydrate", async () => {
    const id = "proposal-reply";
    const action = { type: "propose_components", need: "Två sätt att visa menyn", section: "Meny", route: "/" };
    const content = `Jag tar fram två menyblock.\n<openclaw-action>\n${JSON.stringify(action)}\n</openclaw-action>`;
    fetchMock.mockResolvedValueOnce(Response.json({ persisted: true }));
    expect(await persistAgentMessages("chat_1", [{ ...message(id, content), delivery: "complete" }])).toBe(true);
    const [row] = JSON.parse(fetchMock.mock.calls[0][1].body).messages;
    expect(row.content).toBe(content);
    expect(row.meta).not.toHaveProperty("verifiedRegistryChoices");

    const legacyReceipt = {
      itemIds: ["@sajtmaskin/restaurant-menu-list"], versionId: "v1", filesRevision: null,
      bodyDigest: "a".repeat(64), signature: "b".repeat(64),
    };
    fetchMock.mockResolvedValueOnce(Response.json({ messages: [{
      ...row, meta: { ...row.meta, verifiedRegistryChoices: legacyReceipt }, createdAt: new Date(1).toISOString(),
    }] }));
    await hydrateAgentHistory("chat_1", () => true);
    const [hydrated] = useOpenClawStore.getState().messages;
    expect(hydrated).toEqual(expect.objectContaining({ id, content, hydrated: true }));
    expect(Object.hasOwn(hydrated, "verifiedRegistryChoices")).toBe(false);
  });

  it("räknar bara ett uttryckligt persisted:true som kvitto och släpper raderna annars", async () => {
    // Fail-soft-routen svarar 200 även när DB-skrivningen inte gick igenom.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ persisted: false, count: 1 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", [message("a1")])).toBe(false);

    // Samma rad ska skickas igen vid nästa försök — och då lyckas.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ persisted: true, count: 1 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", [message("a1")])).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Kvitterad rad skickas inte en tredje gång.
    expect(await persistAgentMessages("chat_1", [message("a1")])).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("tar med släppta rader när anroparen lämnar hela storen nästa tur", async () => {
    const store: OpenClawMessage[] = [message("u1"), message("a1")];
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ persisted: false, count: 2 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", store)).toBe(false);

    // Nästa tur: storen har växt, och de två gamla raderna följer med igen.
    store.push(message("u2"), message("a2"));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ persisted: true, count: 4 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", store)).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      messages: Array<{ id: string }>;
    };
    expect(body.messages.map((row) => row.id)).toEqual(["u1", "a1", "u2", "a2"]);
  });

  it("delar upp i routens batchstorlek, hoppar över hydrerade rader och klipper för långt innehåll", async () => {
    const rows: OpenClawMessage[] = [];
    for (let i = 0; i < AGENT_MESSAGES_MAX_PER_POST + 5; i += 1) rows.push(message(`m${i}`));
    rows.push({ ...message("hydrated"), hydrated: true });
    rows.push(message("long", "x".repeat(AGENT_MESSAGE_MAX_CONTENT_CHARS + 50)));
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ persisted: true, count: 1 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", rows)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map(
      (call) =>
        JSON.parse(String(call[1]?.body)) as {
          messages: Array<{ id: string; content: string }>;
        },
    );
    expect(bodies[0].messages).toHaveLength(AGENT_MESSAGES_MAX_PER_POST);
    expect(bodies[1].messages.map((row) => row.id)).toEqual([
      "m20",
      "m21",
      "m22",
      "m23",
      "m24",
      "long",
    ]);
    const long = bodies[1].messages.find((row) => row.id === "long");
    expect(long?.content.length).toBe(AGENT_MESSAGE_MAX_CONTENT_CHARS);
    expect(long?.content.endsWith("…")).toBe(true);
  });

  it("hoppar över tomma platshållare och släpper raderna vid HTTP-fel", async () => {
    expect(await persistAgentMessages("chat_1", [message("empty", "   ")])).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    expect(await persistAgentMessages("chat_1", [message("b1")])).toBe(false);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ persisted: true, count: 1 }), { status: 200 }),
    );
    expect(await persistAgentMessages("chat_1", [message("b1")])).toBe(true);
  });
});

describe("hydrateAgentHistory", () => {
  it("fyller storen med hydrerade rader bara om chatten fortfarande är aktuell", async () => {
    // Ny Response per anrop — en body kan bara läsas en gång.
    fetchMock.mockImplementation(
      async () =>
        new Response(
        JSON.stringify({
          messages: [
            {
              id: "h1",
              role: "user",
              kind: "chat",
              content: "Hej",
              createdAt: "2026-10-21T10:00:00.000Z",
              meta: { anchorBuilderMessageId: "assistant-1", anchorBuilderMessageIndex: 2 },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    expect(await hydrateAgentHistory("chat_1", () => false)).toBe(0);
    expect(useOpenClawStore.getState().messages).toEqual([]);

    expect(await hydrateAgentHistory("chat_1", () => true)).toBe(1);
    const [row] = useOpenClawStore.getState().messages;
    expect(row).toMatchObject({
      id: "h1",
      hydrated: true,
      anchorBuilderMessageId: "assistant-1",
      anchorBuilderMessageIndex: 2,
    });
  });
});
