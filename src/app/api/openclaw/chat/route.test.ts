import { NextRequest } from "next/server";
import { alinaConversation } from "@/lib/openclaw/alina-scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  domainAdvice: vi.fn(),
  withRateLimit: vi.fn(),
  surfaceStatus: { surfaceEnabled: true, surfaceStatus: "ready", blockers: [] as string[] },
  gateway: vi.fn(),
  answerReadTask: vi.fn(),
  readProvider: vi.fn(),
  lookupChat: vi.fn(),
  lookupProject: vi.fn(),
  latestVersion: vi.fn(),
  buildContext: vi.fn(),
  registerAddress: vi.fn(),
  validateMessages: vi.fn(),
  routingIntent: vi.fn(() => "general"),
  modelRoute: vi.fn((): { lane: string; model: string; agentId?: string; reason?: string } => ({ lane: "primary", model: "test" })),
  admin: vi.fn(),
  studio: vi.fn(),
  admit: vi.fn(),
  config: {
    gatewayUrl: "https://gateway.example",
    gatewayToken: "secret",
    debugEnabled: false,
    editEnabled: false,
    modelRoutingEnabled: false,
  },
  resolvePowers: vi.fn(),
  powers: { any: false, armedAutonomy: false } as {
    any: boolean;
    armedAutonomy: boolean;
    quickEdit?: boolean;
  },
}));

vi.mock("@/lib/openclaw/read-task", () => ({ answerOpenClawReadTask: mocks.answerReadTask }));
vi.mock("@/lib/domains/alina-domain-advice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/domains/alina-domain-advice")>()),
  domainAdvice: mocks.domainAdvice,
}));
vi.mock("openai", () => ({ default: class { responses = { create: mocks.readProvider }; } }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => ({ id: "reader" })) }));
vi.mock("@/lib/db/services/media", () => ({ getMediaLibraryItemById: vi.fn() }));
vi.mock("@/lib/db/services/live-review-runs", () => ({ getLiveReviewRunForVersion: vi.fn() }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: mocks.studio }));
vi.mock("@/lib/config", () => ({ OPENCLAW: mocks.config, SECRETS: { openaiApiKey: "test-key" } }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (...args: unknown[]) => mocks.withRateLimit(...args),
}));
vi.mock("@/lib/openclaw/chat-quota", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openclaw/chat-quota")>()),
  admitOpenClawChatTurn: (...args: unknown[]) => mocks.admit(...args),
}));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => mocks.surfaceStatus,
}));
vi.mock("@/lib/openclaw/powers", () => ({
  resolveOpenClawPowersFromRequest: (input: { editEnabled: boolean }) => {
    mocks.resolvePowers(input);
    return mocks.powers;
  },
}));
vi.mock("@/lib/openclaw/live-review-access", () => ({
  isLiveReviewAutoGrantEnabled: () => false,
  isLiveReviewEnabled: () => false,
  shouldAttachOpenClawLiveReviewContext: () => false,
}));
vi.mock("@/lib/db/services/live-review-grants", () => ({ readLiveReviewGrant: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/openclaw/edit-system-prompt", () => ({
  buildOpenClawEditSystemPrompt: (powers: { any: boolean }) => (powers.any ? "EDIT-PROMPT" : null),
  buildAgentActionConsentPrompt: (allowed: boolean) => (allowed ? "CONSENT-YES" : "CONSENT-NO"),
}));
vi.mock("@/lib/openclaw/server-context", () => ({
  buildOpenClawContextSystemMessage: mocks.buildContext,
}));
vi.mock("@/lib/openclaw/review-context", () => ({ buildOpenClawReviewContext: vi.fn() }));
vi.mock("@/lib/openclaw/preview-log-context", () => ({
  buildOpenClawPreviewLogBlock: vi.fn(),
}));
vi.mock("@/lib/openclaw/gateway-client", () => ({
  postOpenClawChatCompletion: (...args: unknown[]) => mocks.gateway(...args),
}));
vi.mock("@/lib/openclaw/model-routing", async (original) => ({
  ...await original<typeof import("@/lib/openclaw/model-routing")>(),
  resolveOpenClawModelRoute: () => mocks.modelRoute(),
}));
vi.mock("@/lib/openclaw/message-validation", async (importOriginal) => ({
  // Konstanterna (t.ex. OPENCLAW_CHAT_MAX_CONTENT_CHARS, som read-files.ts
  // härleder sin budget från) behålls från originalet; bara validatorn mockas.
  ...(await importOriginal<typeof import("@/lib/openclaw/message-validation")>()),
  validateOpenClawChatMessages: (...args: unknown[]) => mocks.validateMessages(...args),
}));
vi.mock("@/lib/openclaw/chat-context-policy", () => ({
  decideOpenClawRoutingIntent: mocks.routingIntent,
  decideOpenClawCodeContextModeWithoutWords: () => "manifest",
  getLatestOpenClawUserText: () => "hej",
  OPENCLAW_ROUTING_STRATEGY: "test",
}));
vi.mock("@/lib/openclaw/debug/repo-context", () => ({
  buildOpenClawRepoContextBlock: vi.fn(),
  isRepoContextConfigured: () => false,
}));
vi.mock("@/lib/openclaw/debug/owner-token", () => ({
  matchesOpenClawDebugToken: () => false,
}));
vi.mock("@/lib/db/services/debug-findings", () => ({ queryDebugFindings: vi.fn() }));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({ readCampaignRegisterAddress: mocks.registerAddress }));
vi.mock("@/lib/tenant", () => ({
  getAppProjectByIdForRequest: mocks.lookupProject,
  getEngineChatByIdForRequest: mocks.lookupChat,
  getEngineVersionForChatByIdForRequest: vi.fn(),
  getLatestEngineVersionForChatForRequest: mocks.latestVersion,
}));

import {
  OPENCLAW_DISPATCH_HEADER,
  OPENCLAW_DISPATCH_NOT_STARTED,
  OPENCLAW_DISPATCH_STARTED,
} from "@/lib/openclaw/gateway-response";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { buildOpenClawReviewContext } from "@/lib/openclaw/review-context";
import { POST } from "./route";
import { buildComponentProposalSystemPrompt } from "@/lib/openclaw/component-proposal-prompt";
import { REGISTRY_DECLINE_PROMPT } from "@/lib/openclaw/registry-advice";
import { getCurrentUser } from "@/lib/auth/auth";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { OPENCLAW_GUEST_ROUTE } from "@/lib/openclaw/model-routing";
import { OPENCLAW_GUEST_TOO_LONG_COPY } from "@/lib/openclaw/chat-quota";
import { buildOpenClawWebLookupSystemPrompt } from "@/lib/openclaw/web-lookup";

it("answers a read-only attachment turn in chat without dispatching the gateway", async () => {
  mocks.answerReadTask.mockResolvedValue(Response.json({ answer: "En stol.", sources: [] }));
  const result = await POST(request(JSON.stringify({
    messages: [{ role: "user", content: "hej" }],
    readTask: { attachmentIds: [42] },
    powers: ["armed_autonomy"],
    buildConsent: true,
  })));
  expect(result.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_STARTED);
  expect(await result.text()).toContain('"content":"En stol."');
  expect(mocks.answerReadTask).toHaveBeenCalledWith(expect.any(Request), { attachmentIds: [42] }, "hej", {
    history: [], context: undefined, onProviderDispatch: expect.any(Function),
  });
  expect(mocks.gateway).not.toHaveBeenCalled();
});

function request(body = JSON.stringify({ messages: [{ role: "user", content: "hej" }] }), signal?: AbortSignal) {
  return new NextRequest("http://localhost/api/openclaw/chat", { method: "POST", body, signal });
}

