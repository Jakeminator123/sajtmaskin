import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import type { SetMessages } from "./types";

const consumeSseResponse = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => {
  const fn = vi.fn();
  return Object.assign(fn, {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
  });
});

vi.mock("@/lib/builder/sse", () => ({
  consumeSseResponse,
}));

vi.mock("@/lib/builder/prompt-assist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/builder/prompt-assist")>();
  return {
    ...actual,
    isPromptAssistOff: vi.fn(() => false),
    resolvePromptAssistProvider: vi.fn(() => "openai"),
  };
});

vi.mock("sonner", () => ({
  toast,
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  warnLog: vi.fn(),
}));

import { handleSseStream, type StreamContext } from "./stream-handlers";
import { ConfirmedBuildFailure } from "./build-request";

function createMessageStore() {
  let messages: ChatMessage[] = [
    {
      id: "assistant_1",
      role: "assistant",
      content: "",
      isStreaming: true,
      uiParts: [],
    },
  ];

  const setMessages: SetMessages = (next) => {
    messages = typeof next === "function" ? next(messages) : next;
  };

  return {
    setMessages,
    getMessages: () => messages,
  };
}

function createContext(setMessages: SetMessages) {
  const setChatId = vi.fn();
  const setCurrentPreviewUrl = vi.fn();
  const setPreviewPending = vi.fn();
  const onGenerationComplete = vi.fn();
  const mutateVersions = vi.fn();
  const touchStreamSafetyTimer = vi.fn();

  const ctx: StreamContext = {
    streamType: "create",
    assistantMessageId: "assistant_1",
    selectedModelTier: "gpt-5.4",
    chatId: null,
    setMessages,
    touchStreamSafetyTimer,
    setChatId,
    setCurrentPreviewUrl,
    setPreviewPending,
    onGenerationComplete,
    mutateVersions,
    promptAssistModel: null,
    promptAssistDeep: false,
  };

  return {
    ctx,
    spies: {
      setChatId,
      setCurrentPreviewUrl,
      setPreviewPending,
      onGenerationComplete,
      mutateVersions,
      touchStreamSafetyTimer,
    },
  };
}

