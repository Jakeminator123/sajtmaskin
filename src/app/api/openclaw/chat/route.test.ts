import { NextRequest } from "next/server";
import { alinaConversation } from "@/lib/openclaw/alina-scope";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withRateLimit: vi.fn(),
  surfaceStatus: { surfaceEnabled: true, surfaceStatus: "ready", blockers: [] as string[] },
  gateway: vi.fn(),
  answerReadTask: vi.fn(),
  lookupChat: vi.fn(),
  lookupProject: vi.fn(),
  latestVersion: vi.fn(),
  buildContext: vi.fn(),
  validateMessages: vi.fn(),
  routingIntent: vi.fn(() => "general"),
  admin: vi.fn(),
  studio: vi.fn(),
  powers: { any: false, armedAutonomy: false } as {
    any: boolean;
    armedAutonomy: boolean;
    quickEdit?: boolean;
  },
}));

vi.mock("@/lib/openclaw/read-task", () => ({ answerOpenClawReadTask: mocks.answerReadTask }));

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: mocks.studio }));
vi.mock("@/lib/config", () => ({
  OPENCLAW: {
    gatewayUrl: "https://gateway.example",
    gatewayToken: "secret",
    debugEnabled: false,
    editEnabled: false,
    modelRoutingEnabled: false,
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (...args: unknown[]) => mocks.withRateLimit(...args),
}));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => mocks.surfaceStatus,
}));
vi.mock("@/lib/openclaw/powers", () => ({
  resolveOpenClawPowersFromRequest: () => mocks.powers,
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
  resolveOpenClawModelRoute: () => ({ lane: "primary", model: "test" }),
}));
vi.mock("@/lib/openclaw/message-validation", async (importOriginal) => ({
  // Konstanterna (t.ex. OPENCLAW_CHAT_MAX_CONTENT_CHARS, som read-files.ts
  // härleder sin budget från) behålls från originalet; bara validatorn mockas.
  ...(await importOriginal<typeof import("@/lib/openclaw/message-validation")>()),
  validateOpenClawChatMessages: (...args: unknown[]) => mocks.validateMessages(...args),
}));
vi.mock("@/lib/openclaw/chat-context-policy", () => ({
  decideOpenClawRoutingIntent: mocks.routingIntent,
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
  describeGatewayError,
} from "@/lib/openclaw/gateway-response";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { POST } from "./route";
import { readRegistryAdviceHeader } from "@/lib/openclaw/registry-advice-receipt";
import { verifyRegistryAdviceReceipt } from "@/lib/openclaw/registry-advice-receipt.server";
import * as registryService from "@/lib/shadcn/registry-service";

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
    history: [], context: undefined,
  });
  expect(mocks.gateway).not.toHaveBeenCalled();
});

function request(body = JSON.stringify({ messages: [{ role: "user", content: "hej" }] })) {
  return new NextRequest("http://localhost/api/openclaw/chat", { method: "POST", body });
}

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

it.each([
  ["Visa två menyblock för en kvällskrog", "shadcn__read_registry_item"],
  ["Visa två menyblock och använd tydlig svenska i ditt svar.", "shadcn__read_registry_item"],
  ["Visa hur man kan använda det första av två menyblock på startsidan.", "shadcn__read_registry_item"],
  ["Visa två menyblock och använd det första på startsidan, om vi väljer det.", "shadcn__read_registry_item"],
  ["Visa två menyblock. Om vi väljer det första, använd det på startsidan.", "shadcn__read_registry_item"],
  ["Nej tack, jag avstår båda", "Kunden avstår från förslagen"],
  ["Nej tack, jag vill inte ha något av förslagen.", "Kunden avstår från förslagen"],
])("dispatches registry advice or refusal to the real agent route as read-only (%s)", async (content, marker) => {
  const messages = marker.startsWith("Kunden avstår") ? [
    { role: "user", content: "Visa två sätt att presentera menyn." },
    { role: "assistant", content: "1. @sajtmaskin/restaurant-menu-list\n2. @sajtmaskin/restaurant-menu-tabs" },
    { role: "user", content },
  ] : [{ role: "user", content }];
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  const response = await POST(request(JSON.stringify({
    messages,
    context: { chatId: "my-chat", page: "builder" },
    buildConsent: true,
  })));
  expect(response.status).toBe(200);
  const call = mocks.gateway.mock.calls[0]?.[0] as {
    body: { messages: { role: string; content: string }[] };
  };
  const advice = call.body.messages.find((message) => message.role === "system" && message.content.includes(marker));
  expect(advice?.content).toContain("åtgärdsblock");
  expect(call.body.messages.at(-1)).toEqual({ role: "user", content });
});

