/**
 * H23: hur stort ett helt anrop till Alina får bli.
 *
 * Bygger hela gateway-anropet genom den riktiga routen med riktiga
 * systemprompter, byggkontext, kodpolicy, modellval och historikrensning. Bara
 * nätverk, databas och inloggning är utbytta. Två fall:
 *
 * (a) en liten sajt, där hela koden följer med automatiskt;
 * (b) ett långt samtal med många läsrundor på en större sajt.
 *
 * Samma uppställning låser också modellvalet för mandatets väckning och att en
 * läsrunda följer med när en registersökning kommer efter i samma fråga, och
 * kontextobjektets tak (OC-1) för en gäst och för en inloggad ägare.
 *
 * Gränserna nedan är uttalade tak, inte mätvärden: ändras ett anrop så att de
 * passeras ska det vara ett beslut, inte en bieffekt.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * (a): systemprompter och byggkontext (cirka 25 000 tecken 2026-12-07), ett
 * kort samtal och hela koden för en sajt på upp till 60 000 tecken. Mätt:
 * cirka 85 000.
 */
const SMALL_SITE_REQUEST_MAX_CHARS = 100_000;
/**
 * (b): systemprompter, manifest och 40 meddelanden där bara den pågående
 * läsrundan är hel. Mätt: cirka 36 000; samma samtal före H23 cirka 99 000.
 */
const LONG_READ_CONVERSATION_MAX_CHARS = 60_000;
/**
 * OC-1: en gästs systemmeddelanden när kontextobjektet är på över en miljon
 * tecken: systemprompterna (cirka 9 300 tecken 2026-12-07) plus gästens
 * kontextbudget (16 000). Mätt: cirka 23 000; samma anrop före OC-1 cirka
 * 1 217 000.
 */
const GUEST_SYSTEM_MAX_CHARS = 30_000;

const mocks = vi.hoisted(() => ({
  gateway: vi.fn(),
  files: [] as Array<{ path: string; content: string; language: string }>,
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, callback: () => Promise<Response>) => callback(),
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => ({ id: "owner-1" })) }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: vi.fn() }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: () => false }));
vi.mock("@/lib/config", () => ({
  OPENCLAW: {
    gatewayUrl: "https://gateway.example",
    gatewayToken: "token",
    debugEnabled: false,
    editEnabled: true,
    modelRoutingEnabled: true,
  },
  SECRETS: { openaiApiKey: "test-key" },
}));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => ({ surfaceEnabled: true, surfaceStatus: "ready", blockers: [] }),
}));
vi.mock("@/lib/openclaw/chat-quota", () => ({
  admitOpenClawChatTurn: vi.fn(async () => ({ ok: true })),
  OPENCLAW_GUEST_TOO_LONG_COPY: "För långt.",
}));
vi.mock("@/lib/openclaw/gateway-client", () => ({
  postOpenClawChatCompletion: (...args: unknown[]) => mocks.gateway(...args),
}));
vi.mock("@/lib/openclaw/live-review-access", () => ({
  isLiveReviewAutoGrantEnabled: () => false,
  isLiveReviewEnabled: () => false,
  shouldAttachOpenClawLiveReviewContext: () => false,
}));
vi.mock("@/lib/db/services/live-review-grants", () => ({ readLiveReviewGrant: vi.fn(async () => null) }));
vi.mock("@/lib/openclaw/review-context", () => ({ buildOpenClawReviewContext: vi.fn() }));
vi.mock("@/lib/openclaw/preview-log-context", () => ({ buildOpenClawPreviewLogBlock: vi.fn() }));
vi.mock("@/lib/db/services/debug-findings", () => ({ queryDebugFindings: vi.fn() }));
vi.mock("@/lib/openclaw/debug/repo-context", () => ({
  buildOpenClawRepoContextBlock: vi.fn(),
  isRepoContextConfigured: () => false,
}));
vi.mock("@/lib/domains/alina-domain-advice", () => ({ isDomainQuestion: () => false, domainAdvice: vi.fn() }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));
vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles: vi.fn(async () => mocks.files),
  getLatestVersionFiles: vi.fn(async () => mocks.files),
}));
const ownedVersion = { chat: { id: "chat-1", project_id: "p1" }, version: { id: "v1", files_revision: "r".repeat(32) } };
vi.mock("@/lib/tenant", () => ({
  getAppProjectByIdForRequest: vi.fn(async () => null),
  getEngineChatByIdForRequest: vi.fn(async () => ownedVersion.chat),
  getEngineVersionForChatByIdForRequest: vi.fn(async () => ownedVersion),
  getLatestEngineVersionForChatForRequest: vi.fn(async () => ownedVersion),
}));