describe("interactive answer cancellation", () => {
  it.each(["stop", "provider failure"])("keeps a dispatched read-task receipt started after %s", async (failure) => {
    const { answerOpenClawReadTask } = await vi.importActual<typeof import("@/lib/openclaw/read-task")>("@/lib/openclaw/read-task");
    mocks.answerReadTask.mockImplementationOnce(answerOpenClawReadTask);
    let rejectProvider!: (error: unknown) => void;
    let providerSignal: AbortSignal | undefined;
    mocks.readProvider.mockImplementationOnce((_body, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      rejectProvider = reject;
      providerSignal = options.signal;
      providerSignal.addEventListener("abort", () => reject(providerSignal!.reason), { once: true });
    }));
    const stop = new AbortController();
    const pending = POST(request(JSON.stringify({ messages: [{ role: "user", content: "Sammanfatta källan." }],
      readTask: { source: { url: "https://example.org", passage: "Underlag." } } }), stop.signal));
    await vi.waitFor(() => expect(mocks.readProvider).toHaveBeenCalledOnce());
    if (failure === "stop") stop.abort();
    else rejectProvider(new Error("mock provider disconnected"));
    const response = await pending;
    expect(response.status).toBe(failure === "stop" ? 499 : 502);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_STARTED);
    expect(providerSignal!.aborted).toBe(failure === "stop");
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("keeps an already stopped read task not-started without invoking the provider", async () => {
    const { answerOpenClawReadTask } = await vi.importActual<typeof import("@/lib/openclaw/read-task")>("@/lib/openclaw/read-task");
    mocks.answerReadTask.mockImplementationOnce(answerOpenClawReadTask);
    const stop = new AbortController();
    stop.abort();
    const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "Sammanfatta källan." }],
      readTask: { source: { url: "https://example.org", passage: "Underlag." } } }), stop.signal));
    expect(response.status).toBe(499);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
    expect(mocks.readProvider).not.toHaveBeenCalled();
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("does not dispatch an answer stopped before the gateway call", async () => {
    const stop = new AbortController();
    stop.abort();
    const response = await POST(request(undefined, stop.signal));
    expect(response.status).toBe(499);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it.each([false, true])("cancels the provider waiting for headers (Alina voice=%s)", async (alinaVoice) => {
    const { postOpenClawChatCompletion } = await vi.importActual<typeof import("@/lib/openclaw/gateway-client")>("@/lib/openclaw/gateway-client");
    mocks.gateway.mockImplementationOnce(postOpenClawChatCompletion);
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true });
    let providerSignal: AbortSignal | undefined;
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) =>
      new Promise((_resolve, reject) => {
        providerSignal = init?.signal ?? undefined;
        providerSignal!.addEventListener("abort", () => reject(providerSignal!.reason), { once: true });
      }));
    try {
      const stop = new AbortController();
      const pending = POST(request(JSON.stringify({ messages: [{ role: "user", content: "hej" }], alinaVoice }), stop.signal));
      await vi.waitFor(() => expect(providerSignal).toBeDefined());
      stop.abort();
      const response = await pending;
      expect(providerSignal!.aborted).toBe(true);
      expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_STARTED);
      if (alinaVoice) expect(await response.text()).not.toContain("Gateway error");
      else expect(response.status).toBe(499);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally { provider.mockRestore(); }
  });

  it("cancels Alina's provider when the response is cancelled before gateway headers", async () => {
    const { postOpenClawChatCompletion } = await vi.importActual<typeof import("@/lib/openclaw/gateway-client")>("@/lib/openclaw/gateway-client");
    mocks.gateway.mockImplementationOnce(postOpenClawChatCompletion);
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true });
    let providerSignal: AbortSignal | undefined;
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) =>
      new Promise((_resolve, reject) => {
        providerSignal = init?.signal ?? undefined;
        providerSignal!.addEventListener("abort", () => reject(providerSignal!.reason), { once: true });
      }));
    try {
      const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "hej" }], alinaVoice: true })));
      await response.body!.cancel("user stopped");
      expect(providerSignal!.aborted).toBe(true);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally { provider.mockRestore(); }
  });

  it("cancels an already streaming Alina provider without turning stop into a gateway error", async () => {
    const { postOpenClawChatCompletion } = await vi.importActual<typeof import("@/lib/openclaw/gateway-client")>("@/lib/openclaw/gateway-client");
    mocks.gateway.mockImplementationOnce(postOpenClawChatCompletion);
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true });
    const stop = new AbortController();
    let providerSignal: AbortSignal | undefined;
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      providerSignal = init?.signal ?? undefined;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hej"}}]}\n\n'));
          providerSignal!.addEventListener("abort", () => controller.error(providerSignal!.reason), { once: true });
        },
      }));
    });
    try {
      const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "hej" }], alinaVoice: true }), stop.signal));
      const reader = response.body!.getReader();
      await reader.read(); // Alina's initial heartbeat precedes provider bytes.
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("Hej");
      stop.abort();
      expect(await reader.read()).toEqual({ value: undefined, done: true });
      expect(providerSignal!.aborted).toBe(true);
      expect(provider).toHaveBeenCalledTimes(1);
      reader.releaseLock();
    } finally { provider.mockRestore(); }
  });
});

it("returns simple arithmetic through Alina's normal stream without a gateway call", async () => {
  const messages = [{role: "user", content: "Vad är 2+2?"}];
  mocks.studio.mockReturnValue(true);
  mocks.admin.mockResolvedValue({ok: true});
  mocks.validateMessages.mockReturnValue({ok: true, messages});
  const response = await POST(request(JSON.stringify({messages, alinaVoice: true})));
  expect(await response.text()).toBe('data: {"choices":[{"delta":{"content":"Det blir 4."}}]}\n\ndata: [DONE]\n\n');
  expect(mocks.gateway).not.toHaveBeenCalled();
  expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
});

it("signals the voice format on a source answer and keeps citations in the written section", async () => {
  mocks.studio.mockReturnValueOnce(true);
  mocks.admin.mockResolvedValueOnce({ok: true});
  mocks.answerReadTask.mockResolvedValueOnce(Response.json({answer: "En lång text.\n[ALINA-TAL] Slutsatsen.", sources: ["https://example.org/"]}));
  const response = await POST(request(JSON.stringify({messages: [{role: "user", content: "Sök på webben."}], alinaVoice: true, readTask: {search: true}})));
  expect(response.headers.get("x-alina-speech")).toBe("1");
  expect(response.headers.has("x-alina-lane")).toBe(false);
  const line = (await response.text()).split("\n")[0].slice("data: ".length);
  expect(JSON.parse(line).choices[0].delta.content).toBe("En lång text.\n\nKällor:\nhttps://example.org/\n\n[ALINA-TAL]\nSlutsatsen.");
});

it("sends the gateway an accurate Auto role and movable builder views", async () => {
  const response = await POST(request());
  expect(response.status).toBe(200);
  const call = mocks.gateway.mock.calls[0]?.[0] as {
    body: { messages: { role: string; content: string }[] };
  };
  const systemPrompt = call.body.messages.filter((message) => message.role === "system")
    .map((message) => message.content).join("\n");
  expect(systemPrompt).toContain("Agerar direkt");
  expect(systemPrompt).toContain("snabbändring eller byggkommando");
  expect(systemPrompt).toContain("fria kort");
  expect(systemPrompt).toContain("Bygglogg");
  expect(systemPrompt).not.toContain("rena byggordrar går direkt till byggmotorn");
  expect(systemPrompt).not.toContain("Builder-vyn har tre kolumner");
});

function gatewaySystem(): string[] {
  const call = mocks.gateway.mock.calls[0]?.[0] as {
    body: { messages: { role: string; content: string }[] };
  };
  return call.body.messages.filter((message) => message.role === "system").map(({ content }) => content);
}

const ownedVersion = { chat: { id: "my-chat" }, version: { id: "v1", files_revision: "a".repeat(32) } };

function ownedRequest(content: string, extra: Record<string, unknown> = {}, history: { role: string; content: string }[] = []) {
  const messages = [...history, { role: "user", content }];
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  mocks.latestVersion.mockResolvedValueOnce(ownedVersion);
  return request(JSON.stringify({ messages, context: { chatId: "my-chat", page: "builder" }, ...extra }));
}

it.each([
  [{ any: false, armedAutonomy: false }],
  [{ any: true, armedAutonomy: true }],
])("describes propose_components to an owner-verified chat regardless of powers (%o)", async (powers) => {
  mocks.powers = powers;
  await POST(ownedRequest("Kan du göra prisdelen tydligare?", { powers: ["armed_autonomy"] }));
  const system = gatewaySystem();
  expect(system).toContain(buildComponentProposalSystemPrompt());
  expect(system.includes("EDIT-PROMPT")).toBe(powers.any);
});

it("tells the agent which saved pictures follow its next build order, and drops addresses on other hosts", async () => {
  const saved = "https://store.public.blob.vercel-storage.com/kallbild.jpg";
  await POST(ownedRequest("ja", { carriedSourceImages: [
    { url: saved, fromPage: "https://www.dg97.se/" },
    { url: "https://evil.example/bild.jpg", fromPage: "https://www.dg97.se/" },
  ] }));
  const note = gatewaySystem().find((content) => content.startsWith("[SPARADE BILDER SOM FÖLJER MED NÄSTA BYGGE]"));
  expect(note).toContain(JSON.stringify([{ url: saved, fromPage: "https://www.dg97.se/" }]));
  expect(note).toContain("be inte kunden ladda upp dem igen");
  expect(note).not.toContain("evil.example");
});

it("adds no note about saved pictures when none waits", async () => {
  await POST(ownedRequest("ja", { carriedSourceImages: [{ url: "https://evil.example/bild.jpg", fromPage: "https://www.dg97.se/" }] }));
  expect(gatewaySystem().some((content) => content.includes("SPARADE BILDER"))).toBe(false);
});

