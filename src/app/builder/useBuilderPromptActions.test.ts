import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { BriefUsageReceiptError, BuilderAuthRequiredError, ProjectLimitRefusalError } from "@/lib/hooks/chat/helpers-errors";
import { revokeOpenClawBuildConsent } from "@/lib/openclaw/openclaw-store";
import { readPendingBuilderDraft } from "@/lib/builder/pending-builder-draft";
import { useBuilderPromptActions } from "./useBuilderPromptActions";
import { buildRequestIntent, pendingBuildRequest } from "@/lib/hooks/chat/build-request";
import { getCurrentInitBuildChoices, resetInitBuildChoices, setCurrentInitBuildChoices } from "@/lib/builder/init-build-choices";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
  }),
}));
vi.mock("@/lib/openclaw/openclaw-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/openclaw/openclaw-store")>(),
  revokeOpenClawBuildConsent: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(revokeOpenClawBuildConsent).mockClear();
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeArgs(
  overrides: Partial<Parameters<typeof useBuilderPromptActions>[0]> = {},
): Parameters<typeof useBuilderPromptActions>[0] {
  return {
    chatId: null,
    templateId: null,
    scaffoldMode: "auto",
    customInstructions: "",
    applyInstructionsOnce: false,
    promptAssistModel: "openai/gpt-5.4",
    themeColors: null,
    selectedModelTier: "max",
    isCreatingChat: false,
    isAnyStreaming: false,
    isTemplateLoading: false,
    isPreparingPrompt: false,
    buildMethod: "freeform",
    designTheme: "off",
    appProjectId: "project_ready",
    pendingBriefRef: { current: null },
    pendingInstructionsRef: { current: null },
    pendingInstructionsOnceRef: { current: null },
    templateInitAttemptKeyRef: { current: null },
    router: { replace: vi.fn(), push: vi.fn() },
    searchParams: new URLSearchParams(),
    setChatId: vi.fn(),
    setMessages: vi.fn(),
    setCurrentPreviewUrl: vi.fn(),
    setSelectedVersionId: vi.fn(),
    setEntryIntentActive: vi.fn(),
    setIsPreparingPrompt: vi.fn(),
    setCustomInstructions: vi.fn(),
    setDesignTheme: vi.fn(),
    generateDynamicInstructions: vi.fn(async () => null),
    createNewChat: vi.fn(async () => true),
    cancelActiveGeneration: vi.fn(),
    resetBeforeCreateChat: vi.fn(),
    applyAppProjectId: vi.fn(),
    ...overrides,
  };
}

