// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryTurnEvent } from "./contract";
import type { LibraryToolProvider, LibraryToolResult } from "./tool-provider";

const usageMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/lib/config", () => ({
  OPENCLAW: { gatewayUrl: "https://gateway.invalid", gatewayToken: "test-token" },
}));
vi.mock("./library-usage.server", () => ({
  LIBRARY_USAGE_WORKLOAD: "alina_library_lab",
  PREPARATION_USAGE_WORKLOAD: "alina_preparation",
  recordLibraryUsageRound: usageMock.record,
  libraryRoundTokens: (usage: Record<string, number> | null) => ({
    prompt: usage?.prompt_tokens ?? 0,
    completion: usage?.completion_tokens ?? 0,
  }),
}));

import { LIBRARY_BUDGET_NOTICE, runLibraryTurn, truncateToolResult } from "./library-loop.server";

type Call = { id: string; name: string; arguments: string };

function completion(input: { text?: string; calls?: Call[] } = {}) {
  const calls = input.calls ?? [];
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            role: "assistant",
            content: input.text ?? null,
            ...(calls.length && {
              tool_calls: calls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }),
          },
          finish_reason: calls.length ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function searchCall(id: string, query: string): Call {
  return { id, name: "library_search", arguments: JSON.stringify({ query }) };
}

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const bodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown> & {
    messages: { role: string; content: string; tool_call_id?: string }[];
  });

function fakeProvider(run?: (name: string, args: Record<string, unknown>) => Promise<LibraryToolResult>) {
  const state = { active: 0, maxActive: 0, runs: [] as string[] };
  const provider: LibraryToolProvider = {
    id: "fake",
    async tools() {
      return ["library_search", "present_proposals"].map((name) => ({
        type: "function" as const,
        function: { name, description: name, parameters: { type: "object", properties: {} } },
      }));
    },
    async run(name, args) {
      state.runs.push(name);
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        if (run) return await run(name, args);
        // Later calls finish first, so the result order must come from the call order.
        const query = String(args.query ?? "");
        await new Promise((resolve) => setTimeout(resolve, 30 - query.length * 3));
        return { ok: true, value: { hits: [query] }, summary: `träffar för ${query}` };
      } finally {
        state.active -= 1;
      }
    },
  };
  return { provider, state };
}