describe("PR-10: Alina's word shortcuts and the context/model shadow", () => {
  const TOOLS_KEY = "SAJTMASKIN_MATCH_ALINA_TOOLS";
  const CONTEXT_KEY = "SAJTMASKIN_MATCH_ALINA_CONTEXT_MODEL";
  const spyOnInfo = () => vi.spyOn(console, "info").mockImplementation(() => {});
  let info: ReturnType<typeof spyOnInfo> | undefined;
  const spyInfo = () => (info = spyOnInfo());
  const diffLogs = () =>
    (info?.mock.calls ?? []).filter(([message]) => message === "[interpretation] diff").map(([, payload]) => payload);
  afterEach(() => {
    delete process.env[TOOLS_KEY];
    delete process.env[CONTEXT_KEY];
    info?.mockRestore();
    info = undefined;
  });

  it("keeps today's path in keyword: the domain shortcut runs and nothing is logged", async () => {
    spyInfo();
    mocks.domainAdvice.mockResolvedValueOnce("[DOMÄNRÅD]");
    await POST(ownedRequest("Är bageriet.se ledig?"));
    expect(mocks.domainAdvice).toHaveBeenCalledWith("Är bageriet.se ledig?", "my-chat", "reader");
    expect(gatewaySystem()).toContain("[DOMÄNRÅD]");
    expect(diffLogs()).toEqual([]);
  });

  it("runs the domain shortcut in shadow and logs that it went before Alina", async () => {
    process.env[TOOLS_KEY] = "shadow";
    spyInfo();
    mocks.domainAdvice.mockResolvedValueOnce("[DOMÄNRÅD]");
    await POST(ownedRequest("Är bageriet.se ledig?"));
    expect(gatewaySystem()).toContain("[DOMÄNRÅD]");
    expect(diffLogs()).toEqual([expect.objectContaining({ point: "alinaTools", keywordOnly: ["check_domain"] })]);
  });

  it("lets Alina check the domain herself in interpretation", async () => {
    process.env[TOOLS_KEY] = "interpretation";
    await POST(ownedRequest("Är bageriet.se ledig?"));
    expect(mocks.domainAdvice).not.toHaveBeenCalled();
    expect(gatewaySystem()).toContain(buildOpenClawWebLookupSystemPrompt());
  });

  it.each<[Record<string, unknown>, boolean]>([
    [{ search: true }, false],
    // The read task answers a turn with an attachment and only searches when
    // `search` is set, so the search stays (Codex P2 on #2067).
    [{ search: true, attachmentIds: [42] }, true],
  ])("in interpretation in an owned builder chat, the read task %o keeps its word search: %s", async (readTask, kept) => {
    process.env[TOOLS_KEY] = "interpretation";
    mocks.latestVersion.mockResolvedValue(ownedVersion);
    mocks.answerReadTask.mockResolvedValueOnce(Response.json({ answer: "En stol.", sources: [] }));
    const messages = [{ role: "user", content: "Sök på webben efter bagerier i Malmö" }];
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
    await POST(request(JSON.stringify({ messages, context: { chatId: "my-chat", page: "builder" }, readTask })));
    if (kept) {
      expect(mocks.answerReadTask).toHaveBeenCalledWith(expect.any(Request), readTask, messages[0].content, expect.any(Object));
      expect(mocks.gateway).not.toHaveBeenCalled();
    } else {
      expect(mocks.answerReadTask).not.toHaveBeenCalled();
      expect(mocks.gateway).toHaveBeenCalledOnce();
    }
  });

  it("keeps the word search where Alina has no search tool (the voice lane)", async () => {
    process.env[TOOLS_KEY] = "interpretation";
    mocks.studio.mockReturnValueOnce(true);
    mocks.admin.mockResolvedValueOnce({ ok: true });
    mocks.answerReadTask.mockResolvedValueOnce(Response.json({ answer: "Svar.", sources: [] }));
    await POST(request(JSON.stringify({ messages: [{ role: "user", content: "Sök på webben." }], alinaVoice: true, readTask: { search: true } })));
    expect(mocks.answerReadTask).toHaveBeenCalledWith(expect.any(Request), { search: true }, "hej", expect.any(Object));
  });

  it("logs the context/model shadow and leaves the turn as it was", async () => {
    process.env[CONTEXT_KEY] = "shadow";
    spyInfo();
    await POST(ownedRequest("Läs koden"));
    expect(mocks.gateway).toHaveBeenCalledOnce();
    expect(diffLogs()).toEqual([expect.objectContaining({
      point: "alinaContextModel",
      source: "fallback",
      keywordOnly: ["context:none"],
      interpretationOnly: ["context:manifest"],
    })]);
  });
});

describe("persisted findings for an owner-verified chat", () => {
  const findings = "[BUGGFYND] Senaste fynd.\n- [error|quality-gate] Bygget stoppades\n[/BUGGFYND]";

  it("attaches [BUGGFYND] to a turn with no review word, so Alina can choose request_repair herself", async () => {
    vi.mocked(buildOpenClawReviewContext).mockResolvedValueOnce({
      findings, timeline: "[TIDSLINJE] intern ordning", liveReview: "[LIVE-REVIEW] kritik",
    });
    await POST(ownedRequest("Kan du laga det som är trasigt på startsidan?"));
    expect(buildOpenClawReviewContext).toHaveBeenCalledWith({
      chatId: "my-chat", versionId: "v1", filesRevision: "a".repeat(32),
    });
    const system = gatewaySystem();
    expect(system).toContain(findings);
    expect(system.some((content) => content.includes("request_repair") && content.includes("Låt dem annars ligga"))).toBe(true);
    // Tidslinjen och live-review följer fortfarande sin egen grind.
    expect(system.some((content) => content.includes("[TIDSLINJE]") || content.includes("[LIVE-REVIEW]"))).toBe(false);
  });

  it("adds neither findings nor the background note when the version has no findings", async () => {
    vi.mocked(buildOpenClawReviewContext).mockResolvedValueOnce({ findings: null, timeline: null, liveReview: null });
    await POST(ownedRequest("Vad tycker du om färgerna?"));
    expect(gatewaySystem().some((content) =>
      content.startsWith("[BUGGFYND]") || content.includes("Låt dem annars ligga"))).toBe(false);
  });

  it("reads no findings for a chat the requester does not own", async () => {
    await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "laga felen" }], context: { chatId: "foreign-chat", page: "builder" },
    })));
    expect(buildOpenClawReviewContext).not.toHaveBeenCalled();
    expect(gatewaySystem().some((content) => content.startsWith("[BUGGFYND]"))).toBe(false);
  });
});

it("leaves propose_components out of a chat that is not owner-verified", async () => {
  await POST(request(JSON.stringify({
    messages: [{ role: "user", content: "hej" }], context: { chatId: "foreign-chat", page: "builder" },
  })));
  expect(gatewaySystem()).not.toContain(buildComponentProposalSystemPrompt());
});

it.each([
  "Visa två menyblock för en kvällskrog",
  "Jämför FAQ-alternativ för våra leveransvillkor.",
  "Föreslå ett heroblock från registret för vår reseplattform.",
])("runs a compare turn without edit powers and streams the gateway body through unchanged (%s)", async (content) => {
  mocks.config.editEnabled = true;
  const upstream = 'data: {"choices":[{"delta":{"content":"Här är förslag."}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"<openclaw-action>{\\"type\\":\\"propose_components\\"}</openclaw-action>"}}]}\n\n';
  mocks.gateway.mockResolvedValueOnce({ response: new Response(upstream), route: { lane: "primary" } });
  const response = await POST(ownedRequest(content, { buildConsent: true, assistantMessageId: "assistant-1" }));
  expect(response.status).toBe(200);
  expect(mocks.resolvePowers).toHaveBeenCalledWith(expect.objectContaining({ editEnabled: false }));
  expect(response.headers.has("x-sajtmaskin-registry-advice")).toBe(false);
  // Inget [DONE] uppströms: ett buffrande lager skulle ha lagt till eller skrivit om ramar.
  expect(await response.text()).toBe(upstream);
  const system = gatewaySystem();
  expect(system).toContain(buildComponentProposalSystemPrompt());
  expect(system).not.toContain(REGISTRY_DECLINE_PROMPT);
});

it.each([
  ["Jämför FAQ-alternativ för våra leveransvillkor.", false],
  ["Lägg till ett stapeldiagram på startsidan.", true],
])("reads the advice mode of a registry-search turn from the question it serves (%s)", async (question, editEnabled) => {
  mocks.config.editEnabled = true;
  const searchTurn = '[Registerträffar] Här är registrens träffar.\n\nSökfras "faq":\n- @shadcnblocks/faq1 | FAQ 1';
  await POST(ownedRequest(searchTurn, { buildConsent: true }, [
    { role: "user", content: question },
    { role: "assistant", content: "Jag letar i registren." },
  ]));
  expect(mocks.resolvePowers).toHaveBeenCalledWith(expect.objectContaining({ editEnabled }));
  expect(mocks.gateway.mock.calls[0]?.[0].body.messages.at(-1)).toEqual({ role: "user", content: searchTurn });
});