it("passes literal deferred registry discovery and direct-tool instructions to the real agent route", async () => {
  const content = "Sök i det officiella @shadcn-registret efter ett accordion för vanliga frågor. Ge ett konkret förslag på en egen lösning om registret inte kan nås. Jag vill bara ha råd.";
  const messages = [{ role: "user", content }];
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  const response = await POST(request(JSON.stringify({
    messages, context: { chatId: "my-chat", page: "builder" },
  })));
  expect(response.status).toBe(200);
  const call = mocks.gateway.mock.calls[0]?.[0] as {
    body: { messages: { role: string; content: string }[] };
  };
  const advice = call.body.messages.find((message) => message.role === "system" && message.content.includes("rådgivningstur"));
  expect(advice?.content).toContain("Anropa shadcn__search_registry direkt om verktyget visas.");
  expect(advice?.content).toContain('tool_search med query exakt "shadcn__search_registry"');
  expect(advice?.content).toContain("Skicka kundens ämne som query till shadcn__search_registry.");
  expect(advice?.content).toContain("En tom träff från tool_search gäller verktygskatalogen.");
  expect(advice?.content).toContain("först efter ett riktigt svar från shadcn__search_registry");
  expect(advice?.content).toContain("unavailableRegistries");
  expect(call.body.messages.at(-1)).toEqual({ role: "user", content });
});

const menuQuestion = "Visa två sätt att presentera menyn.";
const menuIds = ["@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs"];
const adviceVersion = { id: "v1", files_revision: "a".repeat(32) };

function adviceRequest(
  deltas: string[],
  terminal = true,
  options: { question?: string; typography?: { headings: string; body: string } } = {},
) {
  const messages = [{ role: "user", content: options.question ?? menuQuestion }];
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  mocks.latestVersion.mockResolvedValueOnce({
    chat: { id: "my-chat", orchestration_snapshot: { briefSummary: { typography: options.typography } } },
    version: adviceVersion,
  });
  const data = deltas.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  mocks.gateway.mockResolvedValueOnce({
    response: new Response(data.join("") + (terminal ? "data: [DONE]\n\n" : "")),
    route: { lane: "primary" },
  });
  return request(JSON.stringify({ messages, context: { chatId: "my-chat" }, assistantMessageId: "assistant-1" }));
}

it("reads both exact registry items over the real MCP tool before publishing a search-only native comparison", async () => {
  const reads = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const answer = `1. **${menuIds[0]}** — Grupperad lista.\n2. **${menuIds[1]}** — Meny med flikar.`;
  try {
    const response = await POST(adviceRequest([answer.slice(0, 27), answer.slice(27)]));
    for (const id of menuIds) {
      expect(reads).toHaveBeenCalledWith("[shadcn/mcp] read_registry_item", { id, available: true });
    }
    const receipt = readRegistryAdviceHeader(response.headers);
    expect(receipt).toMatchObject({ itemIds: menuIds, versionId: "v1", filesRevision: adviceVersion.files_revision });
    const payload = (await response.text()).split("\n")[0].slice("data: ".length);
    const { content } = JSON.parse(payload).choices[0].delta;
    expect(verifyRegistryAdviceReceipt(receipt, {
      chatId: "my-chat", assistantMessageId: "assistant-1", content,
    }, "secret")).toBe(true);
    expect(content).toContain("Restaurangmeny som lista");
    expect(content).toContain("Restaurangmeny med flikar");
    expect(content).toContain(menuIds[0]);
    expect(content).toContain(menuIds[1]);
    expect(content).not.toContain("Grupperad lista.");
  } finally {
    reads.mockRestore();
  }
});

