// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OPENCLAW_CHAT_LIMIT,
  OPENCLAW_EMPTY_REPLY_COPY,
  OPENCLAW_TRUNCATED_REPLY_COPY,
} from "@/lib/openclaw/gateway-response";
import { resetArmedHandshakeWakesForTests } from "@/lib/openclaw/debug/armed-continuation";
import { OPENCLAW_CHAT_MAX_MESSAGES } from "@/lib/openclaw/message-validation";
import {
  buildReadFilesTurn,
  READ_FILES_TURN_PREFIX,
  selectRequestedFiles,
} from "@/lib/openclaw/read-files";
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
  it("keeps a propose_components reply as ordinary streamed content without a receipt field", async () => {
    const action = { type: "propose_components", need: "Två sätt att visa menyn", section: "Meny", route: "/" };
    const content = `Jag tar fram två menyblock.\n<openclaw-action>\n${JSON.stringify(action)}\n</openclaw-action>`;
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(
      sseBody(JSON.stringify({ choices: [{ delta: { content } }] }), "[DONE]"),
      { headers: { "X-Sajtmaskin-Registry-Advice": JSON.stringify({ itemIds: ["@sajtmaskin/restaurant-menu-list"] }) } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Visa två sätt att presentera menyn."); });
    const reply = useOpenClawStore.getState().messages.findLast((message) => message.role === "assistant");
    expect(reply?.content).toBe(content);
    expect(reply && Object.hasOwn(reply, "verifiedRegistryChoices")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).not.toHaveProperty("assistantMessageId");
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

describe("useOpenClawChat — Alinas kostnadsskydd (H04)", () => {
  function lastAssistant() {
    return useOpenClawStore.getState().messages.findLast((message) => message.role === "assistant");
  }

  it("H04: marks a reply cut off before [DONE] as interrupted instead of complete", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      sseBody(JSON.stringify({ choices: [{ delta: { content: "Första halvan av" } }] })),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Hur publicerar jag?"); });
    expect(lastAssistant()?.content).toBe(`Första halvan av\n\n${OPENCLAW_TRUNCATED_REPLY_COPY}`);
    expect(lastAssistant()?.delivery).toBe("interrupted");
  });

  it("H04: keeps a reply that ends with [DONE] complete", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      sseBody(JSON.stringify({ choices: [{ delta: { content: "Hela svaret." } }] }), "[DONE]"),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Hur publicerar jag?"); });
    expect(lastAssistant()?.content).toBe("Hela svaret.");
    expect(lastAssistant()?.delivery).toBe("complete");
  });

  it("H04: shows a daily-cap answer as plain Swedish without an error code", async () => {
    const error = "Du har använt dagens gratisfrågor till Alina. Logga in för att fortsätta chatta.";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: OPENCLAW_CHAT_LIMIT, error }, { status: 429 })));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("hej"); });
    expect(lastAssistantContent()).toBe(error);
  });

  // Fel 12 (staging 2026-12-10): fråga sju med markering inom en timme gav
  // «Hm, jag fick ett fel (429) … Too many requests» utan väntetid.
  it("fel 12: gränsen för frågor med markering ger ett svenskt besked med väntetid", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { error: "Too many requests", retryAfter: 1380, code: "read_task_limit" },
      { status: 429, headers: { "Retry-After": "1380" } },
    )));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send("Vad är det jag har markerat?", { keepsDraftUntilAccepted: true });
    });
    const content = lastAssistantContent();
    expect(content).toMatch(
      /^Du har nått gränsen för frågor med markering, bilaga, källa, sökning eller granskning\. Du kan fråga igen om 23 minuter, kl\. \d{2}\.\d{2}\. Din text och det du har markerat eller bifogat ligger kvar i rutan\.$/,
    );
    expect(content).not.toContain("429");
    expect(content).not.toContain("Too many");
  });

  it("fel 12: Retry-After räcker utan retryAfter i svaret, och utan bevarat utkast lovas inget", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { error: "Too many requests", code: "read_task_limit" },
      { status: 429, headers: { "Retry-After": "1380" } },
    )));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Vad visar bilagan?"); });
    expect(lastAssistantContent()).toMatch(
      /^Du har nått gränsen för frågor med markering, bilaga, källa, sökning eller granskning\. Du kan fråga igen om 23 minuter, kl\. \d{2}\.\d{2}\.$/,
    );
  });

  it("fel 12: en annan gräns säger också på svenska när kunden kan fråga igen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Too many requests", retryAfter: 40 }, { status: 429 })));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("hej", { keepsDraftUntilAccepted: true }); });
    expect(lastAssistantContent()).toBe(
      "Du har skickat många frågor på kort tid. Du kan fråga igen om en minut. Din text ligger kvar i rutan.");
  });
});

