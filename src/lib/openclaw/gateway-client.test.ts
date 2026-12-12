import { afterEach, describe, expect, it, vi } from "vitest";
import { postOpenClawChatCompletion } from "./gateway-client";
import { ALINA_INIT_ROUTE, resolveOpenClawModelRoute } from "./model-routing";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("postOpenClawChatCompletion", () => {
  const fastRoute = resolveOpenClawModelRoute({
    enabled: true,
    surface: "tips",
    routingIntent: "general",
  });

  it("targets the server-selected agent", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    await postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: false },
      timeoutMs: 1_000,
    });

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(request.model).toBe("openclaw:sajtagenten-fast");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://gateway.example/v1/chat/completions");
  });

  it("does not dispatch a compatibility fallback after the user stops", async () => {
    const stop = new AbortController();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      stop.abort();
      return new Response("Unknown agent 'sajtagenten-fast'.", { status: 400 });
    });
    await expect(postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: true },
      timeoutMs: 1_000,
      signal: stop.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires the gateway to acknowledge a Fast request on its dedicated path", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("stream", { headers: { "x-sajtmaskin-fast-mode": "1" } }))
      .mockResolvedValueOnce(new Response("older gateway"));
    const request = {
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: true },
      timeoutMs: 1_000,
      fastMode: true,
    };
    const on = await postOpenClawChatCompletion(request);
    expect(on.response.ok).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://gateway.example/v1/chat/completions/fast");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).model).toBe("openclaw:sajtagenten-fast");
    const unacknowledged = await postOpenClawChatCompletion(request);
    expect(unacknowledged.response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps paid Fast to one dispatch when the server-selected agent is unavailable", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Unknown agent 'sajtagenten-fast'.", { status: 400 }),
    );
    const result = await postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: true },
      timeoutMs: 1_000,
      fastMode: true,
    });
    expect(result.response.status).toBe(400);
    expect(result.fellBackToStrong).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries only an unknown routed agent once on the strong agent", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Unknown agent 'sajtagenten-fast'." }), {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const result = await postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: false },
      timeoutMs: 1_000,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).model).toBe(
      "openclaw:sajtagenten",
    );
    expect(result.fellBackToStrong).toBe(true);
  });

  // Röstspåret 2026-12-12: saknas det lätta agentmålet svarar `alina-init`
  // med samtalsnyckeln, som före den dynamiska nivån.
  it("retries a voice turn on alina-init with its conversation key", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Unknown agent 'sajtagenten-fast'.", { status: 400 }))
      .mockResolvedValueOnce(new Response("stream", { status: 200 }));

    const result = await postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: true },
      timeoutMs: 1_000,
      fallback: { route: ALINA_INIT_ROUTE, body: { user: "alina-abc" } },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).not.toHaveProperty("user");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      model: "openclaw:alina-init",
      user: "alina-abc",
    });
    expect(result.route).toBe(ALINA_INIT_ROUTE);
  });

  it.each([401, 429, 500])("does not retry status %s", async (status) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("failure", { status }),
    );

    await postOpenClawChatCompletion({
      gatewayUrl: "https://gateway.example",
      gatewayToken: "secret",
      route: fastRoute,
      body: { messages: [], stream: false },
      timeoutMs: 1_000,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