it.each([
  "Nej tack, jag avstår båda",
  "Nej tack, jag vill inte ha något av förslagen.",
])("answers a decline without edit powers and with the decline instruction (%s)", async (content) => {
  mocks.config.editEnabled = true;
  await POST(ownedRequest(content, { buildConsent: true }, [
    { role: "user", content: "Visa två sätt att presentera menyn." },
    { role: "assistant", content: "Här är två förslag." },
  ]));
  expect(mocks.resolvePowers).toHaveBeenCalledWith(expect.objectContaining({ editEnabled: false }));
  expect(gatewaySystem()).toContain(REGISTRY_DECLINE_PROMPT);
  expect(mocks.gateway.mock.calls[0]?.[0].body.messages.at(-1)).toEqual({ role: "user", content });
});

it.each([
  "Visa två menyblock från registret och använd det första på startsidan.",
  "Hitta två menyblock och använd det första på startsidan.",
  "Hitta två menyblock och använd det första i menysektionen.",
  "Hitta två menyblock och använd det första på /meny.",
])("dispatches an explicit registry order to the gateway with build consent (%s)", async (content) => {
  mocks.config.editEnabled = true;
  mocks.powers = { any: true, armedAutonomy: true };
  const response = await POST(ownedRequest(content, { powers: ["armed_autonomy"], buildConsent: true }));
  expect(response.status).toBe(200);
  expect(mocks.gateway).toHaveBeenCalledOnce();
  expect(mocks.resolvePowers).toHaveBeenCalledWith(expect.objectContaining({ editEnabled: true }));
  const system = gatewaySystem();
  expect(system).toContain("CONSENT-YES");
  expect(system).not.toContain(REGISTRY_DECLINE_PROMPT);
  expect(mocks.gateway.mock.calls[0]?.[0].body.messages.at(-1)).toEqual({ role: "user", content });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.powers = { any: false, armedAutonomy: false };
  mocks.config.editEnabled = false;
  mocks.config.debugEnabled = false;
  mocks.admit.mockResolvedValue({ ok: true });
  mocks.lookupChat.mockResolvedValue(null);
  mocks.latestVersion.mockResolvedValue(null);
  mocks.buildContext.mockResolvedValue({ content: "Byggarkontext", codeContextMode: "none" });
  mocks.surfaceStatus.surfaceEnabled = true;
  mocks.withRateLimit.mockImplementation(
    async (_req: Request, _key: string, callback: () => Promise<Response>) => callback(),
  );
  mocks.gateway.mockResolvedValue({
    response: new Response("stream", { status: 200 }),
    route: { lane: "primary" },
  });
  mocks.validateMessages.mockReturnValue({
    ok: true,
    messages: [{ role: "user", content: "hej" }],
  });
});

it("skips builder lookups for a greeting with the editor open", async () => {
  mocks.routingIntent.mockReturnValueOnce("greeting");
  const res = await POST(request(JSON.stringify({
    messages: [{ role: "user", content: "Hur är läget?" }],
    context: { chatId: "my-chat", page: "builder" },
    powers: ["armed_autonomy"],
  })));
  expect(res.status).toBe(200);
  expect(mocks.gateway).toHaveBeenCalledOnce();
  expect(mocks.latestVersion).not.toHaveBeenCalled();
  expect(mocks.buildContext).not.toHaveBeenCalled();
});

it("will neither dispatch stale file bytes nor rebind them to a newer file revision", async () => {
  const filesRevision = "2".repeat(32);
  const owned = { chat: { id: "my-chat" }, version: { id: "v1", files_revision: filesRevision } };
  vi.mocked(getEngineVersionForChatByIdForRequest)
    .mockResolvedValueOnce(owned as Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>)
    .mockResolvedValueOnce(owned as Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>);
  const sendReadFilesTurn = (expectedFilesRevision: string) => POST(request(JSON.stringify({
    messages: [{ role: "user", content: "[Filinnehåll] från den lästa revisionen" }],
    context: { chatId: "my-chat", activeVersionId: "v1", expectedFilesRevision },
  })));

  const stale = await sendReadFilesTurn("1".repeat(32));
  expect(stale.status).toBe(409);
  expect(stale.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
  expect(await stale.json()).toMatchObject({ reason: "stale_base_revision" });
  expect(mocks.gateway).not.toHaveBeenCalled();

  const fresh = await sendReadFilesTurn(filesRevision);
  expect(fresh.status).toBe(200);
  expect(fresh.headers.get("x-sajtmaskin-files-revision")).toBe(filesRevision);
  expect(mocks.gateway).toHaveBeenCalledOnce();
});

describe("OpenAI Fast", () => {
  it.each([undefined, "another-chat"])("denies unowned chat %s before inference", async (chatId) => {
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "hej" }], context: { chatId }, fastMode: true,
    })));
    expect(res.status).toBe(403);
    expect(res.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("passes the opt-in for an owned builder chat, including before the first version exists", async () => {
    mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
    mocks.modelRoute.mockReturnValueOnce({ lane: "fast", model: "openclaw:sajtagenten-fast" });
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "hej" }], context: { chatId: "my-chat" }, fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.lookupChat).toHaveBeenCalledTimes(1);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: true }));
  });

  // Koordinatorns beslut 2026-12-10 (alternativ B, #2109 F1): Fast gäller
  // snabbspåret och korta frågor med bara manifest- eller lätt kontext. Hela
  // koden, filinnehåll och alla tunga turer (starka spåret) går på standard.
  it.each([
    ["fast", "ordinary_question"],
    ["balanced", "manifest_context"],
  ])("keeps the opt-in for a %s turn (%s)", async (lane, reason) => {
    mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
    mocks.modelRoute.mockReturnValueOnce({ lane, model: `openclaw:${lane}`, reason });
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Vad kostar en egen domän?" }], context: { chatId: "my-chat" }, fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: true }));
  });

  it.each([
    // The page's code rides along on `light_context` (#2112 F1).
    ["balanced", "light_context"],
    ["strong", "review"],
    ["strong", "full_context"],
    ["strong", "change_request"],
  ])("sends a %s turn (%s) on the standard route despite the opt-in", async (lane, reason) => {
    mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
    mocks.modelRoute.mockReturnValueOnce({ lane, model: `openclaw:${lane}`, reason });
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Granska koden mot standarden" }], context: { chatId: "my-chat" }, fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: false }));
  });

  it("sends a short question on the standard route when the whole code rides along", async () => {
    mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
    mocks.buildContext.mockResolvedValueOnce({ content: "Byggarkontext", codeContextMode: "manifest", fullCode: "small_site" });
    mocks.modelRoute.mockReturnValueOnce({ lane: "balanced", model: "openclaw:balanced", reason: "manifest_context" });
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Vad kostar en egen domän?" }], context: { chatId: "my-chat" }, fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: false }));
  });

  it("sends a file-content round on the standard route even if the client asks for Fast", async () => {
    mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
    mocks.modelRoute.mockReturnValueOnce({ lane: "fast", model: "openclaw:fast", reason: "ordinary_question" });
    const messages = [
      { role: "user", content: "Var ligger kontaktsidan?" },
      { role: "assistant", content: "Jag läser filen." },
      { role: "user", content: "[Filinnehåll]\napp/kontakt/page.tsx\nexport default function Page() {}" },
    ];
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
    const res = await POST(request(JSON.stringify({
      messages,
      context: { chatId: "my-chat" },
      fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: false }));
  });
});

