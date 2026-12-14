// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  value: { ALINA_LIBRARY_MCP_URL: "https://library.example/mcp", ALINA_LIBRARY_TOKEN: "secret-token" } as Record<
    string,
    string | undefined
  >,
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => env.value }));

import {
  callLibraryTool,
  isLibraryConfigured,
  LibraryClientError,
  libraryProblemText,
  listLibraryTools,
  readLibraryServerInfo,
  resetLibraryClientForTests,
} from "./library-client.server";

type Body = { jsonrpc: string; id: number; method: string; params: Record<string, unknown> };

function rpcAnswer(result: unknown, init: ResponseInit = {}) {
  return (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body)) as Body;
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: body.id, result }, init));
  };
}

function sentBodies(fetcher: ReturnType<typeof vi.spyOn>): Body[] {
  return fetcher.mock.calls.map((call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Body);
}

beforeEach(() => {
  env.value = { ALINA_LIBRARY_MCP_URL: "https://library.example/mcp", ALINA_LIBRARY_TOKEN: "secret-token" };
  resetLibraryClientForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("registerbibliotekets klient", () => {
  it("är bara inställd med https, eller http på loopback, och en nyckel", () => {
    expect(isLibraryConfigured()).toBe(true);
    env.value = { ALINA_LIBRARY_MCP_URL: "http://127.0.0.1:4319/mcp", ALINA_LIBRARY_TOKEN: "k" };
    expect(isLibraryConfigured()).toBe(true);
    env.value = { ALINA_LIBRARY_MCP_URL: "http://library.example/mcp", ALINA_LIBRARY_TOKEN: "k" };
    expect(isLibraryConfigured()).toBe(false);
    env.value = { ALINA_LIBRARY_MCP_URL: "https://library.example/mcp" };
    expect(isLibraryConfigured()).toBe(false);
    env.value = { ALINA_LIBRARY_MCP_URL: "https://user:pw@library.example/mcp", ALINA_LIBRARY_TOKEN: "k" };
    expect(isLibraryConfigured()).toBe(false);
  });

  it("skickar ett tillståndslöst JSON-RPC-anrop med nyckel och tar structuredContent", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
      rpcAnswer({ content: [{ type: "text", text: '{"a":1}' }], structuredContent: { items: [1, 2] } }) as typeof fetch,
    );
    const result = await callLibraryTool("search_registries", { query: "hero" });
    expect(result).toMatchObject({ ok: true, value: { items: [1, 2] }, text: '{"a":1}' });
    expect(result.bytes).toBeGreaterThan(0);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://library.example/mcp");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer secret-token",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    expect(sentBodies(fetcher)[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "search_registries", arguments: { query: "hero" } },
    });
  });

  it("tolkar texten som JSON utan structuredContent och lämnar verktygsfel som ok: false", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(rpcAnswer({ content: [{ type: "text", text: '{"total":3}' }] }) as typeof fetch)
      .mockImplementationOnce(
        rpcAnswer({ isError: true, content: [{ type: "text", text: "HTTP 404 från x.json." }] }) as typeof fetch,
      );
    expect(await callLibraryTool("a", {})).toMatchObject({ ok: true, value: { total: 3 } });
    const missing = await callLibraryTool("b", {});
    expect(missing).toMatchObject({ ok: false, value: "HTTP 404 från x.json.", text: "HTTP 404 från x.json." });
    expect(missing.protocolError).toBeUndefined();
  });

  it("gör ett JSON-RPC-fel i tools/call till ett verktygsfel som modellen kan rätta", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(((_url: string, init: RequestInit) => {
      const { id } = JSON.parse(String(init.body)) as Body;
      return Promise.resolve(Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } }));
    }) as typeof fetch);
    const result = await callLibraryTool("get_registry_item", {});
    expect(result.ok).toBe(false);
    expect(result.text).toContain("-32602");
    expect(result.protocolError).toBe(true);
  });

  // Q1 on #2270: a protocol failure is never the tool's answer, whatever its text says («not found» included).
  it.each([
    ["JSON-RPC-fel: okänt verktyg", { error: { code: -32602, message: "Tool get_registry_item not found" } }],
    ["JSON-RPC-fel: okänd metod", { error: { code: -32601, message: "Method not found" } }],
    ["JSON-RPC-fel: internt fel", { error: { code: -32603, message: "Internal error" } }],
    ["isError från SDK:t: okänt verktyg", { result: { isError: true, content: [{ type: "text", text: "MCP error -32602: Tool get_registry_item not found" }] } }],
    ["isError: Unknown tool", { result: { isError: true, content: [{ type: "text", text: "Unknown tool: get_registry_item" }] } }],
    ["isError: ogiltiga argument", { result: { isError: true, content: [{ type: "text", text: "Input validation error: Invalid arguments for tool get_registry_item" }] } }],
  ])("märker %s som protokollfel", async (_label, answer) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(((_url: string, init: RequestInit) => {
      const { id } = JSON.parse(String(init.body)) as Body;
      return Promise.resolve(Response.json({ jsonrpc: "2.0", id, ...answer }));
    }) as typeof fetch);
    expect(await callLibraryTool("get_registry_item", {})).toMatchObject({ ok: false, protocolError: true });
  });

  it("märker inte verktygets eget nej om en post som protokollfel", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      rpcAnswer({ isError: true, content: [{ type: "text", text: "Registry item @shadcn/tool-card not found" }] }) as typeof fetch,
    );
    expect((await callLibraryTool("get_registry_item", {})).protocolError).toBeUndefined();
  });

  it("läser ett SSE-svar med samma id", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(((_url: string, init: RequestInit) => {
      const { id } = JSON.parse(String(init.body)) as Body;
      const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent: { ok: 1 }, content: [] } })}\n\n`;
      return Promise.resolve(new Response(sse, { headers: { "content-type": "text/event-stream" } }));
    }) as typeof fetch);
    expect((await callLibraryTool("x", {})).value).toEqual({ ok: 1 });
  });

  it("försöker en gång till vid 5xx och nätfel, men inte vid 401", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("down", { status: 502 }))
      .mockImplementationOnce(rpcAnswer({ structuredContent: { ok: true }, content: [] }) as typeof fetch);
    expect((await callLibraryTool("x", {})).value).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);

    fetcher.mockReset();
    fetcher.mockRejectedValueOnce(new TypeError("fetch failed")).mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(callLibraryTool("x", {})).rejects.toMatchObject({ kind: "network" });
    expect(fetcher).toHaveBeenCalledTimes(2);

    fetcher.mockReset();
    fetcher.mockResolvedValue(new Response("no", { status: 401 }));
    const error = await callLibraryTool("x", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LibraryClientError);
    expect(error).toMatchObject({ kind: "http", status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(libraryProblemText(error)).toContain("nekade");
  });

  it("ger timeout när tidsgränsen löper ut och avbrott när anroparen avbryter", async () => {
    const rejectWhenAborted = ((_url: string, init: RequestInit) =>
      init.signal?.aborted
        ? Promise.reject(new DOMException("aborted", "AbortError"))
        : Promise.resolve(new Response("{}"))) as typeof fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(rejectWhenAborted);
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    await expect(callLibraryTool("x", {})).rejects.toMatchObject({ kind: "timeout" });
    vi.mocked(AbortSignal.timeout).mockRestore();

    const caller = new AbortController();
    caller.abort();
    await expect(callLibraryTool("x", {}, caller.signal)).rejects.toBeDefined();
  });

  it("säger att biblioteket inte är inställt utan att anropa något", async () => {
    env.value = {};
    const fetcher = vi.spyOn(globalThis, "fetch");
    await expect(callLibraryTool("x", {})).rejects.toMatchObject({ kind: "not_configured" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cachar verktygslistan och följer nextCursor", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        rpcAnswer({ tools: [{ name: "a", description: "A", inputSchema: { type: "object" } }], nextCursor: "2" }) as typeof fetch,
      )
      .mockImplementationOnce(rpcAnswer({ tools: [{ name: "b", title: "B", description: "Bee" }] }) as typeof fetch);
    const tools = await listLibraryTools();
    expect(tools.map((tool) => tool.name)).toEqual(["a", "b"]);
    expect(tools[1]).toMatchObject({ title: "B", inputSchema: { type: "object", properties: {} } });
    expect(sentBodies(fetcher)[1].params).toEqual({ cursor: "2" });
    await listLibraryTools();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("läser serverns namn och version ur initialize", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
      rpcAnswer({ serverInfo: { name: "shadcn-registry-studio", version: "4.1.0" } }) as typeof fetch,
    );
    expect(await readLibraryServerInfo()).toEqual({ name: "shadcn-registry-studio", version: "4.1.0" });
    expect(sentBodies(fetcher)[0].method).toBe("initialize");
  });

  it("skriver aldrig adress eller nyckel i felmeddelanden", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(new Response("boom", { status: 500 })));
    const error = (await callLibraryTool("x", {}).catch((caught: unknown) => caught)) as Error;
    expect(error.message).not.toContain("secret-token");
    expect(error.message).not.toContain("library.example");
    expect(libraryProblemText(error)).not.toMatch(/MCP|gateway|OpenClaw/iu);
  });
});