import { POST } from "./route";
import { getCurrentUser } from "@/lib/auth/auth";
import { COMPONENT_SEARCH_TURN_PREFIX } from "@/lib/openclaw/component-search";
import { buildArmedHandshakePrompt } from "@/lib/openclaw/debug/armed-continuation";
import {
  normalizeOpenClawClientMessages,
  OPENCLAW_CHAT_MAX_MESSAGES,
  OPENCLAW_GUEST_MAX_CONTENT_CHARS,
  OPENCLAW_GUEST_MAX_MESSAGES,
} from "@/lib/openclaw/message-validation";
import { buildReadFilesTurn, compactOpenClawReadHistory, selectRequestedFiles } from "@/lib/openclaw/read-files";
import {
  OPENCLAW_GUEST_CONTEXT_MAX_CHARS,
  OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS,
} from "@/lib/openclaw/server-context";

type Message = { role: "user" | "assistant"; content: string };

/** `count` filer på sammanlagt `totalChars` tecken; varje fil bär en unik markör. */
function siteFiles(count: number, totalChars: number) {
  const per = Math.floor(totalChars / count);
  return Array.from({ length: count }, (_, index) => {
    const path = index === 0 ? "app/page.tsx" : `components/section-${index}.tsx`;
    const head = `// markör-${index}\nexport function Section${index}() {\n  return <section className="py-12">\n`;
    const line = `    <p>Rad med text för sektion ${index}.</p>\n`;
    let content = head;
    while (content.length + line.length < per - 20) content += line;
    content += "  </section>;\n}\n";
    return { path, content, language: "tsx" };
  });
}

/** Skickar ett anrop genom routen och returnerar det som gick till gatewayn. */
async function dispatch(body: Record<string, unknown>) {
  mocks.gateway.mockResolvedValueOnce({ response: new Response("data: [DONE]\n\n"), route: { lane: "balanced" } });
  const response = await POST(new NextRequest("http://localhost/api/openclaw/chat", {
    method: "POST",
    body: JSON.stringify(body),
  }));
  expect(response.status).toBe(200);
  await response.text();
  const call = mocks.gateway.mock.calls.at(-1)![0] as {
    route: { lane: string; reason: string };
    body: { messages: Array<{ role: string; content: string }> };
  };
  return { route: call.route, sent: call.body.messages };
}

async function send(messages: Message[]) {
  const { route, sent } = await dispatch({
    messages,
    context: { page: "builder", chatId: "chat-1", activeVersionId: "v1" },
    powers: ["armed_autonomy", "quick_edit", "live_review"],
  });
  return {
    route,
    sent,
    chars: sent.reduce((sum, message) => sum + message.content.length, 0),
    conversation: sent.filter((message) => message.role !== "system"),
  };
}

beforeEach(() => {
  mocks.gateway.mockReset();
});