describe("handleSseStream", () => {
  it("rejects a queued SSE chatId after cancellation without modifying the selected chat", async () => {
    const controller = new AbortController();
    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);
    consumeSseResponse.mockImplementationOnce(async (_response, onEvent) => {
      controller.abort();
      onEvent("chatId", { chatId: "A LATE" }, "");
    });
    await expect(handleSseStream(new Response(null), ctx, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(spies.setChatId).not.toHaveBeenCalled();
    expect(spies.touchStreamSafetyTimer).not.toHaveBeenCalled();
    expect(spies.onGenerationComplete).not.toHaveBeenCalled();
    expect(store.getMessages()[0].isStreaming).toBe(true);
  });
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockRejectedValue(new Error("Unexpected client orchestration request"));
  });

  it("recovers when an SSE error is followed by a rescued done event", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "<main>Hello runtime lane</main>" }, "");
        onEvent("error", { message: "Engine generation failed" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: "https://preview.example/chat_1/ver_1",
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    const result = await handleSseStream(
      new Response(null),
      ctx,
      new AbortController().signal,
    );

    expect(result.chatIdFromStream).toBe("chat_1");
    expect(result.streamQuality.hasCriticalAnomaly).toBe(false);
    expect(result.streamQuality.reasons).toContain("error_event_recovered");
    expect(spies.setCurrentPreviewUrl).toHaveBeenCalledWith(
      "https://preview.example/chat_1/ver_1",
    );
    expect(spies.setChatId).toHaveBeenCalledWith("chat_1");
    expect(spies.mutateVersions).toHaveBeenCalledTimes(1);
    expect(spies.onGenerationComplete).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "ver_1",
      previewUrl: "https://preview.example/chat_1/ver_1",
      onlySelectVersionIfWasLatest: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
  });

  // Ägarbeslut 2026-12-10: en helt backad följdändring ger ingen version.
  it("closes a reverted follow-up calmly and hands on its reason and base", async () => {
    const reason = "Ändringsskyddet stoppade den eftersom den tog bort en illustration, och jag kunde inte bekräfta att du bad om det.";
    const notApplied = { versionId: null, reason: "change_not_applied", changeNotApplied: { reason }, baseVersionId: "ver_2" };
    const run = async (done: Record<string, unknown>) => {
      consumeSseResponse.mockImplementation(async (_response, onEvent) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", "Jag tog bort illustrationen.", "");
        onEvent("done", { chatId: "chat_1", ...done }, "");
      });
      const store = createMessageStore();
      const { ctx, spies } = createContext(store.setMessages);
      const result = await handleSseStream(new Response(null), ctx, new AbortController().signal);
      return { result, store, spies };
    };
    const { result, store } = await run(notApplied);
    expect(result).toMatchObject({ hasRecoveredArtifact: false, changeNotApplied: { reason, baseVersionId: "ver_2" } });
    expect(result).not.toHaveProperty("savedVersionId");
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
    expect(JSON.stringify(store.getMessages()[0]?.uiParts ?? [])).not.toContain("stream-without-version");
    expect(toast.error).not.toHaveBeenCalled();
    expect((await run({ ...notApplied, reason: "stream_ended_without_version" })).result).not.toHaveProperty("changeNotApplied");
    expect((await run({ ...notApplied, changeNotApplied: { reason: 7 } })).result).not.toHaveProperty("changeNotApplied");
    expect((await run({ versionId: "ver_3", changeNotApplied: { reason } })).result).not.toHaveProperty("changeNotApplied");
    expect((await run({ ...notApplied, awaitingInput: true })).result).not.toHaveProperty("changeNotApplied");
  });

  it("observes a late server repair without starting client jobs", async () => {
    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);
    const refresh = vi.fn();
    ctx.onVersionStatusRefresh = refresh;
    consumeSseResponse.mockImplementation(async (_response, onEvent) => {
      onEvent("chatId", { id: "chat_1" }, "");
      onEvent("done", { chatId: "chat_1", versionId: "ver_1", demoUrl: "https://preview.example/v1" }, "");
      onEvent("version-repair-available", { versionId: "repair_1", summary: "Server candidate" }, "");
    });
    await handleSseStream(new Response(null), ctx, new AbortController().signal);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(spies.mutateVersions).toHaveBeenCalled();
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
    expect(store.getMessages()[0]?.uiParts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool:quality-gate", output: expect.objectContaining({
        status: "repair_available", newVersionId: "repair_1",
      }) }),
    ]));
    expect(toast.message).toHaveBeenCalledWith("Serverreparation tillgänglig", expect.anything());
  });

  // L4 PR G (F6): the receipt reaches the tab that built, through the real done handling.
  it("puts the sketch receipt from done on the assistant message, once, and ignores a malformed one", async () => {
    const { readSketchBuildReceipt, sketchReceiptPart, SKETCH_RECEIPT_PART_TYPE } = await import("@/lib/gen/verify/sketch-receipt");
    const receipt = {
      v: 1 as const,
      preparation: { id: "prep_1", revision: 2, digest: "d1" },
      checked: true,
      parts: [{ id: "p14", kind: "section", title: "Galleri", route: "/", item: "@sajtmaskin/gallery-lightbox", static: "marked" as const, use: "file_only" as const, deferredBecause: null }],
      effects: [],
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri", use: "file_only" as const, paths: ["components/gallery-lightbox.tsx"] }],
      pinned: [],
      sourcesDigest: null,
    };
    const run = async (sketchReceipt: unknown) => {
      consumeSseResponse.mockImplementation(async (_response, onEvent) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("done", { chatId: "chat_1", versionId: "ver_1", messageId: "msg_1", sketchReceipt }, "");
      });
      const store = createMessageStore();
      const { ctx } = createContext(store.setMessages);
      await handleSseStream(new Response(null), ctx, new AbortController().signal);
      return store.getMessages()[0]?.uiParts ?? [];
    };

    const uiParts = await run(sketchReceiptPart(receipt));
    expect(uiParts.filter((part) => part.type === SKETCH_RECEIPT_PART_TYPE)).toHaveLength(1);
    expect(readSketchBuildReceipt(uiParts)).toEqual(receipt);

    expect((await run({ type: SKETCH_RECEIPT_PART_TYPE, v: 1 })).some((part) => part.type === SKETCH_RECEIPT_PART_TYPE)).toBe(false);
    expect((await run(undefined)).some((part) => part.type === SKETCH_RECEIPT_PART_TYPE)).toBe(false);
  });

  it.each(["create", "send"] as const)("marks error→done as a confirmed terminal failure for %s", async (streamType) => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("error", { message: "Stream kaputt" }, "");
        onEvent("done", { chatId: "chat_1", buildRequestOutcome: "failed" }, "");
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);
    ctx.streamType = streamType;
    if (streamType === "send") ctx.chatId = "chat_1";

    await expect(
      handleSseStream(new Response(null), ctx, new AbortController().signal),
    ).rejects.toBeInstanceOf(ConfirmedBuildFailure);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it.each(["failed", "unknown", "legacy"] as const)("uses the real first SSE read for error→done without chatId with outcome %s", async (outcome) => {
    const realSse = await vi.importActual<typeof import("@/lib/builder/sse")>("@/lib/builder/sse");
    consumeSseResponse.mockImplementationOnce(realSse.consumeSseResponse);
    const done = outcome === "legacy" ? {} : { buildRequestOutcome: outcome };
    let reads = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      reads++;
      controller.enqueue(new TextEncoder().encode(`event: error\ndata: {"message":"Provider failed"}\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`));
      controller.close();
    } });
    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);
    const failure = await handleSseStream(new Response(body), ctx, new AbortController().signal).catch(error => error);
    expect(reads).toBe(1);
    expect(failure).toBeInstanceOf(Error);
    if (outcome === "failed") expect(failure).toBeInstanceOf(ConfirmedBuildFailure);
    else expect(failure).not.toBeInstanceOf(ConfirmedBuildFailure);
  });

  it("surfaces an explicit empty-generation failure when done has no version or preview", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("done", { chatId: "chat_1", reason: "done_empty_output" }, "");
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    const result = await handleSseStream(
      new Response(null),
      ctx,
      new AbortController().signal,
    );

    expect(result.chatIdFromStream).toBe("chat_1");
    expect(spies.onGenerationComplete).not.toHaveBeenCalled();
    expect(spies.mutateVersions).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Own-engine genererade ingen användbar kod i det här försöket.",
    );
    expect(store.getMessages()[0]?.content).toContain("Own-engine genererade ingen användbar kod");
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
  });

  // Row A/B (bug-swarm 2026-08-01): innehåll som strömmades till chatten men
  // aldrig blev en version är inte "tom utdata". Användaren ser texten, så
  // feltoasten "inget kom tillbaka" och empty-output-fasen får inte fyra —
  // progresspart:en ska i stället spegla serverns reason.
  it("skippar feltoasten och empty-output-fasen när innehåll strömmades men ingen version sparades", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "<main>Här är sajten du bad om</main>" }, "");
        onEvent(
          "done",
          { chatId: "chat_1", versionId: null, reason: "stream_ended_without_version" },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    const result = await handleSseStream(
      new Response(null),
      ctx,
      new AbortController().signal,
    );

    expect(result.chatIdFromStream).toBe("chat_1");
    // Ingen riktig artefakt — Byggval-reset i useCreateChat ska inte luras.
    expect(result.hasRecoveredArtifact).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
    expect(spies.onGenerationComplete).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    // Den strömmade texten behålls som meddelandeinnehåll.
    expect(store.getMessages()[0]?.content).toContain("Här är sajten du bad om");
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
    const generationPart = (store.getMessages()[0]?.uiParts ?? []).find(
      (part) => (part as { type?: string }).type === "tool:engine-generation",
    ) as { output?: { phase?: string; reason?: string; steps?: unknown } } | undefined;
    expect(generationPart?.output?.phase).toBe("stream-without-version");
    expect(generationPart?.output?.reason).toBe("stream_ended_without_version");
    expect(
      Array.isArray(generationPart?.output?.steps) ? generationPart.output.steps : [],
    ).toContain(
      "Innehåll strömmades till chatten men kunde inte sparas som version — texten ovan finns kvar",
    );
  });

  // V-04 (2026-11-11): `done` betyder sparad version, inte synlig sajt.
  it("säger att sajten är sparad och att förhandsvisningen startar, inte att den är klar", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "Byggt." }, "");
        onEvent("done", { chatId: "chat_1", versionId: "ver_1", previewPending: true }, "");
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.success).toHaveBeenCalledWith("Sajten är sparad", {
      description: "Förhandsvisningen startar strax.",
      position: "bottom-right",
    });
    expect(toast.success).not.toHaveBeenCalledWith("Sajt skapad!");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  // H03 (E3): ett bygge som gick klart under noll säger det i strömmen.
  it("visar serverns saldobesked när bygget gick under noll", async () => {
    const message =
      "Bygget kostade mer än saldot räckte till. Saldot är nu -10 credits och 8 credits har skrivits av. Fyll på innan nästa bygge.";
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "Byggt." }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            previewPending: true,
            creditNotice: { balance: -10, writtenOffCredits: 8, message },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.warning).toHaveBeenCalledWith(message, { id: "builder-credit-notice" });
    expect(toast.success).toHaveBeenCalledWith("Sajten är sparad", expect.anything());
    expect(spies.onGenerationComplete).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat_1", versionId: "ver_1" }),
    );
  });

  // Plan-läget avslutar utan version och utan preview — planen är resultatet.
  // Utan planArtifact i `hasRecoveredArtifact` tog empty-output-grenen över och
  // visade ett fel för en fullt lyckad plan.
  it("behandlar en plan utan blockerare som lyckad i stället för tom generering", async () => {
    const planArtifact = {
      goal: "Koppla på nyhetsbrev",
      scope: ["components/newsletter-signup-form.tsx"],
      steps: [{ title: "Lägg till formulär", description: "I sidfoten", phase: "build" }],
      blockers: [],
      assumptions: ["Mailchimp-nycklar kommer senare"],
    };
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "Här är planen." }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            planMode: true,
            planArtifact,
            awaitingInput: false,
            versionId: null,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    const result = await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(result.chatIdFromStream).toBe("chat_1");
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Plan skapad!");
    // Planen ska monteras som eget uiPart, inte skrivas över av felmeddelandet.
    const planPart = store.getMessages()[0]?.uiParts?.find((part) => part.type === "plan");
    expect(planPart).toBeTruthy();
    expect((planPart?.plan as { awaitingInput?: unknown })?.awaitingInput).toBe(false);
    expect(store.getMessages()[0]?.content).toContain("Plan skapad");
    expect(store.getMessages()[0]?.content).not.toContain("Här är planen.");
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
    // Ingen version finns, så inga versionsberoende efterkontroller ska köras.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(spies.onGenerationComplete).toHaveBeenCalled();
  });

  it("stämplar canonical awaiting-input på en live-plan trots tom blockerlista", async () => {
    const planArtifact = {
      goal: "Koppla på nyhetsbrev",
      scope: ["components/newsletter-signup-form.tsx"],
      steps: [{ title: "Lägg till formulär", description: "I sidfoten", phase: "build" }],
      blockers: [],
    };
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            planMode: true,
            planArtifact,
            awaitingInput: true,
            versionId: null,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    const planPart = store.getMessages()[0]?.uiParts?.find((part) => part.type === "plan");
    expect((planPart?.plan as { awaitingInput?: unknown })?.awaitingInput).toBe(true);
  });

  // Bugbot på MVP-svepet: serverns persist-beslut räknar pages/scope som
  // plansubstans (`planArtifactHasSubstance`) — klienten måste använda samma
  // predikat, annars får en sidplan utan steg fel-toasten trots att servern
  // sparade en riktig plan.
  it("behandlar en pages/scope-only-plan (utan steg) som lyckad", async () => {
    const planArtifact = {
      goal: "Ny sajtstruktur",
      scope: ["app/om/page.tsx", "app/kontakt/page.tsx"],
      pages: [
        { name: "Om oss", path: "/om" },
        { name: "Kontakt", path: "/kontakt" },
      ],
      steps: [],
      blockers: [],
    };
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "Här är sidplanen." }, "");
        onEvent("done", { chatId: "chat_1", planMode: true, planArtifact, versionId: null }, "");
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Plan skapad!");
    expect(store.getMessages()[0]?.uiParts?.some((part) => part.type === "plan")).toBe(true);
  });

  // Bugbot på MVP-svepet (pass 4): plan-läge som strömmar prosa men inte får
  // en substansplan är ett medvetet planner-text-utfall (servern persisterar
  // prosan) — inte ett codegen-persist-fel. Ingen "kunde inte sparas som
  // version"-fas, ingen toast, och completion-hooken körs.
  it("behandlar plan-prosa utan substansplan som lugn avslutning, inte stream-without-version", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: "Bygget är klart, men previewen svarar inte." }, "");
        onEvent("done", { chatId: "chat_1", planMode: true, planArtifact: {}, versionId: null }, "");
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.error).not.toHaveBeenCalled();
    const message = store.getMessages()[0];
    expect(message?.content).toContain("Bygget är klart");
    expect(message?.isStreaming).toBe(false);
    const progressPart = message?.uiParts?.find(
      (part) => part.type === "tool:engine-generation",
    ) as { output?: { phase?: string } } | undefined;
    expect(progressPart?.output?.phase).not.toBe("stream-without-version");
    expect(spies.onGenerationComplete).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat_1" }),
    );
  });

  // Bugbot på #629: plan-mode-stream skickar `resolvePlanArtifact(...) ?? {}`,
  // så fältet finns även när planeraren inte producerade något parsbart. Ett tomt
  // artefaktobjekt får inte räknas som en plan — då hade en misslyckad körning
  // visat "Plan skapad!" och ett tomt kort.
  it("räknar inte ett tomt planArtifact som en lyckad plan", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("done", { chatId: "chat_1", planMode: true, planArtifact: {}, versionId: null }, "");
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Genereringen avslutades utan version eller preview.",
    );
    expect(store.getMessages()[0]?.uiParts?.some((part) => part.type === "plan")).toBe(false);
  });

  // Codex på #629: en icke-tom steg-array är inte samma sak som en plan.
  // `parsePlanResponse` accepterar vilket JSON-objekt som helst och serverns
  // resolver berikar bara ytligt, så steg utan titel/beskrivning eller med en
  // `phase` utanför enumet når klienten orörda — och faller sedan bort i
  // `normalizePlanArtifact`, vilket ger ett tomt kort under "Plan skapad!".
  it.each([
    ["helt tomma steg", [{}]],
    ["steg med ogiltig fas", [{ title: "Bygg", description: "Något", phase: "implementation" }]],
  ])("räknar inte %s som en lyckad plan", async (_label, steps) => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            planMode: true,
            planArtifact: { goal: "Koppla på nyhetsbrev", steps, blockers: [] },
            versionId: null,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Genereringen avslutades utan version eller preview.",
    );
    expect(store.getMessages()[0]?.uiParts?.some((part) => part.type === "plan")).toBe(false);
  });

  // Motprovet: en blockerare som överlever normaliseringen ÄR substans, så en
  // plan som bara ställer frågor får inte hamna i empty-output-grenen.
  it("räknar en giltig blockerare som en plan även utan steg", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            planMode: true,
            planArtifact: {
              goal: "Koppla på nyhetsbrev",
              steps: [],
              blockers: [{ kind: "integration", question: "Vilken e-posttjänst?" }],
            },
            versionId: null,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(toast.error).not.toHaveBeenCalled();
    expect(store.getMessages()[0]?.uiParts?.some((part) => part.type === "plan")).toBe(true);
  });

  // C1/C3 (empty-output tool feedback fix, prod chat e298da50): a done event
  // with `awaitingInput: true` + `awaitingInputPrompt` must surface that
  // prompt as the assistant message content and skip the generic
  // "no version or preview" failure toast — the server already streamed the
  // explanation via a `content` event before `done`.
  it("surfaces the malformed-integration awaiting-input message instead of the generic empty-generation failure", async () => {
    const helpfulMessage =
      "Integrationsförslaget kunde inte tolkas — försök igen eller starta integrationsbygget via knappen.";
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("content", { text: helpfulMessage }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            reason: "malformed_integration_tool_call_empty_generation",
            awaitingInput: true,
            awaitingInputPrompt: helpfulMessage,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    const result = await handleSseStream(
      new Response(null),
      ctx,
      new AbortController().signal,
    );

    expect(result.chatIdFromStream).toBe("chat_1");
    expect(toast.error).not.toHaveBeenCalled();
    expect(store.getMessages()[0]?.content).toContain(helpfulMessage);
    expect(store.getMessages()[0]?.isStreaming).toBe(false);
  });

  it("sets preview prod-build state on preview-ready with prodBuildVerified", async () => {
    const setPreviewProdBuild = vi.fn();
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
        onEvent(
          "preview-ready",
          {
            previewUrl: "https://sandbox.example",
            previewSessionId: "sb_1",
            prodBuildVerified: false,
            prodBuildLogSnippet: "Error: failed",
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);
    const ctxWithProd = { ...ctx, setPreviewProdBuild };

    await handleSseStream(new Response(null), ctxWithProd, new AbortController().signal);

    expect(setPreviewProdBuild).toHaveBeenCalledWith({
      verified: false,
      logSnippet: "Error: failed",
    });
    expect(spies.setCurrentPreviewUrl).toHaveBeenCalledWith("https://sandbox.example");
    const failedPreviewProgress = store
      .getMessages()
      .find((message) => message.id === "assistant_1")
      ?.uiParts?.find(
        (part) => (part as { type?: string }).type === "tool:engine-preview",
      ) as { state?: string } | undefined;
    expect(failedPreviewProgress?.state).toBe("output-error");
  });

  it("does not set preview iframe on empty preview-ready (build_only) but records prod build", async () => {
    const setPreviewProdBuild = vi.fn();
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
        onEvent(
          "preview-ready",
          {
            previewUrl: "",
            previewSessionId: "sb_1",
            previewMode: "build_only",
            previewTier: 3,
            prodBuildVerified: true,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(
      new Response(null),
      { ...ctx, setPreviewProdBuild },
      new AbortController().signal,
    );

    expect(setPreviewProdBuild).toHaveBeenCalledWith({
      verified: true,
      logSnippet: undefined,
    });
    expect(spies.setCurrentPreviewUrl).not.toHaveBeenCalled();
    const verifiedPreviewProgress = store
      .getMessages()
      .find((message) => message.id === "assistant_1")
      ?.uiParts?.find(
        (part) => (part as { type?: string }).type === "tool:engine-preview",
      ) as { state?: string } | undefined;
    expect(verifiedPreviewProgress?.state).toBe("output-available");
  });

  it("clears prod-build banner when preview-ready omits prodBuildVerified (preview_host tier-2)", async () => {
    const setPreviewProdBuild = vi.fn();
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
        onEvent(
          "preview-ready",
          {
            previewUrl: "https://preview.example",
            previewSessionId: "sb_1",
            previewTier: 2,
            runtimeConfirmed: false,
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(
      new Response(null),
      { ...ctx, setPreviewProdBuild },
      new AbortController().signal,
    );

    expect(setPreviewProdBuild).toHaveBeenCalledWith(null);
    expect(spies.setCurrentPreviewUrl).toHaveBeenCalledWith("https://preview.example");
    const readyPreviewProgress = store
      .getMessages()
      .find((message) => message.id === "assistant_1")
      ?.uiParts?.find(
        (part) => (part as { type?: string }).type === "tool:engine-preview",
      ) as { state?: string; output?: { phase?: string; steps?: unknown } } | undefined;
    expect(readyPreviewProgress?.state).toBe("output-available");
    expect(readyPreviewProgress?.output?.phase).toBe("boot-queued");
    expect(
      Array.isArray(readyPreviewProgress?.output?.steps)
        ? readyPreviewProgress.output.steps
        : [],
    ).toContain(
      "Preview-sessionen är skapad — miljön fortsätter starta i previewytan",
    );
  });

  it("does not set iframe URL from done when previewUrl is compatibility shim only", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: "/api/preview-render?chatId=chat_1&versionId=ver_1",
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(spies.setCurrentPreviewUrl).not.toHaveBeenCalled();
    expect(spies.onGenerationComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        previewUrl: undefined,
      }),
    );
  });

  it("keeps previewUrlHint as boot hint only when preview-ready is not received", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            previewUrlHint: "https://vm-fly-jakem.fly.dev/chat_1",
            previewPending: true,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(spies.setCurrentPreviewUrl).not.toHaveBeenCalled();
    expect(spies.setPreviewPending).toHaveBeenCalledWith(true);
    expect(spies.onGenerationComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        previewUrl: undefined,
      }),
    );
  });

  it("does not apply shim fallback from build-error", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
        onEvent(
          "progress",
          {
            step: "preview",
            phase: "starting",
          },
          "",
        );
        onEvent(
          "build-error",
          {
            stage: "install",
            message: "npm failed",
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    expect(spies.setCurrentPreviewUrl).not.toHaveBeenCalled();
    const failedPreviewProgress = store
      .getMessages()
      .find((message) => message.id === "assistant_1")
      ?.uiParts?.find(
        (part) => (part as { type?: string }).type === "tool:engine-preview",
      ) as { state?: string; output?: { steps?: unknown } } | undefined;
    expect(failedPreviewProgress?.state).toBe("output-error");
    expect(
      Array.isArray(failedPreviewProgress?.output?.steps)
        ? failedPreviewProgress.output.steps
        : [],
    ).toContain("Live-preview kunde inte starta: npm failed");
  });

  // Regression (2026-07 preview-lifecycle simplification, punkt 1): the old
  // progressive refresh reloaded the iframe mid-stream after two closed code
  // fences — before the version was finalized. No preview delivery of any
  // kind may happen from `content` events.
  it("never touches the preview from content events mid-stream (progressive refresh removed)", async () => {
    const applyPreviewHandoff = vi.fn();
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "content",
          {
            text:
              '```tsx file="app/page.tsx"\nexport default function Page() { return null; }\n```\n' +
              '```tsx file="app/layout.tsx"\nexport default function Layout() { return null; }\n```\n',
          },
          "",
        );
        // Assert BEFORE done: nothing has been delivered mid-stream.
        expect(applyPreviewHandoff).not.toHaveBeenCalled();
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: "https://preview.example/chat_1",
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx, spies } = createContext(store.setMessages);

    await handleSseStream(
      new Response(null),
      { ...ctx, applyPreviewHandoff },
      new AbortController().signal,
    );

    // Delivered exactly once — at done, through the handoff (never the raw setter).
    expect(applyPreviewHandoff).toHaveBeenCalledTimes(1);
    expect(applyPreviewHandoff).toHaveBeenCalledWith({
      url: "https://preview.example/chat_1",
      versionId: "ver_1",
    });
    expect(spies.setCurrentPreviewUrl).not.toHaveBeenCalled();
  });

  // Regression (punkt 2 + Bugbot): preview-ready delivers the session URL before
  // the stream reports versionId (`?:url`), then done re-delivers the SAME URL
  // with the resolved versionId. Both handoffs fire, but the SECOND is a
  // no-reload latch upgrade (decidePreviewHandoff returns noop for `?:url` ->
  // `versionId:url`), so the iframe still reloads exactly once — and the
  // controller latch advances to `versionId:url` instead of staying stuck at
  // `?:url` (which would later swallow a genuine new-version bump).
  it("re-delivers with the resolved versionId at done so the handoff latch upgrades (no double reload)", async () => {
    const applyPreviewHandoff = vi.fn();
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "preview-ready",
          {
            previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
            previewSessionId: "sess_1",
            previewTier: 2,
          },
          "",
        );
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);

    await handleSseStream(
      new Response(null),
      { ...ctx, applyPreviewHandoff },
      new AbortController().signal,
    );

    expect(applyPreviewHandoff).toHaveBeenCalledTimes(2);
    // preview-ready: versionId unresolved → sets `?:url` (the one reload).
    expect(applyPreviewHandoff).toHaveBeenNthCalledWith(1, {
      url: "https://vm-fly-jakem.fly.dev/chat_1",
      versionId: null,
    });
    // done: resolved versionId for the same URL → no-reload latch upgrade.
    expect(applyPreviewHandoff).toHaveBeenNthCalledWith(2, {
      url: "https://vm-fly-jakem.fly.dev/chat_1",
      versionId: "ver_1",
    });
  });

  it("renders generation done timing in Agentlogg without duplicate done rows", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent("progress", { step: "generation", phase: "start" }, "");
        onEvent(
          "progress",
          {
            step: "generation",
            phase: "done",
            durationMs: 2100,
            waitMs: 0,
            reasoningMs: 1200,
            outputMs: 900,
          },
          "",
        );
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);
    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    const assistant = store.getMessages().find((m) => m.id === "assistant_1");
    const generationDoneParts = (assistant?.uiParts ?? []).filter((part) => {
      const maybePart = part as { type?: string; output?: { phase?: string } };
      return maybePart.type === "tool:engine-generation" && maybePart.output?.phase === "done";
    });
    expect(generationDoneParts).toHaveLength(1);
    const doneSteps = (
      generationDoneParts[0] as {
        output?: { steps?: unknown };
      }
    ).output?.steps;
    expect(Array.isArray(doneSteps) ? doneSteps : []).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Generering klar (2.1s)"),
        expect.stringContaining("reasoning 1.2s, output 0.9s"),
      ]),
    );
    expect(Array.isArray(doneSteps) ? doneSteps.join(" ") : "").not.toMatch(/\bwait\b/);
  });

  it("omits a zero reasoning phase and names the wait instead of inventing reasoning", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "progress",
          {
            step: "generation",
            phase: "done",
            durationMs: 337_000,
            waitMs: 336_300,
            reasoningMs: 0,
            outputMs: 700,
          },
          "",
        );
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);
    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    const assistant = store.getMessages().find((m) => m.id === "assistant_1");
    const generationDoneParts = (assistant?.uiParts ?? []).filter((part) => {
      const maybePart = part as { type?: string; output?: { phase?: string } };
      return maybePart.type === "tool:engine-generation" && maybePart.output?.phase === "done";
    });
    const doneSteps = (
      generationDoneParts[0] as {
        output?: { steps?: unknown };
      }
    ).output?.steps;
    const joined = Array.isArray(doneSteps) ? doneSteps.join(" ") : "";
    expect(joined).toContain("wait 336s");
    expect(joined).toContain("output 0.7s");
    expect(joined).not.toMatch(/reasoning/);
  });

  it("renders a friendly live status when model reasoning takes longer than usual", async () => {
    consumeSseResponse.mockImplementation(
      async (
        _response: Response,
        onEvent: (event: string, data: unknown, raw: string) => void,
      ) => {
        onEvent("chatId", { id: "chat_1" }, "");
        onEvent(
          "progress",
          {
            step: "generation",
            phase: "reasoning-slow",
            elapsedMs: 30_500,
          },
          "",
        );
        onEvent(
          "done",
          {
            chatId: "chat_1",
            versionId: "ver_1",
            messageId: "msg_1",
            previewUrl: null,
            preflight: {
              previewBlocked: false,
              verificationBlocked: false,
              previewBlockingReason: null,
            },
          },
          "",
        );
      },
    );

    const store = createMessageStore();
    const { ctx } = createContext(store.setMessages);
    await handleSseStream(new Response(null), ctx, new AbortController().signal);

    const assistant = store.getMessages().find((message) => message.id === "assistant_1");
    const progress = (assistant?.uiParts ?? []).find(
      (part) => (part as { type?: string }).type === "tool:engine-generation",
    ) as { output?: { steps?: unknown } } | undefined;
    expect(Array.isArray(progress?.output?.steps) ? progress.output.steps : []).toContain(
      "Modellen analyserar fortfarande uppgiften (31s)",
    );
  });
});
