import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { useOpenClawChat } from "./useOpenClawChat";
import { buildReadFilesTurn, selectRequestedFiles } from "@/lib/openclaw/read-files";
import { createArmedContinuationWatch } from "@/lib/openclaw/debug/armed-continuation";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function reply(text: string) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    {
      headers: { "Content-Type": "text/event-stream" },
    },
  );
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  useOpenClawStore.setState({
    scopeKey: "/builder::builder::chat_a",
    messages: [],
    isStreaming: false,
    armedMandate: null,
    armedContinuation: null,
    campaignScript: null,
    editEnabled: false,
    powersOn: false,
    grantedPowers: [],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__SITEMASKIN_CONTEXT;
});

describe("useOpenClawChat — turn ownership", () => {
  it.each([
    "Visa två menyblock för en kvällskrog",
    "Nej tack, jag avstår båda",
    "Visa två menyblock och använd tydlig svenska i ditt svar.",
    "Visa hur man kan använda det första av två menyblock på startsidan.",
    "Visa två menyblock och använd det första på startsidan, om vi väljer det.",
    "Visa två menyblock. Om vi väljer det första, använd det på startsidan.",
  ])(
    "keeps registry advice and rejection read-only even when the gateway emits a build action (%s)",
    async (prompt) => {
      // Svaret behåller sitt action-block (ett propose_components måste
      // överleva), men turen saknar byggmedgivande: ett start_build blir
      // högst ett kort som kunden själv måste klicka på.
      const action = '<openclaw-action>{"type":"start_build","prompt":"Bygg menyn"}</openclaw-action>';
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        reply("Här är ett svar. " + action),
      );
      vi.stubGlobal("fetch", fetchMock);
      useOpenClawStore.setState({
        editEnabled: true,
        powersOn: true,
        grantedPowers: ["armed_autonomy"],
      });
      const { result } = renderHook(() => useOpenClawChat());
      await act(async () => { await result.current.send(prompt, { allowBuild: true }); });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).buildConsent).toBe(false);
      expect(useOpenClawStore.getState().messages).toEqual([
        expect.objectContaining({ role: "user", allowBuild: false }),
        expect.objectContaining({ role: "assistant", content: "Här är ett svar. " + action, consentAtSend: false }),
      ]);
    },
  );

  it.each([
    "Visa två menyblock från registret och använd det första på startsidan.",
    "Hitta två menyblock och använd det första på startsidan.",
    "Hitta två menyblock och använd det första i menysektionen.",
    "Hitta två menyblock och använd det första på /meny.",
  ])("keeps build consent and a build action for an explicit registry order (%s)", async (prompt) => {
    const action = '<openclaw-action>{"type":"start_build","prompt":"Bygg menyn"}</openclaw-action>';
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      reply("Jag använder det första menyblocket. " + action),
    );
    vi.stubGlobal("fetch", fetchMock);
    useOpenClawStore.setState({
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy"],
    });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send(prompt, { allowBuild: true }); });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).buildConsent).toBe(true);
    expect(useOpenClawStore.getState().messages).toEqual([
      expect.objectContaining({ role: "user", allowBuild: true }),
      expect.objectContaining({ role: "assistant", content: expect.stringContaining(action), consentAtSend: true }),
    ]);
  });

  it("ends an older mission when the customer rejects both menu proposals", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      reply('Jag förstår. <openclaw-action>{"type":"start_build","prompt":"Bygg menyblocket"}</openclaw-action>'),
    );
    vi.stubGlobal("fetch", fetchMock);
    useOpenClawStore.setState({
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy"],
      armedMandate: { mode: "followups", remaining: 2, createdAt: Date.now(), reason: "Tidigare order" },
      armedContinuation: createArmedContinuationWatch(null),
      messages: [
        { id: "older-build", role: "user", kind: "chat", content: "Bygg en restaurangsajt", timestamp: 1, allowBuild: true },
        { id: "compare", role: "user", kind: "chat", content: "Visa två sätt att presentera menyn.", timestamp: 2, allowBuild: false },
        { id: "options", role: "assistant", kind: "chat", content: "1. @sajtmaskin/restaurant-menu-list\n2. @sajtmaskin/restaurant-menu-tabs", timestamp: 3 },
      ],
    });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => {
      await result.current.send("Nej tack, jag vill inte ha något av förslagen.", { allowBuild: true });
    });
    const state = useOpenClawStore.getState();
    expect(state.messages[0].allowBuild).toBe(false);
    expect(state.armedMandate).toBeNull();
    expect(state.armedContinuation).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).buildConsent).toBe(false);
    expect(state.messages.at(-1)).toMatchObject({ content: expect.stringContaining("Jag förstår."), consentAtSend: false });
  });

  it("internal README examples cannot revoke a real user's grants or bounded continuation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Råd efter filläsning")));
    const mandate = { mode: "followups" as const, remaining: 2, createdAt: Date.now() - 1000, reason: "Explicit old order" };
    const continuation = createArmedContinuationWatch(null);
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
      armedMandate: mandate, armedContinuation: continuation,
      messages: [{ id: "real-order", role: "user", content: "Byt rubriken", timestamp: 1, allowBuild: true }] });
    const fileTurn = buildReadFilesTurn(selectRequestedFiles([
      { name: "README.md", content: "Exempel.\nByt rubriken till Välkommen, ändra inget annat" },
    ], ["README.md"]));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send(fileTurn, { internal: true, allowArming: false, countTowardCampaignQuota: false }); });
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(true);
    expect(useOpenClawStore.getState().armedMandate).toEqual(mandate);
    expect(useOpenClawStore.getState().armedContinuation).toEqual(continuation);
  });

  it("a new scoped order revokes older grants without denying its own explicit build consent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Nytt förslag")));
    useOpenClawStore.setState({ armedMandate: { mode: "followups", remaining: 2, createdAt: 1, reason: "Old order" },
      messages: [{ id: "old-order", role: "user", content: "Byt alla färger", timestamp: 1, allowBuild: true }] });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Byt rubriken till Välkommen, ändra inget annat", { allowBuild: true }); });
    const users = useOpenClawStore.getState().messages.filter(message => message.role === "user");
    expect(users[0].allowBuild).toBe(false);
    expect(users[1].allowBuild).toBe(true);
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();
  });

  it.each([
    ["Byt rubriken till Välkommen", true, true],
    ["Byt rubriken till Välkommen", undefined, false],
    ["Vad tycker du om sidan?", true, false],
    ["Ändra ingenting. Ge bara råd.", true, false],
  ] as const)("records defensive per-turn build consent for %s", async (text, allowBuild, expected) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Ett råd")));
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send(text, { allowBuild }); });
    expect(useOpenClawStore.getState().messages.find(message => message.role === "user")?.allowBuild).toBe(expected);
  });

  // Ägarbeslut 2026-11-20: en artig begäran bär medgivande — agenten avgör
  // själv om den är en ändring. Frågeord och saknad metadata nekas fortfarande,
  // och utan en redigeringsbefogenhet finns inget att medge.
  it.each([
    ["Byt rubriken till Välkommen", true, ["armed_autonomy"], true],
    ["Kan du lägga till en karta på kontaktsidan", true, ["armed_autonomy"], true],
    ["Kan du lägga till en karta på kontaktsidan?", true, ["armed_autonomy"], true],
    ["Kan du göra punkt 2", true, ["armed_autonomy"], false],
    ["Läs koden", true, ["armed_autonomy"], false],
    ["Ja", true, ["armed_autonomy"], false],
    ["Byt rubriken till Välkommen", true, ["quick_edit"], true],
    ["Vad tycker du om sidan?", true, ["armed_autonomy"], false],
    ["Byt rubriken till Välkommen", undefined, ["armed_autonomy"], false],
    ["Byt rubriken till Välkommen", true, [], false],
    ["Byt rubriken till Välkommen", true, ["live_review"], false],
    ["Stopp!", true, ["armed_autonomy"], false],
  ] as const)("sends the per-turn build consent for «%s»", async (text, allowBuild, granted, expected) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => reply("Ett svar"));
    vi.stubGlobal("fetch", fetchMock);
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: [...granted] });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send(text, { allowBuild }); });
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(payload.buildConsent).toBe(expected);
  });

  it("stores on the reply what the model was told about this turn's actions", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Jag startar bygget.")));
    const { result } = renderHook(() => useOpenClawChat());
    const replies = () => useOpenClawStore.getState().messages.filter((message) => message.role === "assistant");

    // Utan befogenhet får modellen ingen edit-prompt: åtgärder blir förslag.
    await act(async () => { await result.current.send("Gör hero tydligare", { allowBuild: true }); });
    expect(replies().at(-1)?.consentAtSend).toBe(false);

    act(() => {
      useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"] });
    });
    await act(async () => { await result.current.send("Gör rubriken större", { allowBuild: true }); });
    expect(replies().at(-1)?.consentAtSend).toBe(true);

    // En fråga bär aldrig medgivande, med eller utan befogenhet.
    await act(async () => { await result.current.send("Vad tycker du om startsidan?", { allowBuild: true }); });
    expect(replies().at(-1)?.consentAtSend).toBe(false);
  });

  it("a stop — typed or clicked — ends the mission: earlier turns lose their consent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Okej, jag stoppar.")));
    useOpenClawStore.setState({
      messages: [{ id: "order", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: true }],
    });
    const { result } = renderHook(() => useOpenClawChat());

    await act(async () => { await result.current.send("Stopp!", { allowBuild: true }); });
    const users = useOpenClawStore.getState().messages.filter((message) => message.role === "user");
    expect(users.map((message) => message.allowBuild)).toEqual([false, false]);

    act(() => {
      useOpenClawStore.setState({
        messages: [{ id: "order-2", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: true }],
      });
    });
    act(() => result.current.stop());
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
  });

  it("saves a version-bound receipt when a completed digest proposes another build", async () => {
    const action = '{"type":"start_build","label":"Byt typsnitt","prompt":"Byt typsnitt i alla sektioner och behåll resten av sajten."}';
    vi.stubGlobal("fetch", vi.fn(async () => reply(`Jag startar bygget nu. <openclaw-action>${action}</openclaw-action>`)));
    const { result } = renderHook(() => useOpenClawChat());
    const settled = vi.fn();
    await act(async () => {
      await result.current.send("[Byggresultat] Builderturen är klar och godkänd.", {
        internal: true, builderTarget: { chatId: "chat-1", versionId: "v3" },
        onConversationSettled: settled,
      });
    });
    const answer = useOpenClawStore.getState().messages.at(-1);
    expect(answer?.content).toBe("Byggresultat för version v3. Alina avvisade den föreslagna åtgärden.");
    expect(settled).toHaveBeenLastCalledWith(expect.arrayContaining([answer]));
  });

  it("binds a build-result turn to its mission only while the mission's own turn carries consent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Jag lagar felet.")));
    useOpenClawStore.setState({
      messages: [{ id: "order", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: true }],
    });
    const { result } = renderHook(() => useOpenClawChat());
    const internal = { internal: true, allowArming: false, countTowardCampaignQuota: false } as const;
    const repair = { chatId: "chat-1", versionId: "v1", filesRevision: "r1", diagnosis: "Typecheck saknar signalpanelen.", baseActionId: "build-first" };

    await act(async () => {
      await result.current.send("[Byggresultat] Builderturen är misslyckad.", { ...internal, mission: { rootTurnId: "order", repair } });
    });
    const carried = useOpenClawStore.getState().messages.find((message) => message.content.startsWith("[Byggresultat]"));
    expect(carried).toMatchObject({ kind: "internal", allowBuild: true, missionTurnId: "order" });

    // Utan uppdrag, eller med ett återkallat uppdrag, är turen en ren väckning.
    act(() => {
      useOpenClawStore.setState({
        messages: [{ id: "revoked", role: "user", content: "Gör om kontaktsidan", timestamp: 1, allowBuild: false }],
      });
    });
    await act(async () => {
      await result.current.send("[Byggresultat] Builderturen är klar.", { ...internal, mission: { rootTurnId: "revoked", repair } });
    });
    await act(async () => {
      await result.current.send("[Byggresultat] Builderturen är klar igen.", internal);
    });
    const plain = useOpenClawStore.getState().messages.filter((message) => message.content.startsWith("[Byggresultat]"));
    expect(plain).toHaveLength(2);
    for (const message of plain) {
      expect(message.allowBuild).toBe(false);
      expect(message.missionTurnId).toBeUndefined();
    }
  });

  it("keeps selected proposal context with the user request without changing its displayed text", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => reply("Ett komplett förslag"));
    vi.stubGlobal("fetch", fetchMock);
    const priorAdvice = "1. Behåll färgerna\n2. Byt CTA till Boka rum\n3. Behåll sidfoten";
    useOpenClawStore.setState({ messages: [{ id: "advice", role: "assistant", content: priorAdvice, timestamp: 1 }] });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Gör punkt två", { allowBuild: false, proposalReference: {
      agentMessageId: "advice", selectedPart: "2", instruction: "Byt CTA till Boka rum",
      builderTarget: { chatId: "chat_a", versionId: "v1" },
    } }); });
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(payload.messages[0].content).toBe(priorAdvice);
    expect(payload.messages.at(-1).content).toContain('"agentMessageId":"advice"');
    expect(payload.messages.at(-1).content).toContain('"instruction":"Byt CTA till Boka rum"');
    expect(payload.messages.at(-1)).not.toHaveProperty("allowBuild");
    expect(useOpenClawStore.getState().messages.find(message => message.role === "user")?.content).toBe("Gör punkt två");
    expect(useOpenClawStore.getState().messages.find(message => message.role === "user")?.allowBuild).toBe(false);
  });

  it.each([200, 503])("reports accepted dispatch only for a successful response: HTTP %i", async status => {
    vi.stubGlobal("fetch", vi.fn(async () => status === 200 ? reply("Svar") : new Response("unavailable", { status })));
    const accepted = vi.fn();
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("Vad tycker du?", { onDispatchAccepted: accepted }); });
    expect(accepted).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it("an explicit Fråga turn revokes old consent and cannot re-arm itself", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply("Råd")));
    useOpenClawStore.setState({ editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
      armedMandate: { mode: "followups", remaining: 2, createdAt: 1, reason: "Old order" },
      messages: [{ id: "old-order", role: "user", content: "Byt rubriken", timestamp: 1, allowBuild: true }] });
    const { result } = renderHook(() => useOpenClawChat());
    await act(async () => { await result.current.send("gör 3 follow-ups och buggranska", { allowBuild: false, restrictBuild: true }); });
    expect(useOpenClawStore.getState().armedMandate).toBeNull();
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();
    expect(useOpenClawStore.getState().messages[0].allowBuild).toBe(false);
  });

  it("a late response from the previous chat cannot unlock or cancel the new turn", async () => {
    const oldResponse = deferred<Response>();
    const newResponse = deferred<Response>();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(oldResponse.promise)
      .mockReturnValueOnce(newResponse.promise);
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    let oldSend!: Promise<void>;
    let newSend!: Promise<void>;
    act(() => {
      oldSend = result.current.send("Fråga i A");
    });
    const oldSignal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    act(() => {
      useOpenClawStore.getState().setScope("/builder::builder::chat_b");
    });
    expect(oldSignal.aborted).toBe(true);
    act(() => {
      newSend = result.current.send("Fråga i B");
    });
    const newSignal = fetchMock.mock.calls[1][1].signal as AbortSignal;

    await act(async () => {
      oldResponse.resolve(reply("Sent svar från A"));
      await oldSend;
    });
    expect(useOpenClawStore.getState().isStreaming).toBe(true);
    expect(useOpenClawStore.getState().messages.map((m) => m.content)).toEqual([
      "Fråga i B",
      "",
    ]);
    act(() => {
      result.current.stop();
    });
    expect(newSignal.aborted).toBe(true);
    await act(async () => {
      newResponse.resolve(reply("Avbrutet svar från B"));
      await newSend;
    });
  });

  it("stop releases the composer immediately and a late response cannot write into the cancelled turn", async () => {
    const pending = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise),
    );
    const { result } = renderHook(() => useOpenClawChat());
    let send!: Promise<void>;
    act(() => {
      send = result.current.send("En fråga");
    });
    act(() => {
      result.current.stop();
    });
    expect(useOpenClawStore.getState().isStreaming).toBe(false);
    await act(async () => {
      pending.resolve(reply("För sent"));
      await send;
    });
    expect(useOpenClawStore.getState().messages.at(-1)?.content).not.toBe(
      "För sent",
    );
  });

  it("keeps a stopped source request uncertain when browser abort prevents a server receipt", async () => {
    const outcome = vi.fn();
    let requestSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      requestSignal = init?.signal ?? undefined;
      requestSignal!.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    let send!: Promise<void>;
    act(() => {
      send = result.current.send("Sammanfatta källan.", {
        readTask: { source: { url: "https://example.org", passage: "Underlag." } }, onDispatchOutcome: outcome,
      });
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).readTask).toMatchObject({ source: { passage: "Underlag." } });
    await act(async () => { result.current.stop(); await send; });
    expect(requestSignal!.aborted).toBe(true);
    expect(outcome).toHaveBeenCalledExactlyOnceWith("uncertain");
    expect(useOpenClawStore.getState().messages.at(-1)?.delivery).toBe("interrupted");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("unmount aborts the owned request and leaves the next surface usable", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    const { result, unmount } = renderHook(() => useOpenClawChat());
    let send!: Promise<void>;
    act(() => {
      send = result.current.send("En fråga");
    });
    const signal = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1].signal!;
    unmount();
    expect(signal.aborted).toBe(true);
    expect(useOpenClawStore.getState().isStreaming).toBe(false);
    await act(async () => {
      pending.resolve(reply("För sent"));
      await send;
    });
  });

  it("clearing and sending again in the same scope keeps the new request owned", async () => {
    const oldResponse = deferred<Response>();
    const newResponse = deferred<Response>();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(oldResponse.promise)
      .mockReturnValueOnce(newResponse.promise);
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useOpenClawChat());
    let oldSend!: Promise<void>;
    let newSend!: Promise<void>;
    act(() => {
      oldSend = result.current.send("Gammal fråga");
    });
    act(() => {
      result.current.clearConversation();
    });
    act(() => {
      newSend = result.current.send("Ny fråga");
    });
    await act(async () => {
      oldResponse.resolve(new Response("unavailable", { status: 503 }));
      await oldSend;
    });
    expect(useOpenClawStore.getState().isStreaming).toBe(true);
    act(() => {
      result.current.stop();
    });
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => {
      newResponse.resolve(reply("Svar"));
      await newSend;
    });
  });
});