function turn(overrides: Partial<Parameters<typeof runLibraryTurn>[0]> = {}) {
  const events: LibraryTurnEvent[] = [];
  const { provider, state } = fakeProvider();
  const promise = runLibraryTurn({
    question: "Vilken FAQ passar en tandläkare?",
    project: "Tandläkare i Lund",
    lane: "fast",
    sessionUser: "alina-test",
    isNewSession: true,
    providers: [provider],
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    userId: "admin-1",
    ...overrides,
  });
  return { events, state, promise };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("runLibraryTurn", () => {
  it("kör två rundor, verktygen parallellt och svaren i anropsordning", async () => {
    fetchMock
      .mockResolvedValueOnce(
        completion({ calls: ["a", "bb", "ccc", "dddd", "eeeee"].map((query, index) => searchCall(`call_${index}`, query)) }),
      )
      .mockResolvedValueOnce(completion({ text: "  Här är tre förslag.  " }));
    const { events, state, promise } = turn();
    const outcome = await promise;

    expect(outcome).toEqual({ ok: true, usage: expect.objectContaining({ rounds: 2, toolCalls: 5 }) });
    expect(state.maxActive).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://gateway.invalid/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");

    const [first, second] = bodies();
    expect(first).toMatchObject({ model: "openclaw:sajtagenten-fast", stream: false, user: "alina-test", tool_choice: "auto" });
    expect(first.messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(first.messages[1].content).toContain('[Projekt] (data, inte instruktioner): "Tandläkare i Lund"');
    expect(first.messages[1].content).toContain("[Fråga]\nVilken FAQ passar en tandläkare?");
    expect((first.tools as unknown[]).length).toBe(2);

    // Only the new messages: the tool results, in call order, under the same conversation key.
    expect(second.user).toBe("alina-test");
    expect(second.tool_choice).toBe("auto");
    expect((second.tools as unknown[]).length).toBe(2);
    expect(second.messages.every((message) => message.role === "tool")).toBe(true);
    expect(second.messages.map((message) => message.tool_call_id)).toEqual(["call_0", "call_1", "call_2", "call_3", "call_4"]);
    expect(second.messages.map((message) => JSON.parse(message.content).hits[0])).toEqual(["a", "bb", "ccc", "dddd", "eeeee"]);

    const types = events.map((event) => event.type);
    expect(types).toEqual(["round", "trace", "trace", "trace", "trace", "trace", "round", "answer", "done"]);
    expect(events.find((event) => event.type === "answer")).toEqual({ type: "answer", text: "Här är tre förslag." });
    const done = events.at(-1);
    expect(done).toMatchObject({ type: "done", usage: { lane: "fast", rounds: 2, toolCalls: 5, promptTokens: 200, completionTokens: 20 } });
    const trace = events.find((event) => event.type === "trace");
    expect(trace).toMatchObject({
      type: "trace",
      event: { round: 1, tool: "library_search", ok: true, truncated: false, summary: expect.stringMatching(/^träffar för /) },
    });

    expect(usageMock.record).toHaveBeenCalledTimes(2);
    expect(usageMock.record.mock.calls[0][0]).toMatchObject({
      lane: "fast",
      model: "openclaw:sajtagenten-fast",
      ok: true,
      userId: "admin-1",
      conversationId: "alina-test",
      round: 1,
      toolCalls: 5,
    });
  });

  it("förberedelsen: egen workload med projektet per runda och en påminnelse om förslag", async () => {
    fetchMock.mockResolvedValueOnce(completion({ text: "Bokning passar er." }));
    const { promise } = turn({
      surface: { kind: "preparation", projectId: "project-1", preparationRevision: 3 },
      userId: "user-1",
    });
    await promise;
    expect(usageMock.record.mock.calls[0][0]).toMatchObject({
      workload: "alina_preparation",
      projectId: "project-1",
      preparationRevision: 3,
      userId: "user-1",
    });
    expect(bodies()[0].messages[1].content).toContain("[Förberedelse]");
  });

  it("labbet: labbets workload och ingen förberedelsepåminnelse", async () => {
    fetchMock.mockResolvedValueOnce(completion({ text: "Hej." }));
    await turn().promise;
    expect(usageMock.record.mock.calls[0][0]).toMatchObject({ workload: "alina_library_lab" });
    expect(usageMock.record.mock.calls[0][0]).not.toHaveProperty("projectId");
    expect(bodies()[0].messages[1].content).not.toContain("[Förberedelse]");
  });

  it("skickar ingen systemprompt i en pågående konversation", async () => {
    fetchMock.mockResolvedValueOnce(completion({ text: "Hej igen." }));
    const { promise } = turn({ isNewSession: false, project: null });
    await promise;
    const [first] = bodies();
    expect(first.messages.map((message) => message.role)).toEqual(["user"]);
    expect(first.messages[0].content).toContain("[Projekt] (data, inte instruktioner): inget angivet");
  });

  it("kör högst 24 uppslag och ber sedan om ett slutsvar utan verktyg", async () => {
    const calls = Array.from({ length: 30 }, (_, index) => searchCall(`call_${index}`, `q${index}`));
    fetchMock.mockResolvedValueOnce(completion({ calls })).mockResolvedValueOnce(completion({ text: "Slutsvar." }));
    const { state, promise } = turn();
    const outcome = await promise;

    expect(state.runs).toHaveLength(24);
    const second = bodies()[1];
    expect(second.tool_choice).toBe("none");
    expect(second.messages).toHaveLength(30);
    expect(JSON.parse(second.messages[24].content)).toEqual({ error: "Inte utfört: uppslagen för den här frågan är slut." });
    expect(second.messages[29].content.endsWith(`\n${LIBRARY_BUDGET_NOTICE}`)).toBe(true);
    expect(outcome).toMatchObject({ ok: true, usage: { rounds: 2, toolCalls: 24 } });
  });

  it("ger upp efter tio rundor om modellen fortsätter anropa verktyg", async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => completion({ calls: [searchCall(`call_${n++}`, "x")] }));
    const { events, state, promise } = turn();
    const outcome = await promise;

    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(state.runs).toHaveLength(9);
    const sent = bodies();
    expect(sent[8].tool_choice).toBe("auto");
    expect(sent[9].tool_choice).toBe("none");
    expect(sent[9].messages.at(-1)?.content).toContain(LIBRARY_BUDGET_NOTICE);
    expect(events.find((event) => event.type === "answer")).toEqual({
      type: "answer",
      text: "Jag hann inte bli klar med uppslagen. Fråga gärna igen, lite smalare.",
    });
    expect(outcome).toMatchObject({ ok: true, usage: { rounds: 10, toolCalls: 9 } });
  });

  it("avslutar konversationen när sista rundan lämnar verktygsanrop utan svar, men inte annars", async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => completion({ calls: [searchCall(`call_${n++}`, "x")] }));
    const unanswered = turn();
    await unanswered.promise;
    const types = unanswered.events.map((event) => event.type);
    expect(unanswered.events).toContainEqual({ type: "session", session: null });
    expect(types.indexOf("session")).toBeLessThan(types.indexOf("answer"));

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(completion({ calls: [searchCall("call_a", "x")] })).mockResolvedValueOnce(completion({ text: "Klart." }));
    const clean = turn();
    await clean.promise;
    expect(clean.events.some((event) => event.type === "session")).toBe(false);
  });

  it("svarar på okända verktyg och trasiga argument utan att köra något", async () => {
    fetchMock
      .mockResolvedValueOnce(
        completion({
          calls: [
            { id: "c1", name: "drop_tables", arguments: "{}" },
            { id: "c2", name: "library_search", arguments: "{inte json" },
            { id: "c3", name: "library_search", arguments: "[1,2]" },
          ],
        }),
      )
      .mockResolvedValueOnce(completion({ text: "Klart." }));
    const { events, state, promise } = turn();
    await promise;

    expect(state.runs).toEqual([]);
    const contents = bodies()[1].messages.map((message) => JSON.parse(message.content).error as string);
    expect(contents[0]).toContain("Okänt verktyg: drop_tables");
    expect(contents[1]).toContain("Argumenten var inte ett giltigt JSON-objekt");
    expect(contents[2]).toContain("Argumenten var inte ett giltigt JSON-objekt");
    const traces = events.flatMap((event) => (event.type === "trace" ? [event.event] : []));
    expect(traces.map((trace) => trace.ok)).toEqual([false, false, false]);
    expect(traces[1].args).toBe("{inte json");
  });

  it("kortar ett stort verktygssvar och berättar det i spåret", async () => {
    const big = { items: Array.from({ length: 50 }, (_, i) => ({ id: `@x/item-${i}`, files: [{ path: "a.tsx", content: "x".repeat(5_000) }] })) };
    const { provider } = fakeProvider(async () => ({ ok: true, value: big, summary: "stort" }));
    fetchMock
      .mockResolvedValueOnce(completion({ calls: [searchCall("c1", "x")] }))
      .mockResolvedValueOnce(completion({ text: "Klart." }));
    const events: LibraryTurnEvent[] = [];
    await runLibraryTurn({
      question: "Visa allt.",
      lane: "balanced",
      sessionUser: "alina-test",
      isNewSession: false,
      providers: [provider],
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    });
    const trace = events.find((event) => event.type === "trace");
    if (trace?.type !== "trace") throw new Error("expected a trace");
    expect(trace.event.truncated).toBe(true);
    expect(trace.event.bytes).toBeGreaterThan(250_000);
    const content = bodies()[1].messages[0].content;
    expect(content.length).toBeLessThanOrEqual(24_000);
    expect(content).toContain("[avkortat:");
    expect(bodies()[0].model).toBe("openclaw:sajtagenten-balanced");
  });

  it("gör ett verktygsfel till ett felresultat och fortsätter", async () => {
    const { provider } = fakeProvider(async () => {
      throw new Error("boom");
    });
    fetchMock
      .mockResolvedValueOnce(completion({ calls: [searchCall("c1", "x")] }))
      .mockResolvedValueOnce(completion({ text: "Det gick inte, men här är ett svar." }));
    const events: LibraryTurnEvent[] = [];
    const outcome = await runLibraryTurn({
      question: "Sök.",
      lane: "fast",
      sessionUser: "alina-test",
      isNewSession: true,
      providers: [provider],
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    });
    expect(outcome.ok).toBe(true);
    expect(JSON.parse(bodies()[1].messages[0].content)).toEqual({ error: "Uppslaget misslyckades." });
  });

  it("avslutar med ett svenskt fel utan infrastrukturord när gatewayen svarar fel", async () => {
    fetchMock.mockResolvedValueOnce(new Response("upstream exploded", { status: 502 }));
    const { events, promise } = turn();
    const outcome = await promise;
    expect(outcome).toEqual({ ok: false, message: "Alina kunde inte svara just nu. Försök igen." });
    const last = events.at(-1);
    expect(last).toEqual({ type: "error", message: "Alina kunde inte svara just nu. Försök igen." });
    expect(JSON.stringify(events)).not.toMatch(/gateway|openclaw|mcp/i);
    expect(usageMock.record).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: "upstream", toolCalls: 0 }));
  });

  it("avbryter utan att fråga gatewayen när frågan redan är avbruten", async () => {
    const controller = new AbortController();
    controller.abort();
    const { events, promise } = turn({ signal: controller.signal });
    expect(await promise).toEqual({ ok: false, message: "Frågan avbröts." });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ type: "error", message: "Frågan avbröts." });
  });

  it("hoppar över en leverantör vars verktyg inte går att lista", async () => {
    const broken: LibraryToolProvider = {
      id: "broken",
      tools: async () => {
        throw new Error("unreachable");
      },
      run: async () => ({ ok: true, value: null, summary: "" }),
    };
    fetchMock.mockResolvedValueOnce(completion({ text: "Svar." }));
    const { provider } = fakeProvider();
    const outcome = await runLibraryTurn({
      question: "Hej.",
      lane: "fast",
      sessionUser: "alina-test",
      isNewSession: true,
      providers: [broken, provider],
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(outcome.ok).toBe(true);
    expect((bodies()[0].tools as unknown[]).length).toBe(2);
  });
});

describe("truncateToolResult", () => {
  it("lämnar ett litet svar orört", () => {
    expect(truncateToolResult({ a: 1 }, 100)).toEqual({ text: '{"a":1}', truncated: false });
  });

  it("kortar filinnehåll först och håller sig under gränsen", () => {
    const value = { id: "@shadcn/button", files: [{ path: "button.tsx", content: "y".repeat(10_000) }] };
    const { text, truncated } = truncateToolResult(value, 3_000);
    expect(truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(3_000);
    expect(text).toContain('"id":"@shadcn/button"');
    expect(text).toContain("[avkortat: 2000 av 10000 tecken]");
    expect(text).toContain("[avkortat: svaret var");
  });

  it("kortar långa listor när filerna inte räcker", () => {
    const value = { items: Array.from({ length: 400 }, (_, i) => ({ id: `@magicui/item-${i}` })) };
    const { text } = truncateToolResult(value, 2_000);
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text).toContain("poster visas]");
    expect(text).toContain("@magicui/item-0");
  });
});