it.each([
  ["@sajtmaskin/saas-hero", "Föreslå ett heroblock från registret för vår reseplattform."],
  ["@sajtmaskin/pricing-section", "Föreslå en prisdel från registret för våra abonnemang."],
  ["@sajtmaskin/faq-accordion", "Jämför FAQ-alternativ för våra leveransvillkor."],
])("signs the source of %s after reading the actual registry entry", async (id, question) => {
  const response = await POST(adviceRequest([`1. ${id}`], true, { question }));
  const receipt = readRegistryAdviceHeader(response.headers);
  expect(receipt).toMatchObject({
    itemIds: [id],
    installation: {
      sourceRevisions: { [id]: expect.stringMatching(/^[a-f0-9]{64}$/) },
      customerRequestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
});

it.each([
  { deltas: [`1. ${menuIds[0]}\n2. @sajtmaskin/no-such-option`], terminal: true },
  { deltas: [`1. ${menuIds[0]}\n2. ${menuIds[1]}`], terminal: false },
  { deltas: [`1. ${menuIds[0]}\n2. @annat-register/imaginar-meny`], terminal: true },
  { deltas: [`1. ${menuIds[0]}.json\n2. ${menuIds[1]}`], terminal: true },
  { deltas: ["1. Imaginär meny A\n2. Imaginär meny B\n![Förhandsbild](https://example.test/uppfunnen.png)"], terminal: true },
  { deltas: ["Jag rekommenderar två registerblock:\n1. Imaginär meny A\n2. Imaginär meny B\nOm du vill kan jag göra en egen."], terminal: true },
])("never presents a failed or incomplete comparison as verified", async ({ deltas, terminal }) => {
  const response = await POST(adviceRequest(deltas, terminal));
  expect(readRegistryAdviceHeader(response.headers)).toBeUndefined();
  const output = await response.text();
  expect(output).toContain("Jag kunde inte kontrollera registerposterna");
  expect(output).not.toContain("@sajtmaskin/");
  expect(output).not.toContain("Imaginär meny");
  expect(output).not.toContain("uppfunnen.png");
  expect(output).toContain("[DONE]");
});

it("preserves honest local advice during a registry outage without issuing a choice receipt", async () => {
  const answer = "Det officiella registret är otillgängligt. Ett eget FAQ-block kan ha:\n1. En rubrik\n2. Utfällbara svar.";
  const response = await POST(adviceRequest([answer]));
  expect(readRegistryAdviceHeader(response.headers)).toBeUndefined();
  expect(await response.text()).toContain(JSON.stringify(answer));
});

const menuAndTypographyQuestion = "Visa två sätt att presentera menyn och föreslå ett typsnitt som passar kvällskrogen. Jag vill se alternativen först.";
it.each([
  { headings: "Georgia", body: "Arial" },
  { headings: "Fraunces", body: "Inter" },
])("combines two read menu options with the site's own typography ($headings)", async (typography) => {
  const response = await POST(adviceRequest([
    `1. ${menuIds[0]} — Autogenererat påstående\n2. ${menuIds[1]}\nTYPSNITT: Times New Roman`,
  ], true, { question: menuAndTypographyQuestion, typography }));
  const output = await response.text();
  for (const id of menuIds) expect(output).toContain(id);
  expect(output).toContain(`Behåll **${typography.headings}** i menyrubrikerna.`);
  expect(output).toContain(`Använd sajtens **${typography.body}** för rätternas namn och priser.`);
  expect(output).not.toContain("Times New Roman");
  expect(output).not.toContain("Autogenererat påstående");
  expect(readRegistryAdviceHeader(response.headers)?.itemIds).toEqual(menuIds);
});

it("offers the requested font as a separate suggestion when the saved brief has no choice", async () => {
  const draft = `1. ${menuIds[0]}\n2. ${menuIds[1]}\nTYPSNITT: Newsreader`;
  const response = await POST(adviceRequest([draft], true, { question: menuAndTypographyQuestion }));
  expect(await response.text()).toContain("Prova **Newsreader** i menyrubrikerna.");
  const unrelated = await POST(adviceRequest([draft]));
  expect(await unrelated.text()).not.toContain("Newsreader");
});

it("keeps the gateway auth classification without forwarding provider detail in registry advice", async () => {
  const advice = adviceRequest([]);
  mocks.gateway.mockReset().mockResolvedValueOnce({
    response: new Response('data: {"error":{"message":"401 unauthorized secret-provider"}}\n\ndata: [DONE]\n\n'),
    route: { lane: "primary" },
  });
  const response = await POST(advice);
  const body = await response.text();
  expect(describeGatewayError(JSON.parse(body.split("\n")[0].slice("data: ".length)))?.kind).toBe("auth");
  expect(body).not.toContain("secret-provider");
});

it.each([
  "![resultat](https://example.test/guessed.png)",
  "![Förhandsbild][bild]\n\n[bild]: https://example.test/guessed.png",
])("attaches the official preview from the exact read instead of the model's image (%s)", async (modelImage) => {
  const read = vi.spyOn(registryService, "fetchRegistryItemWithOptions").mockResolvedValueOnce({
    name: "sidebar-01", type: "registry:block",
  });
  try {
    const response = await POST(adviceRequest([`1. @shadcn/sidebar-01\n${modelImage}`]));
    const output = await response.text();
    expect(read).toHaveBeenCalledWith("sidebar-01", undefined, { signal: expect.any(AbortSignal) });
    expect(output).toContain("https://ui.shadcn.com/r/styles/new-york/sidebar-01-light.png");
    expect(output).not.toContain("guessed.png");
    expect(readRegistryAdviceHeader(response.headers)?.itemIds).toEqual(["@shadcn/sidebar-01"]);
  } finally {
    read.mockRestore();
  }
});

it.each([
  "Visa två menyblock från registret och använd det första på startsidan.",
  "Hitta två menyblock och använd det första på startsidan.",
  "Hitta två menyblock och använd det första i menysektionen.",
  "Hitta två menyblock och använd det första på /meny.",
])("dispatches an explicit registry order to the gateway with build consent (%s)", async (content) => {
  const messages = [{ role: "user", content }];
  mocks.validateMessages.mockReturnValueOnce({ ok: true, messages });
  mocks.powers = { any: true, armedAutonomy: true };
  const response = await POST(request(JSON.stringify({
    messages,
    context: { chatId: "my-chat", page: "builder" },
    powers: ["armed_autonomy"],
    buildConsent: true,
  })));
  expect(response.status).toBe(200);
  expect(mocks.gateway).toHaveBeenCalledOnce();
  const call = mocks.gateway.mock.calls[0]?.[0] as {
    body: { messages: { role: string; content: string }[] };
  };
  const system = call.body.messages.filter((message) => message.role === "system")
    .map(({ content }) => content).join("\n");
  expect(system).toContain("CONSENT-YES");
  expect(system).not.toContain("Det här är en rådgivningstur");
  expect(call.body.messages.at(-1)).toEqual({ role: "user", content });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.powers = { any: false, armedAutonomy: false };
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
    const res = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "hej" }], context: { chatId: "my-chat" }, fastMode: true,
    })));
    expect(res.status).toBe(200);
    expect(mocks.lookupChat).toHaveBeenCalledTimes(1);
    expect(mocks.gateway).toHaveBeenCalledWith(expect.objectContaining({ fastMode: true }));
  });
});

describe("POST /api/openclaw/chat dispatch receipt", () => {
  it.each([true, false])("adds hosted voice only for a lab administrator (admin=%s)", async ok => {
    mocks.studio.mockReturnValueOnce({ origin: "https://studio.example" });
    mocks.admin.mockResolvedValueOnce(ok ? { ok, user: { id: "owner-1", name: "Eva" } } : { ok, response: new Response(null, { status: 403 }) });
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
  it("binds Alina to the verified owner, project, chat, and saved business", async () => {
    mocks.studio.mockReturnValue(true);
    mocks.admin.mockResolvedValue({ ok: true, user: { id: "owner-1", name: "Eva", email: "private@example.test" } });
    mocks.routingIntent.mockReturnValueOnce("greeting");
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
