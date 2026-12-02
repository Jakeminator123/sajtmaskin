// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OPENCLAW_EMPTY_REPLY_COPY } from "@/lib/openclaw/gateway-response";
import { REGISTRY_ADVICE_HEADER } from "@/lib/openclaw/registry-advice-receipt";
import { resetArmedHandshakeWakesForTests } from "@/lib/openclaw/debug/armed-continuation";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { emptyCampaignScript } from "@/lib/kostnadsfri/agent-campaign-script";
import { OpenClawMessage } from "./OpenClawMessage";
import { useOpenClawChat } from "./useOpenClawChat";

const PREVIEW_REPRO_PHRASE =
  "gör 3 follow-ups och buggranska. Första steget: skicka själv en builder-prompt som gör hero-rubriken tydligare.";
const originalConsumeCampaignAdviceRound =
  useOpenClawStore.getState().consumeCampaignAdviceRound;

function sseBody(...payloads: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const payload of payloads) {
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      controller.close();
    },
  });
}

function emptySseResponse(): Response {
  return new Response(sseBody("[DONE]"), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function immediatelyClosedResponse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    }),
    {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    },
  );
}

function lastAssistantContent(): string {
  const assistants = useOpenClawStore.getState().messages.filter((message) => message.role === "assistant");
  return assistants.at(-1)?.content ?? "";
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  act(() => {
    useOpenClawStore.setState({
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy"],
      armedMandate: null,
      armedContinuation: null,
      messages: [],
      isStreaming: false,
      campaignScript: null,
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetArmedHandshakeWakesForTests();
  delete window.__SITEMASKIN_CONTEXT;
  act(() => {
    useOpenClawStore.setState({
      editEnabled: false,
      powersOn: false,
      grantedPowers: [],
      armedMandate: null,
      armedContinuation: null,
      messages: [],
      isStreaming: false,
      consumeCampaignAdviceRound: originalConsumeCampaignAdviceRound,
    });
  });
});

describe("useOpenClawChat — terminal empty stream", () => {
  it.each([true, false])("carries verified registry choices only from a completed server response (%s)", async (terminal) => {
    const itemIds = ["@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs"];
    const content = `1. ${itemIds[0]}\n2. ${itemIds[1]}`;
    const receipt = { itemIds, versionId: "v1", filesRevision: null, bodyDigest: "a".repeat(64), signature: "b".repeat(64) };
    const delta = JSON.stringify({ choices: [{ delta: { content } }] });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(
      sseBody(delta, ...(terminal ? ["[DONE]"] : [])),
      { headers: { [REGISTRY_ADVICE_HEADER]: JSON.stringify(receipt) } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Visa två sätt att presentera menyn."); });
    const reply = useOpenClawStore.getState().messages.findLast((message) => message.role === "assistant");
    expect(reply?.content).toBe(content);
    expect(reply?.verifiedRegistryChoices).toEqual(terminal ? receipt : undefined);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).assistantMessageId).toBe(reply?.id);
  });

  it("separates a completed one-shot source answer without assigning it a gateway lane", async () => {
    const full = "Sidan öppnar tio.\n\nKällor:\nhttps://example.org/";
    const content = full + "\n\n[ALINA-TAL]\nÖppning klockan tio.";
    const body = sseBody(JSON.stringify({choices: [{delta: {content}}]}), "[DONE]");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, {headers: {"X-Alina-Speech": "1"}})));
    const {result} = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Sök på nätet efter öppettiderna."); });
    const reply = useOpenClawStore.getState().messages.findLast((message) => message.role === "assistant");
    expect(reply?.content).toBe(full);
    expect(reply?.alinaSpoken).toBe("Öppning klockan tio.");
    expect(reply?.alinaWait).toBeFalsy();
  });
  it("leaves no waiting dots and clears isStreaming after an empty HTTP 200 stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => immediatelyClosedResponse()),
    );

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send("hej");
    });

    expect(useOpenClawStore.getState().isStreaming).toBe(false);
    expect(lastAssistantContent()).toBe(OPENCLAW_EMPTY_REPLY_COPY);

    const { container } = render(
      <OpenClawMessage
        streaming={useOpenClawStore.getState().isStreaming}
        msg={useOpenClawStore.getState().messages.find((message) => message.role === "assistant")!}
      />,
    );

    expect(screen.getByText(OPENCLAW_EMPTY_REPLY_COPY)).toBeTruthy();
    expect(container.querySelectorAll(".h-1\\.5.w-1\\.5.animate-pulse")).toHaveLength(0);
    expect(result.current.isStreaming).toBe(false);
  });

  it("shows the Fast-specific recovery when only Fast is unavailable", async () => {
    const error = "OpenAI Fast är tillfälligt otillgängligt. Ditt utkast finns kvar och nästa fråga använder standard.";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      code: "fast_mode_unavailable", error,
    }, { status: 503 })));
    const { result } = renderHook(() => useOpenClawChat());
    await act(() => result.current.send("hej"));
    expect(lastAssistantContent()).toBe(error);
  });

  it("keeps the Swedish error text for a gateway error envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            sseBody(
              JSON.stringify({
                error: {
                  message: "You've reached your Codex subscription usage limit.",
                  type: "rate_limit_error",
                },
              }),
              "[DONE]",
            ),
            {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            },
          ),
      ),
    );

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send("hej");
    });

    const content = lastAssistantContent();
    expect(content).toContain("slut på kapacitet");
    expect(content).not.toBe(OPENCLAW_EMPTY_REPLY_COPY);

    render(
      <OpenClawMessage
        streaming={false}
        msg={useOpenClawStore.getState().messages.find((message) => message.role === "assistant")!}
      />,
    );
    expect(screen.getByText(/slut på kapacitet/)).toBeTruthy();
    expect(screen.queryByText(OPENCLAW_EMPTY_REPLY_COPY)).toBeNull();
  });

  it("keeps the gateway error visible after a truncated action block", async () => {
    const consumeCampaignAdviceRound = vi.fn(() => "ok" as const);
    const fetchFn = vi.fn(
      async () =>
        new Response(
          sseBody(
            JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: {
                    content: [
                      "Jag började svaret.",
                      "<openclaw-action>",
                      '{"type":"start_bug_hunt","mode":"followups","count":3',
                    ].join("\n"),
                  },
                },
              ],
            }),
            JSON.stringify({
              error: {
                message: "You've reached your Codex subscription usage limit.",
                type: "rate_limit_error",
              },
            }),
            "[DONE]",
          ),
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchFn);
    window.__SITEMASKIN_CONTEXT = { page: "kostnadsfri" };
    act(() => {
      useOpenClawStore.setState({
        campaignScript: emptyCampaignScript("zax-2-0-ab"),
        consumeCampaignAdviceRound,
      });
    });

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send(PREVIEW_REPRO_PHRASE);
    });

    const assistant = useOpenClawStore
      .getState()
      .messages.find((message) => message.role === "assistant")!;
    const { container } = render(
      <OpenClawMessage
        streaming={useOpenClawStore.getState().isStreaming}
        msg={assistant}
      />,
    );

    expect(screen.getByText(/slut på kapacitet/)).toBeTruthy();
    expect(screen.getByText(/Jag började svaret\./)).toBeTruthy();
    expect(screen.queryByText(OPENCLAW_EMPTY_REPLY_COPY)).toBeNull();
    expect(container.querySelectorAll(".h-1\\.5.w-1\\.5.animate-pulse")).toHaveLength(0);
    expect(useOpenClawStore.getState().isStreaming).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(3);
    expect(
      useOpenClawStore.getState().messages.some((message) =>
        message.content.includes("[Automatisk väckning]"),
      ),
    ).toBe(false);
    expect(consumeCampaignAdviceRound).not.toHaveBeenCalled();
  });

  it("does not handshake-wake from a complete hunt block followed by an error envelope", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          sseBody(
            JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: {
                    content: [
                      "<openclaw-action>",
                      '{"type":"start_bug_hunt","mode":"followups","count":3,"reason":"Tre steg"}',
                      "</openclaw-action>",
                    ].join("\n"),
                  },
                },
              ],
            }),
            JSON.stringify({
              error: {
                message: "You've reached your Codex subscription usage limit.",
                type: "rate_limit_error",
              },
            }),
          ),
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchFn);

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send(PREVIEW_REPRO_PHRASE);
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(3);
    expect(
      useOpenClawStore.getState().messages.some((message) =>
        message.content.includes("[Automatisk väckning]"),
      ),
    ).toBe(false);
  });

  it("does not handshake-wake from a truncated action stream under an active mandate", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          sseBody(
            JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: {
                    content: `<openclaw-action>\n{"type":"start_bug_hunt","mode":"followups","count":3}`,
                  },
                },
              ],
            }),
            "[DONE]",
          ),
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchFn);

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send(PREVIEW_REPRO_PHRASE);
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(3);
    expect(useOpenClawStore.getState().isStreaming).toBe(false);
  });

  it("does not handshake-wake from an empty stream under an active mandate", async () => {
    const fetchFn = vi.fn(async () => emptySseResponse());
    vi.stubGlobal("fetch", fetchFn);

    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send(PREVIEW_REPRO_PHRASE);
    });

    expect(useOpenClawStore.getState().armedMandate?.mode).toBe("followups");
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(3);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(lastAssistantContent()).toBe(OPENCLAW_EMPTY_REPLY_COPY);
    expect(useOpenClawStore.getState().isStreaming).toBe(false);
  });
});