describe("useBuilderPromptActions", () => {
  // L5b PR M, prov 9: the server writes the brief from the frozen revision.
  it("runs no client brief for a start from the confirmed preparation and drops an old one", async () => {
    const pendingBriefRef = { current: { projectTitle: "En gammal brief" } } as unknown as Parameters<typeof useBuilderPromptActions>[0]["pendingBriefRef"];
    const args = makeArgs({ appProjectId: crypto.randomUUID(), pendingBriefRef, isAuthReady: true, isAuthenticated: true });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    await act(async () => {
      await result.current.requestCreateChat("Bygg kaffebaren", { preparation: { revision: 4 } });
    });
    expect(args.generateDynamicInstructions).not.toHaveBeenCalled();
    expect(pendingBriefRef.current).toBeNull();
    expect(args.createNewChat).toHaveBeenCalledWith(
      "Bygg kaffebaren", expect.objectContaining({ preparation: { revision: 4 } }), undefined);
  });
  it("reconnects an already submitted full order before calling the separate paid brief endpoint again", async () => {
    const appProjectId = crypto.randomUUID();
    const args = makeArgs({ appProjectId });
    const controls = { options: {}, selectedModelTier: "max", designThemePreset: "off", themeColors: null,
      scaffoldMode: "auto", buildMethod: "freeform", systemPrompt: "", promptAssistModel: "openai/gpt-5.4" };
    pendingBuildRequest(`${appProjectId}:new`, buildRequestIntent("Bygg kaffebaren", controls), "/api/engine/chats/stream", {
      message: "Bygg kaffebaren", meta: { brief: { usageClaimKey: "already-paid-brief" } },
    });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    await act(async () => { await result.current.requestCreateChat("Bygg kaffebaren"); });
    expect(args.generateDynamicInstructions).not.toHaveBeenCalled();
    expect(args.createNewChat).toHaveBeenCalledTimes(1);
  });
  it("treats a material Byggval change as a new initial order before brief preparation", async () => {
    const appProjectId = crypto.randomUUID();
    const args = makeArgs({ appProjectId });
    const original = getCurrentInitBuildChoices();
    pendingBuildRequest(`${appProjectId}:new`, buildRequestIntent("Bygg kaffebaren", { options: {}, selectedModelTier: "max",
      designThemePreset: "off", themeColors: null, scaffoldMode: "auto", buildMethod: "freeform", systemPrompt: "", promptAssistModel: "openai/gpt-5.4" }), "/api/engine/chats/stream", {});
    try {
      setCurrentInitBuildChoices({ ...original, pageCount: 7 });
      const { result } = renderHook(() => useBuilderPromptActions(args));
      await act(async () => { await result.current.requestCreateChat("Bygg kaffebaren"); });
      expect(args.generateDynamicInstructions).toHaveBeenCalledTimes(1);
    } finally { setCurrentInitBuildChoices(original); }
  });
  it("does not swallow a missing brief receipt or start another paid generation", async () => {
    const args = makeArgs({
      isAuthReady: true, isAuthenticated: true,
      generateDynamicInstructions: vi.fn(async () => { throw new BriefUsageReceiptError("Kostnadskvitto saknas"); }),
    });
    args.pendingBriefRef.current = { usageClaimKey: "stale-brief" };
    const { result } = renderHook(() => useBuilderPromptActions(args));
    await act(async () => {
      await expect(result.current.requestCreateChat("Testfika")).resolves.toBe(false);
    });
    expect(args.generateDynamicInstructions).toHaveBeenCalledTimes(1);
    expect(args.createNewChat).not.toHaveBeenCalled();
    expect(args.pendingBriefRef.current).toBeNull();
  });
  it("SM-156: a project cap refusal before the brief shows the server's message, starts no build and keeps the text and Byggval", async () => {
    const reason = "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.";
    const original = getCurrentInitBuildChoices();
    const args = makeArgs({
      appProjectId: crypto.randomUUID(), isAuthReady: true, isAuthenticated: true,
      generateDynamicInstructions: vi.fn(async () => { throw new ProjectLimitRefusalError(reason); }),
    });
    try {
      setCurrentInitBuildChoices({ ...original, pageCount: 5 });
      const { result } = renderHook(() => useBuilderPromptActions(args));
      await act(async () => {
        await expect(result.current.requestCreateChat("En sajt för Eriks Bygg")).resolves.toBe(false);
      });
      expect(toast.error).toHaveBeenCalledWith(reason);
      expect(args.createNewChat).not.toHaveBeenCalled();
      expect(args.pendingBriefRef.current).toBeNull();
      expect(getCurrentInitBuildChoices().pageCount).toBe(5);
    } finally { setCurrentInitBuildChoices(original); }
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it("shows the message and a working card before Deep Brief, and removes them if no chat starts", async () => {
    const brief = deferred<Record<string, unknown> | null>();
    const setMessages = vi.fn();
    const args = makeArgs({
      isAuthReady: true,
      isAuthenticated: true,
      setMessages,
      generateDynamicInstructions: vi.fn(() => brief.promise),
      createNewChat: vi.fn(async () => false),
    });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.requestCreateChat("Frisör i Malmö");
    });

    const optimistic = setMessages.mock.calls[0]?.[0] as Array<{ role: string; content: string; isStreaming?: boolean }>;
    expect(optimistic.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(optimistic[0].content).toBe("Frisör i Malmö");
    expect(optimistic[1].isStreaming).toBe(true);

    await act(async () => {
      brief.resolve(null);
      await pending;
    });
    const cleanup = setMessages.mock.calls.at(-1)?.[0] as (prev: unknown[]) => unknown[];
    expect(typeof cleanup).toBe("function");
    expect(cleanup(optimistic)).toEqual([]);
  });

  it("does not start two Deep Brief requests for duplicate init submits", async () => {
    const brief = deferred<Record<string, unknown> | null>();
    const generateDynamicInstructions = vi.fn(() => brief.promise);
    const createNewChat = vi.fn(async () => true);

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          generateDynamicInstructions,
          createNewChat,
        }),
      ),
    );

    let first!: Promise<boolean>;
    act(() => {
      first = result.current.requestCreateChat("En sajt för pizzaälskare");
    });

    await waitFor(() => {
      expect(generateDynamicInstructions).toHaveBeenCalledTimes(1);
    });

    let second: unknown;
    await act(async () => {
      second = await result.current.requestCreateChat("En sajt för pizzaälskare");
    });

    expect(second).toBe(false);
    expect(generateDynamicInstructions).toHaveBeenCalledTimes(1);
    expect(createNewChat).not.toHaveBeenCalled();

    brief.resolve(null);
    await act(async () => {
      await first;
    });

    expect(createNewChat).toHaveBeenCalledTimes(1);
  });

  it("blocks a blank init while a template entry has no chat yet (template import owns chat creation)", async () => {
    const createNewChat = vi.fn(async () => true);
    const generateDynamicInstructions = vi.fn(async () => null);

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          templateId: "some-v0-template",
          chatId: null,
          createNewChat,
          generateDynamicInstructions,
        }),
      ),
    );

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.requestCreateChat("Gör hero-sektionen blå");
    });

    // A template's chat comes from POST /api/template, never a from-scratch
    // init here — so the guard must short-circuit before any init work.
    expect(outcome).toBe(false);
    expect(createNewChat).not.toHaveBeenCalled();
    expect(generateDynamicInstructions).not.toHaveBeenCalled();
  });

  it("skips client Deep Brief for an audit handoff so the server brief runs once", async () => {
    const generateDynamicInstructions = vi.fn(async () => ({ projectTitle: "should not run" }));
    const createNewChat = vi.fn(async () => true);

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          promptHandoffId: "handoff_audit",
          auditHandoff: { payloadKind: "audit", domain: "example.se" },
          generateDynamicInstructions,
          createNewChat,
        }),
      ),
    );

    await act(async () => {
      await result.current.requestCreateChat("Bygg en förbättrad sajt för example.se");
    });

    expect(generateDynamicInstructions).not.toHaveBeenCalled();
    expect(createNewChat).toHaveBeenCalledTimes(1);
  });

  it("still runs client Deep Brief for a non-audit prompt handoff", async () => {
    const generateDynamicInstructions = vi.fn(async () => ({ projectTitle: "wizard brief" }));
    const createNewChat = vi.fn(async () => true);

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          promptHandoffId: "handoff_kostnadsfri",
          generateDynamicInstructions,
          createNewChat,
        }),
      ),
    );

    await act(async () => {
      await result.current.requestCreateChat("Bygg en sajt för IKEA");
    });

    expect(generateDynamicInstructions).toHaveBeenCalledTimes(1);
    expect(createNewChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a text document", { type: "user_file", url: "https://blob.example/tjanster.txt", filename: "tjanster.txt", mimeType: "text/plain" }, true],
    ["a PDF", { type: "user_file", url: "https://blob.example/meny.pdf", filename: "meny.pdf", mimeType: "application/pdf" }, true],
    ["only a mood image", { type: "user_file", url: "https://blob.example/stamning.jpg", filename: "stamning.jpg", mimeType: "image/jpeg" }, false],
  ] as const)("H09: tells the client Deep Brief about %s so it does not expand a short order", async (_label, attachment, attached) => {
    const generateDynamicInstructions = vi.fn(async () => ({ projectTitle: "brief" }));
    const createNewChat = vi.fn(async () => true);
    const { result } = renderHook(() => useBuilderPromptActions(makeArgs({ generateDynamicInstructions, createNewChat })));

    await act(async () => {
      await result.current.requestCreateChat("Bygg sajten utifrån bifogad fil", { attachments: [{ ...attachment }] });
    });

    expect(generateDynamicInstructions).toHaveBeenCalledTimes(1);
    const options = (generateDynamicInstructions.mock.calls[0] as unknown[])[1];
    expect(options).toEqual(attached ? { forceDeepBrief: true, attachedDocument: true } : { forceDeepBrief: true });
    expect(createNewChat).toHaveBeenCalledWith("Bygg sajten utifrån bifogad fil", { attachments: [attachment] }, undefined);
  });

  it("keeps the draft and starts no brief if Bygg direkt is pressed before the project is ready", async () => {
    const args = makeArgs({ appProjectId: null, isAuthReady: true, isAuthenticated: true });
    const { result, rerender } = renderHook((props) => useBuilderPromptActions(props), { initialProps: args });
    await act(async () => {
      expect(await result.current.requestCreateChat("Gör om min sajt")).toBe(false);
    });
    expect(args.generateDynamicInstructions).not.toHaveBeenCalled();
    expect(args.createNewChat).not.toHaveBeenCalled();
    expect(args.setMessages).not.toHaveBeenCalled();
    rerender({ ...args, appProjectId: "new-project" });
    await act(async () => { await result.current.requestCreateChat("Gör om min sajt"); });
    expect(args.createNewChat).toHaveBeenCalledTimes(1);
  });

  it("allows an existing linked project to supply the server's fallback id", async () => {
    const args = makeArgs({ appProjectId: null, linkedProjectId: "linked" });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    await act(async () => { await result.current.requestCreateChat("Bygg sajten"); });
    expect(args.createNewChat).toHaveBeenCalledTimes(1);
  });

  it("still creates a chat for a non-template entry with no chat", async () => {
    const createNewChat = vi.fn(async () => true);

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          templateId: null,
          chatId: null,
          createNewChat,
        }),
      ),
    );

    await act(async () => {
      await result.current.requestCreateChat("En sajt för pizzaälskare");
    });

    expect(createNewChat).toHaveBeenCalledTimes(1);
  });

  it("opens generation login before Deep Brief when the client knows the user is logged out", async () => {
    const generateDynamicInstructions = vi.fn(async () => ({ projectTitle: "should not run" }));
    const createNewChat = vi.fn(async () => true);
    const onAuthRequired = vi.fn();

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          isAuthReady: true,
          isAuthenticated: false,
          appProjectId: null,
          onAuthRequired,
          generateDynamicInstructions,
          createNewChat,
        }),
      ),
    );

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.requestCreateChat("Bygg en pizzeria");
    });

    expect(outcome).toBe(false);
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(generateDynamicInstructions).not.toHaveBeenCalled();
    expect(createNewChat).not.toHaveBeenCalled();
    expect(readPendingBuilderDraft()?.text).toBe("Bygg en pizzeria");
  });

  it.each([
    ["the client knows the user is logged out", { isAuthenticated: false }, vi.fn(async () => null)],
    ["the brief says the session is stale", { isAuthenticated: true }, vi.fn(async () => { throw new BuilderAuthRequiredError("unauthorized"); })],
  ])("SM-144: the login draft keeps the customer's Byggval and level when %s", async (_label, auth, generateDynamicInstructions) => {
    const original = getCurrentInitBuildChoices();
    try {
      setCurrentInitBuildChoices({ ...original, pageCount: 2, colorMode: "dark" });
      const { result } = renderHook(() => useBuilderPromptActions(makeArgs({
        isAuthReady: true, ...auth, customerModelTier: "pro", onAuthRequired: vi.fn(), generateDynamicInstructions,
      })));
      await act(async () => { await result.current.requestCreateChat("Bygg en pizzeria"); });
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en pizzeria", modelTier: "pro", initBuildChoices: { pageCount: 2, colorMode: "dark" },
      });
    } finally { setCurrentInitBuildChoices(original, { source: "hydration" }); resetInitBuildChoices(); }
  });

  it("SM-144: the login draft does not store the default level or untouched choices as the customer's", async () => {
    resetInitBuildChoices();
    const { result } = renderHook(() => useBuilderPromptActions(makeArgs({
      isAuthReady: true, isAuthenticated: false, selectedModelTier: "max", customerModelTier: null, onAuthRequired: vi.fn(),
    })));
    await act(async () => { await result.current.requestCreateChat("Bygg en pizzeria"); });
    const draft = readPendingBuilderDraft();
    expect(draft?.text).toBe("Bygg en pizzeria");
    expect(draft).not.toHaveProperty("modelTier");
    expect(draft).not.toHaveProperty("initBuildChoices");
  });

  it("opens generation login on a stale-session brief 401 without creating a chat", async () => {
    const generateDynamicInstructions = vi.fn(async () => {
      throw new BuilderAuthRequiredError("unauthorized");
    });
    const createNewChat = vi.fn(async () => true);
    const onAuthRequired = vi.fn();

    const { result } = renderHook(() =>
      useBuilderPromptActions(
        makeArgs({
          isAuthReady: true,
          isAuthenticated: true,
          onAuthRequired,
          generateDynamicInstructions,
          createNewChat,
        }),
      ),
    );

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.requestCreateChat("Bygg en pizzeria");
    });

    expect(outcome).toBe(false);
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(generateDynamicInstructions).toHaveBeenCalledTimes(1);
    expect(createNewChat).not.toHaveBeenCalled();
    expect(readPendingBuilderDraft()?.text).toBe("Bygg en pizzeria");
  });

  // H24: Hem is leaving the page. The tab lets go of the stream, the build
  // finishes on the server, and the customer is told so, not that it stopped.
  it("H24: Hem lets go of a running build, says it finishes anyway, and claims no stop", () => {
    const args = makeArgs({ isAnyStreaming: true });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    act(() => result.current.handleGoHome());
    expect(args.cancelActiveGeneration).toHaveBeenCalledOnce();
    expect(args.cancelActiveGeneration).toHaveBeenCalledWith();
    expect(vi.mocked(toast)).toHaveBeenCalledWith("Bygget fortsätter och blir klart ändå.");
    expect(vi.mocked(toast).mock.calls.flat().join(" ")).not.toMatch(/avbr/i);
    expect(revokeOpenClawBuildConsent).not.toHaveBeenCalled();
    expect(args.router.push).toHaveBeenCalledWith("/");
  });

  it("H24: Hem while only the order is being prepared promises no build", () => {
    const args = makeArgs({ isPreparingPrompt: true });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    act(() => result.current.handleGoHome());
    expect(vi.mocked(toast)).not.toHaveBeenCalled();
    expect(args.router.push).toHaveBeenCalledWith("/");
  });

  // H24: confirming «Avbryta pågående generering?» is an explicit stop, the
  // same as Avbryt: the agent's pending work is revoked and the server stops
  // the build (`stoppedByCustomer`), which frees its locks for the template.
  it("H24: a confirmed template switch stops the build exactly like Avbryt", () => {
    const args = makeArgs({ isAnyStreaming: true, chatId: "chat_1" });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    act(() => result.current.handleStartFromTemplate("template_1"));
    expect(result.current.templateSwitchDialog).toEqual({ kind: "abort-gen", templateId: "template_1" });
    act(() => result.current.confirmTemplateSwitchDialog());
    expect(args.cancelActiveGeneration).toHaveBeenCalledOnce();
    expect(args.cancelActiveGeneration).toHaveBeenCalledWith({ stoppedByCustomer: true });
    expect(revokeOpenClawBuildConsent).toHaveBeenCalledOnce();
  });

  it("H24: a template switch the customer called off stops nothing", () => {
    const args = makeArgs({ isAnyStreaming: true, chatId: "chat_1" });
    const { result } = renderHook(() => useBuilderPromptActions(args));
    act(() => result.current.handleStartFromTemplate("template_1"));
    act(() => result.current.cancelTemplateSwitchDialog());
    expect(args.cancelActiveGeneration).not.toHaveBeenCalled();
    expect(revokeOpenClawBuildConsent).not.toHaveBeenCalled();
  });
});