describe("POST /api/openclaw/chat dispatch receipt", () => {
  it.each([true, false])("adds hosted voice only for a lab administrator (admin=%s)", async ok => {
    mocks.studio.mockReturnValueOnce({ origin: "https://studio.example" });
    mocks.admin.mockResolvedValueOnce(ok ? { ok, user: { id: "owner-1", name: "Eva" } } : { ok, response: new Response(null, { status: 403 }) });
    mocks.modelRoute.mockReturnValueOnce({ lane: "strong", agentId: "sajtagenten", model: "openclaw:sajtagenten", reason: "review" });
    const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "hej" }], alinaVoice: true })));
    expect(response.headers.has("x-alina-lane")).toBe(ok);
    if (ok) {
      expect(mocks.gateway.mock.calls[0][0].route.agentId).toBe("alina-init");
      expect(JSON.stringify(mocks.gateway.mock.calls[0][0].body.messages)).toContain("[ALINA-TAL]");
    } else {
      expect(response.status).toBe(403);
      expect(mocks.gateway).not.toHaveBeenCalled();
    }
    await response.text();
  });
  it.each([
    ["accounts", { id: "reader", name: "Anna" }, true],
    ["accounts", null, false],
    ["admin", { id: "reader", name: "Anna" }, false],
  ])("adds hosted voice per ALINA_AVATAR_AUDIENCE=%s (H30, signed in=%j)", async (audience, user, voiced) => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
    try {
      vi.mocked(getCurrentUser).mockResolvedValueOnce(user as Awaited<ReturnType<typeof getCurrentUser>>);
      mocks.studio.mockReturnValueOnce({ origin: "https://studio.example" });
      if (!voiced) mocks.admin.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: user ? 403 : 401 }) });
      const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "hej" }], alinaVoice: true })));
      expect(response.headers.has("x-alina-lane")).toBe(voiced);
      expect(mocks.admin).toHaveBeenCalledTimes(voiced ? 0 : 1);
      if (voiced) expect(JSON.stringify(mocks.gateway.mock.calls[0][0].body.messages)).toContain("[ALINA-TAL]");
      else expect(response.status).toBe(user ? 403 : 401);
      await response.text();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("binds Alina to the verified owner, project, chat, and saved business", async () => {
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true, user: { id: "owner-1", name: "Eva", email: "private@example.test" } });
    mocks.routingIntent.mockReturnValueOnce("greeting");
    // The conversation key goes with `alina-init`, the voice track's strong lane.
    mocks.modelRoute.mockReturnValueOnce({ lane: "strong", agentId: "sajtagenten", model: "openclaw:sajtagenten", reason: "review" });
    mocks.lookupChat.mockResolvedValueOnce({ id: "chat-1", project_id: "p1", orchestration_snapshot: { briefSummary: { brandName: "Ateljén" } } });
    mocks.lookupProject.mockResolvedValueOnce({ name: "Kunduppdrag" });
    const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "Hej" }], alinaVoice: true, context: { chatId: "chat-1" } })));
    await response.text();
    const sent = mocks.gateway.mock.calls[0][0];
    expect(sent.body.user).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(JSON.stringify(sent.body.messages)).toContain("Ateljén");
    expect(JSON.stringify(sent.body.messages)).toContain("Eva");
    expect(JSON.stringify(sent.body.messages)).not.toContain("private@example.test");
    mocks.lookupChat.mockResolvedValueOnce(null);
    const denied = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "Hej" }], alinaVoice: true, context: { chatId: "foreign" } })));
    expect(denied.status).toBe(403);
    expect(mocks.gateway).toHaveBeenCalledTimes(1);
  });
  it.each([403, 429, 503])(
    "certifierar limiter-svar %s som not-started",
    async (status) => {
      mocks.withRateLimit.mockResolvedValueOnce(new Response("blocked", { status }));

      const response = await POST(request());

      expect(response.status).toBe(status);
      expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(
        OPENCLAW_DISPATCH_NOT_STARTED,
      );
      expect(mocks.gateway).not.toHaveBeenCalled();
    },
  );

  it("certifierar tidigt disabled-svar som not-started", async () => {
    mocks.surfaceStatus.surfaceEnabled = false;

    const response = await POST(request());

    expect(response.status).toBe(503);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(
      OPENCLAW_DISPATCH_NOT_STARTED,
    );
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("certifierar invalid JSON som not-started", async () => {
    const response = await POST(request("{"));

    expect(response.status).toBe(400);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(
      OPENCLAW_DISPATCH_NOT_STARTED,
    );
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("certifierar ogiltiga meddelanden som not-started", async () => {
    mocks.validateMessages.mockReturnValueOnce({ ok: false, error: "Invalid messages" });

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(
      OPENCLAW_DISPATCH_NOT_STARTED,
    );
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("markerar gatewayanrop som started även när gatewayen kastar", async () => {
    mocks.gateway.mockRejectedValueOnce(new TypeError("network failed"));

    const response = await POST(request());

    expect(response.status).toBe(502);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_STARTED);
    expect(mocks.gateway).toHaveBeenCalledTimes(1);
  });

  it("markerar ett framgångsrikt gatewayanrop som started", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_STARTED);
    expect(mocks.gateway).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/openclaw/chat byggmedgivande", () => {
  function systemContents(): string[] {
    const call = mocks.gateway.mock.calls[0]?.[0] as { body: { messages: { role: string; content: string }[] } };
    return call.body.messages.filter((m) => m.role === "system").map((m) => m.content);
  }

  function body(extra: Record<string, unknown>) {
    return JSON.stringify({ messages: [{ role: "user", content: "hej" }], ...extra });
  }

  it.each([
    [true, "CONSENT-YES"],
    [false, "CONSENT-NO"],
    ["true", "CONSENT-NO"],
    [undefined, "CONSENT-NO"],
  ] as const)("säger sanningen om turen när direktbygg är beviljat (buildConsent=%s)", async (buildConsent, expected) => {
    mocks.powers = { any: true, armedAutonomy: true };

    await POST(request(body({ buildConsent })));

    const system = systemContents();
    expect(system).toContain("EDIT-PROMPT");
    expect(system).toContain(expected);
  });

  // Snabbändringar körs också direkt under medgivande (ägarbeslut 2026-11-20),
  // så även en chatt med bara den befogenheten får veta vad turen tillåter.
  it("säger sanningen om turen när bara snabbändringar är beviljade", async () => {
    mocks.powers = { any: true, armedAutonomy: false, quickEdit: true };

    await POST(request(body({ buildConsent: true })));

    const system = systemContents();
    expect(system).toContain("EDIT-PROMPT");
    expect(system).toContain("CONSENT-YES");
  });

  it("nämner inget byggmedgivande utan en redigeringsbefogenhet", async () => {
    mocks.powers = { any: false, armedAutonomy: false, quickEdit: false };

    await POST(request(body({ buildConsent: true })));

    const system = systemContents();
    expect(system).not.toContain("EDIT-PROMPT");
    expect(system.some((content) => content.startsWith("CONSENT"))).toBe(false);
  });
});

it("visar deklarerade tabellfält från Alinas ägarverifierade byggarversion", async () => {
  const messages = [
    { role: "user", content: "Vilka databastabeller deklarerar den här versionen?" },
  ];
  mocks.studio.mockReturnValueOnce(true);
  mocks.admin.mockResolvedValueOnce({ ok: true, user: { id: "owner", name: "Eva" } });
  mocks.lookupChat.mockResolvedValue({ id: "chat", project_id: "project" });
  mocks.lookupProject.mockResolvedValueOnce({ name: "Ateljén" });
  mocks.routingIntent.mockReturnValueOnce("question");
  // The version-bound conversation key goes with `alina-init` (the voice track's strong lane).
  mocks.modelRoute.mockReturnValueOnce({ lane: "strong", agentId: "sajtagenten", model: "openclaw:sajtagenten", reason: "full_context" });
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  mocks.latestVersion.mockResolvedValueOnce({
    chat: { id: "chat", project_id: "project" },
    version: {
      id: "v3",
      files_revision: "rev-3",
      chat_id: "chat",
      version_number: 3,
      lifecycle_stage: "design",
      verification_state: "pending",
      files_json: JSON.stringify([
        {
          path: "lib/db/schema.ts",
          content:
            'import {pgTable,text} from "drizzle-orm/pg-core"; export const work=pgTable("work",{title:text("title").default("private-row")})',
        },
      ]),
    },
  });
  const response = await POST(
    request(JSON.stringify({ messages, alinaVoice: true, context: { chatId: "chat" } })),
  );
  expect(response.status).toBe(200);
  expect(mocks.gateway.mock.calls[0][0].body.user).toBe(
    alinaConversation("owner", "builder", "owned-project", "project", "chat", "v3", "rev-3"),
  );
  const prompt = mocks.gateway.mock.calls[0][0].body.messages
    .map((m: { content: string }) => m.content)
    .join("\n");
  expect(prompt).toContain('"name":"work","modelFields":["title"]');
  expect(prompt).toContain('"id":"v3"');
  expect(prompt).not.toContain("private-row");
});

it("ger Alina första byggets sidförslag ur den ägarverifierade chatten, utom sidor som redan finns", async () => {
  // Ägarbeslut 2026-12-10: the suggestions saved on the chat's snapshot reach Alina.
  const messages = [{ role: "user", content: "Vad kan vi lägga till?" }];
  mocks.studio.mockReturnValueOnce(true);
  mocks.admin.mockResolvedValueOnce({ ok: true, user: { id: "owner", name: "Eva" } });
  mocks.lookupChat.mockResolvedValue({ id: "chat", project_id: "project" });
  mocks.lookupProject.mockResolvedValueOnce({ name: "Ateljén" });
  mocks.routingIntent.mockReturnValueOnce("question");
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  mocks.latestVersion.mockResolvedValueOnce({
    chat: {
      id: "chat",
      project_id: "project",
      orchestration_snapshot: {
        suggestedPages: [
          { path: "/tjanster", name: "Tjänster", summary: "Tjänsterna.", anchor: "tjanster" },
          { path: "/kontakt", name: "Kontakt", summary: "Kontakten.", anchor: "kontakt" },
        ],
      },
    },
    version: {
      id: "v1",
      files_revision: "rev-1",
      chat_id: "chat",
      version_number: 1,
      lifecycle_stage: "design",
      verification_state: "pending",
      files_json: JSON.stringify([
        { path: "app/page.tsx", content: "export default function P() { return null; }" },
        { path: "app/kontakt/page.tsx", content: "export default function K() { return null; }" },
      ]),
    },
  });
  const response = await POST(request(JSON.stringify({ messages, alinaVoice: true, context: { chatId: "chat" } })));
  expect(response.status).toBe(200);
  const prompt = mocks.gateway.mock.calls[0][0].body.messages
    .map((m: { content: string }) => m.content)
    .join("\n");
  expect(prompt).toContain("Sidförslag från sajtens första bygge");
  expect(prompt).toContain("Bygg en ny sida på /tjanster. Flytta innehållet från avsnittet #tjanster");
  expect(prompt).not.toContain('"path":"/kontakt"');
});

describe("Alinas kostnadsskydd (H04, ägarbeslut 2026-12-06)", () => {
  function guestRequest(content: string) {
    vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
    const messages = [{ role: "user", content }];
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
    return request(JSON.stringify({ messages }));
  }

  it("H04: sends a guest's review question to the light lane with routing off and no debug context", async () => {
    mocks.routingIntent.mockReturnValueOnce("review");
    mocks.config.debugEnabled = true;
    const response = await POST(guestRequest("Granska koden i hela projektet."));
    expect(response.status).toBe(200);
    expect(mocks.gateway.mock.calls[0][0].route).toEqual(OPENCLAW_GUEST_ROUTE);
    expect(OPENCLAW_GUEST_ROUTE).toMatchObject({ lane: "fast", agentId: "sajtagenten-fast" });
    expect(gatewaySystem().some((content) => content.includes("Internt läge: DEBUG"))).toBe(false);
    expect(mocks.admit).toHaveBeenCalledWith(expect.any(Request), null);
  });

  it("H04: answers a guest over a daily cap with the sign-in copy and no gateway call", async () => {
    const message = "Du har använt dagens gratisfrågor till Alina. Logga in för att fortsätta chatta.";
    mocks.admit.mockResolvedValueOnce({ ok: false, status: 429, message });
    const response = await POST(guestRequest("Hej"));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: message, code: "chat_limit" });
    expect(response.headers.get(OPENCLAW_DISPATCH_HEADER)).toBe(OPENCLAW_DISPATCH_NOT_STARTED);
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("H04: refuses a guest question over 2 000 characters before counting it", async () => {
    const response = await POST(guestRequest("a".repeat(2_001)));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: OPENCLAW_GUEST_TOO_LONG_COPY, code: "chat_limit" });
    expect(mocks.admit).not.toHaveBeenCalled();
    expect(mocks.gateway).not.toHaveBeenCalled();
  });

  it("H04: sends a guest only the newest 12 messages", async () => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
    const messages = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `meddelande ${index}`,
    }));
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
    await POST(request(JSON.stringify({ messages })));
    const sent = mocks.gateway.mock.calls[0][0].body.messages.filter(
      (message: { role: string }) => message.role !== "system",
    );
    expect(sent).toEqual(messages.slice(-12));
  });

  it("H04: keys a signed-in turn's per-minute limit and daily cap on the account", async () => {
    await POST(request());
    expect(mocks.withRateLimit).toHaveBeenCalledWith(
      expect.any(Request), "openclaw:chat", expect.any(Function), { userId: "reader" },
    );
    expect(mocks.admit).toHaveBeenCalledWith(expect.any(Request), "reader");
    expect(mocks.gateway.mock.calls[0][0].route).not.toEqual(OPENCLAW_GUEST_ROUTE);
  });

  it("H04: asks the gateway for usage and writes the turn to llm_usage with lane and tokens", async () => {
    const upstream =
      'data: {"choices":[{"index":0,"delta":{"content":"Hej!"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}\n\n' +
      "data: [DONE]\n\n";
    mocks.gateway.mockResolvedValueOnce({ response: new Response(upstream), route: OPENCLAW_GUEST_ROUTE });
    const response = await POST(guestRequest("Hej"));
    expect(mocks.gateway.mock.calls[0][0].body.stream_options).toEqual({ include_usage: true });
    expect(await response.text()).toBe(upstream);
    expect(recordLlmUsage).toHaveBeenCalledOnce();
    expect(recordLlmUsage).toHaveBeenCalledWith(expect.objectContaining({
      phase: "openclaw",
      workload: "openclaw_chat",
      model: "openclaw:sajtagenten-fast",
      usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 },
      userId: null,
      ok: true,
      meta: expect.objectContaining({ lane: "fast", guest: true, usageReported: true, streamEnd: "done" }),
    }));
  });

  describe("K2 (SM-171): the turn's row names who and what it belongs to", () => {
    const usageStream =
      'data: {"choices":[{"delta":{"content":"Hej!"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}\n\n' +
      "data: [DONE]\n\n";
    const guestSession = "sess_11111111-2222-4333-8444-555555555555";

    function recordedTurn() {
      expect(recordLlmUsage).toHaveBeenCalledOnce();
      return vi.mocked(recordLlmUsage).mock.calls[0][0];
    }

    it("ties a signed-in builder turn to its verified chat, project and version, keeping the version out of billing", async () => {
      mocks.gateway.mockResolvedValueOnce({ response: new Response(usageStream), route: OPENCLAW_GUEST_ROUTE });
      const messages = [{ role: "user", content: "Vad står i sidfoten?" }];
      mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
      mocks.latestVersion.mockResolvedValueOnce({
        ...ownedVersion,
        chat: { ...ownedVersion.chat, project_id: "proj-1" },
      });
      const response = await POST(request(JSON.stringify({ messages, context: { chatId: "my-chat", page: "builder" } })));
      await response.text();
      const row = recordedTurn();
      expect(row).toMatchObject({
        userId: "reader",
        chatId: "my-chat",
        meta: expect.objectContaining({ projectId: "proj-1", versionId: "v1", guest: false }),
      });
      // A `version_id` would put Alina's free turn in the version's generation billing.
      expect(row.versionId).toBeUndefined();
    });

    it("ties a greeting in the builder to the chat once the tenant check passes", async () => {
      mocks.routingIntent.mockReturnValueOnce("greeting");
      mocks.lookupChat.mockResolvedValueOnce({ id: "my-chat", project_id: "proj-1" });
      const messages = [{ role: "user", content: "Hej" }];
      mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
      const response = await POST(request(JSON.stringify({ messages, context: { chatId: "my-chat" } })));
      await response.text();
      expect(mocks.lookupChat).toHaveBeenCalledWith(expect.any(Request), "my-chat");
      expect(recordedTurn()).toMatchObject({ chatId: "my-chat", meta: expect.objectContaining({ projectId: "proj-1" }) });
    });

    it("names no chat the requester could not be verified to own", async () => {
      mocks.routingIntent.mockReturnValueOnce("greeting");
      mocks.lookupChat.mockResolvedValueOnce(null);
      const messages = [{ role: "user", content: "Hej" }];
      mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
      const response = await POST(request(JSON.stringify({ messages, context: { chatId: "someone-elses-chat" } })));
      await response.text();
      expect(recordedTurn()).toMatchObject({ chatId: null });
    });

    it("gives a guest turn the guest's session id, in the tenant layer's form", async () => {
      vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
      mocks.gateway.mockResolvedValueOnce({ response: new Response(usageStream), route: OPENCLAW_GUEST_ROUTE });
      const messages = [{ role: "user", content: "Hej" }];
      mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
      const response = await POST(new NextRequest("http://localhost/api/openclaw/chat", {
        method: "POST",
        body: JSON.stringify({ messages }),
        headers: { cookie: `sajtmaskin_session=${guestSession}` },
      }));
      await response.text();
      expect(recordedTurn()).toMatchObject({
        userId: `guest:${guestSession}`,
        sessionId: guestSession,
        meta: expect.objectContaining({ guest: true }),
      });
    });
  });

  it("SKISSREF: tells Alina the open version is the draft only from the server-verified version, never from the client", async () => {
    // The client claims a draft on a built version: no draft line.
    await POST(ownedRequest("Vad är det här?", {
      context: { chatId: "my-chat", page: "builder", draftVersion: true, editKind: "kostnadsfri_draft" },
      draftVersion: true,
    }));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ draftVersion: false }));

    // The verified open version is the draft: the line, whatever the client says.
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages: [{ role: "user", content: "Vad är det här?" }] });
    mocks.latestVersion.mockResolvedValueOnce({ ...ownedVersion, version: { ...ownedVersion.version, edit_kind: "kostnadsfri_draft" } });
    await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Vad är det här?" }],
      context: { chatId: "my-chat", page: "builder", draftVersion: false },
    })));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ draftVersion: true }));
  });

  describe("registrets adress (ägarbeslut 2026-12-12)", () => {
    const registered = { street: "Kistagången 12", postalCode: "164 40", city: "Kista" };
    const campaignAccount = { id: "campaign-1", provider: "kostnadsfri" } as Awaited<ReturnType<typeof getCurrentUser>>;
    const campaignVersion = { chat: { id: "my-chat", project_id: "proj-c" }, version: { id: "v1", files_revision: "a".repeat(32) } };
    const turn = (extra: Record<string, unknown> = {}) => {
      const messages = [{ role: "user", content: "Var ligger vi bäst till?" }];
      mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
      return POST(request(JSON.stringify({ messages, context: { chatId: "my-chat", page: "builder" }, ...extra })));
    };

    it("reads it on the server for the campaign account's owner-verified chat and hands it to the context", async () => {
      vi.mocked(getCurrentUser).mockResolvedValueOnce(campaignAccount);
      mocks.latestVersion.mockResolvedValueOnce(campaignVersion);
      mocks.registerAddress.mockResolvedValueOnce(registered);
      await turn();
      expect(mocks.registerAddress).toHaveBeenCalledWith({ projectId: "proj-c", chatId: "my-chat", userId: "campaign-1" });
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: registered }));
    });

    // Dokument 06 §3: continuity when the company saves the campaign account. The
    // binding moves to the company's own account, which the server read checks.
    it("keeps reading it for the company's own account after the campaign account is saved", async () => {
      const ownAccount = { id: "company-own", provider: "email" } as Awaited<ReturnType<typeof getCurrentUser>>;
      vi.mocked(getCurrentUser).mockResolvedValueOnce(ownAccount);
      mocks.latestVersion.mockResolvedValueOnce(campaignVersion);
      mocks.registerAddress.mockResolvedValueOnce(registered);
      await turn();
      expect(mocks.registerAddress).toHaveBeenCalledWith({ projectId: "proj-c", chatId: "my-chat", userId: "company-own" });
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: registered }));
    });

    it("gives an account without the invitation's binding nothing, and never takes the client's address", async () => {
      // An ordinary signed-in account: the server's read answers null for it.
      mocks.latestVersion.mockResolvedValueOnce(campaignVersion);
      mocks.registerAddress.mockResolvedValueOnce(null);
      await turn({ context: { chatId: "my-chat", page: "builder", registerAddress: registered, streetAddress: "Kistagången 12" } });
      expect(mocks.registerAddress).toHaveBeenCalledWith({ projectId: "proj-c", chatId: "my-chat", userId: "reader" });
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: null }));
    });

    it("makes no read for an unowned chat or the voice track", async () => {
      // The campaign account names a chat it does not own: the tenant check fails first.
      vi.mocked(getCurrentUser).mockResolvedValueOnce(campaignAccount);
      mocks.latestVersion.mockResolvedValueOnce(null);
      await turn();
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: null }));

      // The voice track keeps a lasting session on the gateway.
      mocks.studio.mockReturnValue(true);
      mocks.admin.mockResolvedValue({ ok: true, user: campaignAccount });
      mocks.lookupChat.mockResolvedValueOnce({ id: "my-chat", project_id: "proj-c" });
      mocks.lookupProject.mockResolvedValueOnce({ name: "Kunduppdrag" });
      vi.mocked(getCurrentUser).mockResolvedValueOnce(campaignAccount);
      mocks.latestVersion.mockResolvedValueOnce(campaignVersion);
      const calls = mocks.buildContext.mock.calls.length;
      expect((await turn({ alinaVoice: true })).status).toBe(200);
      expect(mocks.buildContext).toHaveBeenCalledTimes(calls + 1);
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: null }));

      expect(mocks.registerAddress).not.toHaveBeenCalled();
    });

    it("answers without the address when the read fails", async () => {
      vi.mocked(getCurrentUser).mockResolvedValueOnce(campaignAccount);
      mocks.latestVersion.mockResolvedValueOnce(campaignVersion);
      mocks.registerAddress.mockRejectedValueOnce(new Error("db down"));
      const response = await turn();
      expect(response.status).toBe(200);
      expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ registerAddress: null }));
    });
  });

  it("H23: offers the whole small site only to a signed-in owner", async () => {
    await POST(ownedRequest("Vad står det i sidfoten?"));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ smallSiteFullCode: true }));
    vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages: [{ role: "user", content: "Vad står det i sidfoten?" }] });
    await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Vad står det i sidfoten?" }],
      context: { chatId: "my-chat", page: "builder" },
    })));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ smallSiteFullCode: false }));
  });

  it("ALINABILD: promises view_page only to a signed-in owner outside the voice track", async () => {
    await POST(ownedRequest("Hur ser om oss-sidan ut?"));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ navigate: true, pageViews: true }));

    vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
    await POST(ownedRequest("Hur ser om oss-sidan ut?"));
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ navigate: true, pageViews: false }));

    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true, user: { id: "owner-1", name: "Eva" } });
    mocks.lookupChat.mockResolvedValueOnce({ id: "my-chat", project_id: "p1" });
    mocks.lookupProject.mockResolvedValueOnce({ name: "Kunduppdrag" });
    const calls = mocks.buildContext.mock.calls.length;
    const voice = await POST(ownedRequest("Hur ser om oss-sidan ut?", { alinaVoice: true }));
    expect(voice.status).toBe(200);
    expect(mocks.buildContext).toHaveBeenCalledTimes(calls + 1);
    expect(mocks.buildContext).toHaveBeenLastCalledWith(expect.objectContaining({ navigate: true, pageViews: false }));
  });

  it("H23: sends no read result next to the whole code and logs the turn's code context", async () => {
    mocks.buildContext.mockResolvedValueOnce({
      content: "[GENERERADE FILER — hela koden]", codeContextMode: "manifest", fullCode: "small_site",
    });
    const readTurn = `[Filinnehåll] Här är innehållet.\n\n--- app/page.tsx ---\n${"x".repeat(2_000)}`;
    const history = [
      { role: "user", content: "Vad står det i sidfoten?" },
      { role: "assistant", content: "Jag tittar i app/page.tsx." },
    ];
    const response = await POST(ownedRequest(readTurn, {}, history));
    await response.text();
    const sent = mocks.gateway.mock.calls[0][0].body.messages.filter((message: { role: string }) => message.role !== "system");
    expect(sent.slice(0, 2)).toEqual(history);
    expect(sent[2].content).toMatch(/^\[Filinnehåll\] Läsrunda rensad .* Du läste: app\/page\.tsx\. Hela koden finns under \[GENERERADE FILER\]/);
    expect(recordLlmUsage).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ codeContext: "small_site_full" }),
    }));
  });

  it("H04: still counts a turn per lane when the gateway sends no usage", async () => {
    mocks.gateway.mockResolvedValueOnce({
      response: new Response('data: {"choices":[{"delta":{"content":"Hej"}}]}\n\n'),
      route: OPENCLAW_GUEST_ROUTE,
    });
    const response = await POST(guestRequest("Hej"));
    await response.text();
    expect(recordLlmUsage).toHaveBeenCalledWith(expect.objectContaining({
      retainWithoutTokens: true,
      usage: undefined,
      meta: expect.objectContaining({ lane: "fast", usageReported: false, streamEnd: "closed" }),
    }));
  });
});