describe("H23: storleken på ett helt anrop till Alina", () => {
  it("(a) en liten sajt: hela koden följer med en gång och anropet håller sig under taket", async () => {
    mocks.files = siteFiles(24, OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS);
    const totalCode = mocks.files.reduce((sum, file) => sum + file.content.length, 0);
    expect(totalCode).toBeLessThanOrEqual(OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS);
    const messages: Message[] = [
      { role: "user", content: "Hej! Jag vill se över min sajt." },
      { role: "assistant", content: "Gärna, vad vill du titta på?" },
      { role: "user", content: "Vad står det i sidfoten?" },
    ];
    const { sent, chars, conversation } = await send(messages);
    const all = sent.map((message) => message.content).join("\n");
    expect(all).toContain("[GENERERADE FILER — hela koden i den aktiva versionen, 24 filer.");
    expect(all).not.toContain("[FILMANIFEST —");
    for (let index = 0; index < mocks.files.length; index += 1) {
      expect(all.split(`// markör-${index}\n`)).toHaveLength(2);
    }
    expect(conversation).toEqual(messages);
    expect(chars).toBeGreaterThan(totalCode);
    expect(chars).toBeLessThan(SMALL_SITE_REQUEST_MAX_CHARS);
  });

  it("(b) ett långt samtal med många läsrundor: under taket och samtalets senaste meddelanden finns kvar", async () => {
    // Större än gränsen för hel kod: manifestet och läsverktyget gäller.
    mocks.files = siteFiles(30, 120_000);
    const readTurn = (round: number, file: number) => buildReadFilesTurn(selectRequestedFiles(
      mocks.files.map((entry) => ({ name: entry.path, content: entry.content })),
      [mocks.files[(round + file) % 30].path, mocks.files[(round + file + 1) % 30].path],
    ));
    const store: Message[] = [];
    for (let round = 0; round < 9; round += 1) {
      store.push(
        { role: "user", content: `Fråga ${round}: vad står i sektion ${round}?` },
        { role: "assistant", content: `Jag läser sektion ${round}. <openclaw-action>{"type":"read_files","paths":["components/section-${round}.tsx"],"reason":"Svara på frågan"}</openclaw-action>` },
        { role: "user", content: readTurn(round, 0) },
        { role: "assistant", content: `Jag läser vidare. <openclaw-action>{"type":"read_files","paths":["app/page.tsx"],"reason":"Mer"}</openclaw-action>` },
        { role: "user", content: readTurn(round, 2) },
        { role: "assistant", content: `Svar ${round}: sektion ${round} säger hej.` },
      );
    }
    store.push(
      { role: "user", content: "Vad står det i sidfoten?" },
      { role: "assistant", content: `Jag tittar i sidfoten. <openclaw-action>{"type":"read_files","paths":["components/section-29.tsx"],"reason":"Sidfoten"}</openclaw-action>` },
      { role: "user", content: readTurn(29, 0) },
    );
    expect(store[2].content.length).toBeGreaterThan(7_000);

    // Så som klienten bygger historiken (useOpenClawChat), och så som den såg ut före H23.
    const messages = normalizeOpenClawClientMessages(
      compactOpenClawReadHistory(store, { maxMessages: OPENCLAW_CHAT_MAX_MESSAGES }),
    ) as Message[];
    const before = normalizeOpenClawClientMessages(store);
    const beforeChars = before.reduce((sum, message) => sum + message.content.length, 0);
    expect(beforeChars).toBeGreaterThan(LONG_READ_CONVERSATION_MAX_CHARS);

    const { chars, conversation } = await send(messages);
    expect(chars).toBeLessThan(LONG_READ_CONVERSATION_MAX_CHARS);
    expect(conversation).toHaveLength(OPENCLAW_CHAT_MAX_MESSAGES);
    // Den pågående frågan och dess läsrunda kommer fram ordagrant.
    expect(conversation.slice(-3)).toEqual(store.slice(-3));
    // Kundens och Alinas egna meddelanden från alla nio tidigare frågor finns kvar ordagrant:
    // läsrundorna gav plats först.
    const own = store.filter((message) => !message.content.startsWith("[Filinnehåll]"));
    for (const message of own) expect(conversation).toContainEqual(message);
    // Före H23 trängde läsrundorna ut de första frågorna.
    expect(before).not.toContainEqual(store[0]);
  });
});

describe("H23: modellval och läsrundor genom den riktiga routen", () => {
  it("ger mandatets väckning stark modell under armerad autonomi och en enkel fråga en lättare", async () => {
    mocks.files = siteFiles(30, 120_000);
    const wake = await send([{ role: "user", content: buildArmedHandshakePrompt({ remaining: 2 }) }]);
    expect(wake.route).toMatchObject({ lane: "strong", reason: "change_request" });
    const question = await send([{ role: "user", content: "Vad står det i sidfoten?" }]);
    expect(question.route.lane).toBe("balanced");
  });

  it("ger ett ändringsönskemål utan order stark modell, eftersom förslaget körs som det skrevs", async () => {
    mocks.files = siteFiles(30, 120_000);
    for (const content of ["Rubriken ska vara Välkommen", "Kan rubriken vara större?"]) {
      const wish = await send([{ role: "user", content }]);
      expect(wish.route).toMatchObject({ lane: "strong", reason: "change_request" });
    }
    const question = await send([{ role: "user", content: "Vad ska stå i sidfoten enligt lag?" }]);
    expect(question.route.lane).toBe("balanced");
  });

  it("låter filerna Alina läste följa med när en registersökning kommer efter i samma fråga", async () => {
    mocks.files = siteFiles(30, 120_000);
    const read = buildReadFilesTurn(selectRequestedFiles(
      mocks.files.map((entry) => ({ name: entry.path, content: entry.content })),
      ["app/page.tsx", "components/section-1.tsx"],
    ));
    expect(read.length).toBeGreaterThan(7_000);
    const messages: Message[] = [
      { role: "user", content: "Föreslå en bättre prissektion som passar min startsida" },
      { role: "assistant", content: `Jag läser startsidan. <openclaw-action>{"type":"read_files","paths":["app/page.tsx"],"reason":"Se sidan"}</openclaw-action>` },
      { role: "user", content: read },
      { role: "assistant", content: `Jag söker i katalogen. <openclaw-action>{"type":"search_components","queries":["pricing"]}</openclaw-action>` },
      { role: "user", content: `${COMPONENT_SEARCH_TURN_PREFIX} Här är registrens träffar för dina sökfraser. pricing: 3 träffar.` },
    ];
    const { conversation } = await send(messages);
    expect(conversation).toEqual(messages);
  });
});

