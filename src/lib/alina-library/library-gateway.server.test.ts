// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ OPENCLAW: { gatewayUrl: "https://gateway.invalid", gatewayToken: "test-token" } }));
vi.mock("@/lib/config", () => config);

import { postLibraryGatewayTurn, readToolCalls } from "./library-gateway.server";

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function request(overrides: Partial<Parameters<typeof postLibraryGatewayTurn>[0]> = {}) {
  return {
    lane: "fast" as const,
    sessionUser: "alina-abc",
    messages: [{ role: "user" as const, content: "Hej" }],
    tools: [],
    toolChoice: "auto" as const,
    signal: new AbortController().signal,
    ...overrides,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  config.OPENCLAW.gatewayUrl = "https://gateway.invalid";
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readToolCalls", () => {
  it("läser verktygsanrop och fyller i id och argument som saknas", () => {
    expect(
      readToolCalls({
        choices: [
          {
            message: {
              tool_calls: [
                { id: "a", type: "function", function: { name: "library_search", arguments: '{"q":1}' } },
                { type: "function", function: { name: "present_proposals", arguments: { items: [] } } },
                { type: "function", function: { name: "sketch_read" } },
                { type: "function", function: { arguments: "{}" } },
              ],
            },
          },
        ],
      }),
    ).toEqual([
      { id: "a", name: "library_search", arguments: '{"q":1}' },
      { id: "call_1", name: "present_proposals", arguments: '{"items":[]}' },
      { id: "call_2", name: "sketch_read", arguments: "" },
    ]);
    expect(readToolCalls({})).toEqual([]);
  });
});

describe("postLibraryGatewayTurn", () => {
  it("skickar inga verktyg när listan är tom", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: "Hej!" }, finish_reason: "stop" }], usage: { total_tokens: 3 } }),
    );
    const result = await postLibraryGatewayTurn(request());
    expect(result).toMatchObject({ ok: true, text: "Hej!", toolCalls: [], finishReason: "stop", usage: { total_tokens: 3 } });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body).toEqual({
      model: "openclaw:sajtagenten-fast",
      stream: false,
      user: "alina-abc",
      messages: [{ role: "user", content: "Hej" }],
    });
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limit"],
    [400, "rejected"],
    [500, "upstream"],
    [503, "upstream"],
  ] as const)("gör status %i till %s med ett svenskt meddelande utan infrastrukturord", async (status, kind) => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status }));
    const result = await postLibraryGatewayTurn(request());
    expect(result).toMatchObject({ ok: false, status, error: kind });
    if (result.ok) return;
    expect(result.message).toMatch(/^Alina/);
    expect(result.message).not.toMatch(/gateway|openclaw|mcp|token/i);
  });

  it("skiljer nätfel, avbrott, oläsbart svar och saknad inställning", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await postLibraryGatewayTurn(request())).toMatchObject({ ok: false, error: "network" });

    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    expect(await postLibraryGatewayTurn(request({ signal: controller.signal }))).toMatchObject({
      ok: false,
      error: "aborted",
      message: "Frågan avbröts.",
    });

    fetchMock.mockResolvedValueOnce(new Response("not json", { status: 200 }));
    expect(await postLibraryGatewayTurn(request())).toMatchObject({ ok: false, error: "invalid" });

    fetchMock.mockResolvedValueOnce(Response.json({ choices: [] }));
    expect(await postLibraryGatewayTurn(request())).toMatchObject({ ok: false, error: "invalid" });

    config.OPENCLAW.gatewayUrl = "";
    expect(await postLibraryGatewayTurn(request())).toMatchObject({ ok: false, error: "not_configured" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