// Ägarbeslut 2026-12-12: röstspåret väljer spår per tur. Tunga frågor om
// problem och kod på `alina-init`, vardagligt tal på de lätta spåren.
describe("voice track lane per turn (2026-12-12)", () => {
  const FAST = { lane: "fast", agentId: "sajtagenten-fast", model: "openclaw:sajtagenten-fast", reason: "greeting" };
  const BALANCED = { lane: "balanced", agentId: "sajtagenten-balanced", model: "openclaw:sajtagenten-balanced", reason: "manifest_context" };
  const STRONG = { lane: "strong", agentId: "sajtagenten", model: "openclaw:sajtagenten", reason: "review" };

  beforeEach(() => {
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true, user: { id: "owner-1", name: "Eva" } });
    mocks.lookupChat.mockResolvedValue({ id: "chat-1", project_id: "p1" });
    mocks.lookupProject.mockResolvedValue({ name: "Kunduppdrag" });
    mocks.config.modelRoutingEnabled = true;
    // The gateway answers on the route it was given.
    mocks.gateway.mockImplementation(async (params: { route: unknown }) => ({
      response: new Response('data: {"choices":[{"delta":{"content":"Hej"}}]}\n\n'),
      route: params.route,
    }));
  });
  afterEach(() => {
    mocks.config.modelRoutingEnabled = false;
    mocks.studio.mockReset();
    mocks.admin.mockReset();
    mocks.gateway.mockReset();
    // A queued route from a red test must not leak into the next one.
    mocks.modelRoute.mockReset();
    mocks.modelRoute.mockImplementation(() => ({ lane: "primary", model: "test" }));
  });

  async function voiceTurn(content: string, extra: Record<string, unknown> = {}) {
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages: [{ role: "user", content }] });
    const response = await POST(request(JSON.stringify({
      messages: [{ role: "user", content }], alinaVoice: true, context: { chatId: "chat-1" }, ...extra,
    })));
    await response.text();
    expect(mocks.gateway).toHaveBeenCalledOnce();
    return { response, sent: mocks.gateway.mock.calls[0][0], meta: vi.mocked(recordLlmUsage).mock.calls[0]?.[0]?.meta };
  }

  it("answers a greeting on the fast lane without the conversation key", async () => {
    mocks.modelRoute.mockReturnValueOnce(FAST);
    const { response, sent, meta } = await voiceTurn("Hej Alina!");
    expect(sent.route).toMatchObject({ lane: "fast", agentId: "sajtagenten-fast" });
    expect(sent.body).not.toHaveProperty("user");
    expect(sent.fastMode).toBe(false);
    expect(response.headers.get("x-alina-lane")).toBe("fast");
    expect(JSON.stringify(sent.body.messages)).toContain("[ALINA-TAL]");
    expect(meta).toMatchObject({ voice: true, lane: "fast", agentId: "sajtagenten-fast", routeReason: "voice_small_talk" });
    expect(meta).not.toHaveProperty("conversationId");
  });

  it("sends a debugging or code question to alina-init with the conversation key", async () => {
    mocks.modelRoute.mockReturnValueOnce(STRONG);
    const { response, sent, meta } = await voiceTurn("Sidan kraschar, felsök koden");
    expect(sent.route).toMatchObject({ lane: "strong", agentId: "alina-init", model: "openclaw:alina-init", reason: "review" });
    expect(sent.body.user).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(response.headers.get("x-alina-lane")).toBe("strong");
    expect(meta).toMatchObject({ voice: true, lane: "strong", agentId: "alina-init", conversationId: sent.body.user });
  });

  it("moves small talk with only the file list to the fast lane, and keeps the whole code on balanced", async () => {
    mocks.modelRoute.mockReturnValueOnce(BALANCED);
    mocks.buildContext.mockResolvedValueOnce({ content: "Byggarkontext", codeContextMode: "manifest" });
    const short = await voiceTurn("Tack, vad bra!");
    expect(short.sent.route).toMatchObject({ lane: "fast", agentId: "sajtagenten-fast", reason: "voice_small_talk" });

    mocks.gateway.mockClear();
    vi.mocked(recordLlmUsage).mockClear();
    mocks.modelRoute.mockReturnValueOnce(BALANCED);
    mocks.buildContext.mockResolvedValueOnce({ content: "Byggarkontext", codeContextMode: "manifest", fullCode: "small_site" });
    const withCode = await voiceTurn("Vad står det i sidfoten?");
    expect(withCode.sent.route).toMatchObject({ lane: "balanced", agentId: "sajtagenten-balanced" });
  });

  it("keeps a question about the version's declared tables off the fast lane", async () => {
    mocks.modelRoute.mockReturnValueOnce(BALANCED);
    mocks.buildContext.mockResolvedValueOnce({ content: "Byggarkontext", codeContextMode: "manifest" });
    mocks.latestVersion.mockResolvedValueOnce({
      chat: { id: "chat-1", project_id: "p1" },
      version: { id: "v1", files_revision: "rev-1", chat_id: "chat-1", version_number: 1, files_json: "[]" },
    });
    const { sent } = await voiceTurn("Vilka databastabeller finns?");
    expect(sent.route).toMatchObject({ lane: "balanced", agentId: "sajtagenten-balanced" });
  });

  it("falls back to alina-init with the conversation key when the gateway lacks the light lane", async () => {
    mocks.modelRoute.mockReturnValueOnce(FAST);
    mocks.gateway.mockImplementationOnce(async (params: { fallback: { route: unknown } }) => ({
      response: new Response('data: {"choices":[{"delta":{"content":"Hej"}}]}\n\n'),
      route: params.fallback.route,
    }));
    const { response, sent, meta } = await voiceTurn("Hej!");
    expect(sent.fallback.route).toMatchObject({ agentId: "alina-init" });
    // The header names the lane that answers, so the client shows its wait cue.
    expect(response.headers.get("x-alina-lane")).toBe("strong");
    expect(sent.fallback.body.user).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(meta).toMatchObject({ voice: true, lane: "strong", agentId: "alina-init", conversationId: sent.fallback.body.user });
  });

  // Granskningen av #2220: en fråga om ett problem går till alina-init även
  // när textchatten ger mellanspåret, och öppna fynd gör detsamma.
  it.each(["Varför är sidan tom?", "Knappen gör ingenting", "Varför får jag 404?"])(
    "sends the problem question «%s» to alina-init",
    async (content) => {
      mocks.modelRoute.mockReturnValueOnce(BALANCED);
      const { sent, response } = await voiceTurn(content);
      expect(sent.route).toMatchObject({ agentId: "alina-init", reason: "voice_problem" });
      expect(sent.body.user).toMatch(/^alina-[a-f0-9]{64}$/);
      expect(response.headers.get("x-alina-lane")).toBe("strong");
    },
  );

  it("sends an ordinary question to alina-init while the version has open findings, but not small talk", async () => {
    vi.mocked(buildOpenClawReviewContext).mockResolvedValue({ findings: "[BUGGFYND] build failed" } as never);
    mocks.latestVersion.mockResolvedValue({
      chat: { id: "chat-1", project_id: "p1" },
      version: { id: "v1", files_revision: "rev-1", chat_id: "chat-1", version_number: 1, files_json: "[]" },
    });
    try {
      mocks.modelRoute.mockReturnValueOnce(BALANCED);
      const question = await voiceTurn("Vad tycker du om färgerna?");
      expect(question.sent.route).toMatchObject({ agentId: "alina-init", reason: "voice_problem" });

      mocks.gateway.mockClear();
      vi.mocked(recordLlmUsage).mockClear();
      mocks.modelRoute.mockReturnValueOnce(BALANCED);
      const thanks = await voiceTurn("Tack!");
      expect(thanks.sent.route).toMatchObject({ agentId: "sajtagenten-fast", reason: "voice_small_talk" });
    } finally {
      vi.mocked(buildOpenClawReviewContext).mockReset();
      mocks.latestVersion.mockResolvedValue(null);
    }
  });

  it("reads Alina's question from the history: a yes after it is not small talk", async () => {
    const history = [
      { role: "user", content: "Kan rubriken vara större?" },
      { role: "assistant", content: "Det går. Ska jag lägga upp det som ett förslag?" },
      { role: "user", content: "Japp" },
    ];
    mocks.modelRoute.mockReturnValueOnce(BALANCED);
    mocks.validateMessages.mockReturnValueOnce({ ok: true, messages: history });
    const answered = await POST(request(JSON.stringify({ messages: history, alinaVoice: true, context: { chatId: "chat-1" } })));
    await answered.text();
    expect(mocks.gateway.mock.calls[0][0].route).toMatchObject({ lane: "balanced", agentId: "sajtagenten-balanced" });

    mocks.gateway.mockClear();
    mocks.modelRoute.mockReturnValueOnce(BALANCED);
    const { sent } = await voiceTurn("Japp");
    expect(sent.route).toMatchObject({ lane: "fast", reason: "voice_small_talk" });
  });

  it("keeps every voice turn on alina-init while routing is off", async () => {
    mocks.config.modelRoutingEnabled = false;
    const { sent } = await voiceTurn("Hej!");
    expect(sent.route).toMatchObject({ agentId: "alina-init", reason: "routing_disabled" });
  });

  it("never sends a voice turn on paid Fast", async () => {
    mocks.modelRoute.mockReturnValueOnce(FAST);
    const { sent } = await voiceTurn("Hej!", { fastMode: true });
    expect(sent.route.agentId).toBe("sajtagenten-fast");
    expect(sent.fastMode).toBe(false);
  });

  it("leaves the text chat on its own route, without a voice fallback or voice mark", async () => {
    mocks.modelRoute.mockReturnValueOnce(STRONG);
    const response = await POST(request(JSON.stringify({ messages: [{ role: "user", content: "Felsök koden" }], context: { chatId: "chat-1" } })));
    await response.text();
    const sent = mocks.gateway.mock.calls[0][0];
    expect(sent.route).toMatchObject({ agentId: "sajtagenten", reason: "review" });
    expect(sent).not.toHaveProperty("fallback");
    expect(sent.body).not.toHaveProperty("user");
    expect(vi.mocked(recordLlmUsage).mock.calls[0][0].meta).not.toHaveProperty("voice");
  });
});