/** Ett vanligt byggarsamtal i övre änden, så som buildern skickar det (`use-dev-context-effects.ts`). */
function normalBuilderContext() {
  return {
    page: "builder",
    projectId: "p1",
    chatId: "chat-1",
    buildMethod: "freeform",
    activeVersionId: "v1",
    demoUrl: "https://preview.sajtmaskin.se/s/chat-1/v1?ts=1765100000",
    selectedModelTier: "pro",
    selectedModelLabel: "Hög",
    promptAssistModel: "assist-fast",
    promptAssistLabel: "Snabb",
    promptAssistDeep: false,
    scaffoldMode: "auto",
    scaffoldId: "salon-modern",
    // Den första briefen och de åtta senaste raderna, alla på serverns radtak (2 200 tecken).
    recentMessages: [
      { role: "user", content: "[Första briefen] Bygg en sajt för Zax Frisör i Kista. ".padEnd(2_200, "ö") },
      ...Array.from({ length: 8 }, (_, index) => ({
        role: index % 2 === 0 ? "user" : "assistant",
        content: `Rad ${index + 1}: `.padEnd(2_200, "å"),
      })),
    ],
    // Buildern skickar upp till 30 000 tecken; kodavsnittet tar de första 16 000.
    currentCode: `export default function Page() {\n${"  <p>Rad med text på sidan.</p>\n".repeat(1_000)}}\n`.slice(0, 30_000),
    isStreaming: false,
    activeVersionStatus: "ready",
    activeVersionIsLatest: true,
    chatMessageCount: 17,
    lastMessageId: "m-17",
    awaitingInput: false,
    textFields: [{
      target: "builder.chat.primary",
      label: "Builderns huvudprompt",
      kind: "textarea",
      placeholder: "Fråga eller beskriv en ändring…",
      value: "",
      canWrite: true,
      multiline: true,
    }],
  };
}

describe("OC-1: kontextobjektets storlek genom den riktiga routen", () => {
  it("håller en gästs systemmeddelanden under taket när kontextobjektet är på över en miljon tecken", async () => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce(null);
    const { sent } = await dispatch({
      messages: [{ role: "user", content: "Vad kostar det att bygga en sajt hos er?" }],
      context: {
        page: "builder",
        recentMessages: Array.from({ length: 500 }, (_, index) => ({
          role: index % 2 === 0 ? "user" : "assistant",
          content: `Rad ${index}: `.padEnd(2_200, "x"),
        })),
        buildIntent: "b".repeat(100_000),
      },
    });
    const system = sent.filter((message) => message.role === "system");
    const block = system.find((message) => message.content.startsWith("[BUILDER-KONTEXT]"))?.content ?? "";
    expect(block).toContain("Sida: builder");
    // Nine recent messages alone are 19 800 characters after the per-message cap,
    // so the block only fits if the route passes `guest` and the guest budget holds.
    expect(block.length).toBeLessThanOrEqual(OPENCLAW_GUEST_CONTEXT_MAX_CHARS);
    // H04: a guest's context never costs more than the guest's own message cap.
    expect(OPENCLAW_GUEST_CONTEXT_MAX_CHARS).toBeLessThanOrEqual(
      OPENCLAW_GUEST_MAX_MESSAGES * OPENCLAW_GUEST_MAX_CONTENT_CHARS,
    );
    expect(system.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThan(GUEST_SYSTEM_MAX_CHARS);
  });

  it("lämnar en inloggad ägares vanliga byggarkontext orörd", async () => {
    const context = normalBuilderContext();
    const { sent } = await dispatch({
      messages: [{ role: "user", content: "Förklara kodsnutten i sidhuvudet" }],
      context,
    });
    const block = sent.find((message) =>
      message.role === "system" && message.content.startsWith("[BUILDER-KONTEXT]"))?.content ?? "";
    // Varje värde kommer fram ordagrant och ingenting är utelämnat.
    for (const line of [
      "Sida: builder",
      "Chatt-ID: chat-1",
      "Byggmetod: freeform",
      "Aktiv version: v1",
      `Demo-URL: ${context.demoUrl}`,
      "Byggprofil: Hög",
      "Deep Brief-modell: Snabb",
      "Deep brief: av",
      "Scaffold-läge: auto",
      "Scaffold: salon-modern",
      "- target: builder.chat.primary",
      "  placeholder: Fråga eller beskriv en ändring…",
    ]) {
      expect(block).toContain(`\n${line}\n`);
    }
    for (const message of context.recentMessages) {
      expect(block).toContain(`\n  ${message.role === "user" ? "användaren" : "byggmotorn"}: ${message.content}\n`);
    }
    expect(block).toContain(`\n\`\`\`\n${context.currentCode.slice(0, 16_000)}\n\`\`\`\n[/BUILDER-KONTEXT]`);
  });
});