describe("useOpenClawChat — H23: läsrundor i anropet", () => {
  const bigFile = {
    name: "app/page.tsx",
    content: Array.from({ length: 400 }, (_, index) => `rad ${index} ${"x".repeat(30)}`).join("\n"),
  };
  const readTurn = () => buildReadFilesTurn(selectRequestedFiles([bigFile], ["app/page.tsx"]));

  function sentMessages(fetchMock: { mock: { calls: unknown[][] } }): Array<{ role: string; content: string }> {
    return JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)).messages;
  }

  function seedRounds(count: number) {
    let stamp = 0;
    const message = (role: "user" | "assistant", content: string, kind: "chat" | "internal" = "chat") => {
      stamp += 1;
      return { id: `h23-${stamp}`, role, content, timestamp: stamp, kind };
    };
    const stored = Array.from({ length: count }, (_, round) => [
      message("user", `Fråga ${round}`),
      message("assistant", `Jag läser ${round}.`),
      message("user", readTurn(), "internal"),
      message("assistant", `Jag läser mer ${round}.`),
      message("user", readTurn(), "internal"),
      message("assistant", `Svar ${round}.`),
    ]).flat();
    act(() => { useOpenClawStore.setState({ messages: stored }); });
    return stored;
  }

  it("skickar äldre läsrundor som en kort rad och låter dem ge plats över taket på 40 meddelanden", async () => {
    const stored = seedRounds(8);
    expect(stored).toHaveLength(48);
    expect(stored[2].content.length).toBeGreaterThan(6_000);
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => emptySseResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Och sidfoten?"); });

    const sent = sentMessages(fetchMock);
    expect(sent).toHaveLength(OPENCLAW_CHAT_MAX_MESSAGES);
    // Kundens och Alinas egna meddelanden från alla åtta frågor kommer fram, och den nya frågan sist.
    const own = stored.filter((message) => !message.content.startsWith(READ_FILES_TURN_PREFIX))
      .map(({ role, content }) => ({ role, content }));
    expect(sent.filter((message) => !message.content.startsWith(READ_FILES_TURN_PREFIX)))
      .toEqual([...own, { role: "user", content: "Och sidfoten?" }]);
    // Läsrundorna som fick plats är korta rader, inte filinnehåll.
    const reads = sent.filter((message) => message.content.startsWith(READ_FILES_TURN_PREFIX));
    expect(reads).toHaveLength(OPENCLAW_CHAT_MAX_MESSAGES - own.length - 1);
    for (const read of reads) {
      expect(read.content).toMatch(/^\[Filinnehåll\] Läsrunda rensad ur samtalet för att spara plats\. Du läste: app\/page\.tsx/);
      expect(read.content.length).toBeLessThan(400);
    }
    // Det sparade samtalet är oförändrat.
    expect(useOpenClawStore.getState().messages.slice(0, 48)).toEqual(stored);
  });

  it("skickar den pågående frågans läsrunda i full längd", async () => {
    const stored = seedRounds(1).slice(0, 2);
    act(() => { useOpenClawStore.setState({ messages: stored }); });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => emptySseResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    const current = readTurn();
    await act(async () => { await result.current.send(current, { internal: true, allowArming: false }); });
    expect(sentMessages(fetchMock).at(-1)).toEqual({ role: "user", content: current });
  });
});
