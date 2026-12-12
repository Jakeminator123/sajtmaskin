import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * OpenAI Fast hela vägen genom chattrouten (#2112, granskningens fynd 1 och 2).
 * Till skillnad från `route.test.ts` är kontextpolicyn, serverkontexten,
 * meddelandevalideringen och modellroutingen de riktiga: bara inloggning,
 * databas, kvot och gateway är utbytta. Kunden har slagit på Fast i en
 * ägarverifierad byggarchatt utan sparad version.
 */

const mocks = vi.hoisted(() => ({
  gateway: vi.fn(),
  lookupChat: vi.fn(),
  config: {
    gatewayUrl: "https://gateway.example",
    gatewayToken: "secret",
    debugEnabled: false,
    editEnabled: false,
    modelRoutingEnabled: true,
  },
}));

vi.mock("openai", () => ({ default: class { responses = { create: vi.fn() }; } }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => ({ id: "owner" })) }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: vi.fn() }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: () => null }));
vi.mock("@/lib/db/services/media", () => ({ getMediaLibraryItemById: vi.fn() }));
vi.mock("@/lib/db/services/live-review-runs", () => ({ getLiveReviewRunForVersion: vi.fn() }));
vi.mock("@/lib/db/services/live-review-grants", () => ({ readLiveReviewGrant: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/db/services/debug-findings", () => ({ queryDebugFindings: vi.fn() }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));
vi.mock("@/lib/config", () => ({ OPENCLAW: mocks.config, SECRETS: { openaiApiKey: "test-key" } }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _key: string, callback: () => Promise<Response>) => callback(),
}));
vi.mock("@/lib/openclaw/chat-quota", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openclaw/chat-quota")>()),
  admitOpenClawChatTurn: async () => ({ ok: true }),
}));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => ({ surfaceEnabled: true, surfaceStatus: "ready", blockers: [] }),
}));
vi.mock("@/lib/openclaw/live-review-access", () => ({
  isLiveReviewAutoGrantEnabled: () => false,
  isLiveReviewEnabled: () => false,
  shouldAttachOpenClawLiveReviewContext: () => false,
}));
vi.mock("@/lib/openclaw/read-task", () => ({ answerOpenClawReadTask: vi.fn() }));
// No saved version: the manifest and file contents stay out of these turns.
vi.mock("@/lib/openclaw/resolve-file-context", () => ({ resolveFileContext: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/openclaw/review-context", () => ({ buildOpenClawReviewContext: vi.fn() }));
vi.mock("@/lib/openclaw/preview-log-context", () => ({ buildOpenClawPreviewLogBlock: vi.fn() }));
vi.mock("@/lib/openclaw/debug/repo-context", () => ({
  buildOpenClawRepoContextBlock: vi.fn(),
  isRepoContextConfigured: () => false,
}));
vi.mock("@/lib/openclaw/debug/owner-token", () => ({ matchesOpenClawDebugToken: () => false }));
vi.mock("@/lib/openclaw/gateway-client", () => ({
  postOpenClawChatCompletion: (...args: unknown[]) => mocks.gateway(...args),
}));
vi.mock("@/lib/tenant", () => ({
  getAppProjectByIdForRequest: vi.fn().mockResolvedValue(null),
  getEngineChatByIdForRequest: mocks.lookupChat,
  getEngineVersionForChatByIdForRequest: vi.fn().mockResolvedValue(null),
  getLatestEngineVersionForChatForRequest: vi.fn().mockResolvedValue(null),
}));

import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { POST } from "./route";

const CURRENT_CODE = "export default function Home() {\n  return <main><h1>Välkommen</h1></main>;\n}\n";

function send(content: string, extra: Record<string, unknown> = {}) {
  return POST(new NextRequest("http://localhost/api/openclaw/chat", {
    method: "POST",
    body: JSON.stringify({
      messages: [{ role: "user", content }],
      context: { chatId: "my-chat", page: "builder", currentCode: CURRENT_CODE },
      fastMode: true,
      ...extra,
    }),
  }));
}

function dispatched(): { fastMode: boolean; route: { lane: string; reason: string } } {
  expect(mocks.gateway).toHaveBeenCalledOnce();
  return mocks.gateway.mock.calls[0][0];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lookupChat.mockResolvedValue({ id: "my-chat" });
  mocks.gateway.mockResolvedValue({
    response: new Response("stream", { status: 200 }),
    route: { lane: "balanced" },
  });
});

describe("OpenAI Fast through the chat route", () => {
  it("keeps Fast for a short question without code", async () => {
    const res = await send("Vad kostar en egen domän?");
    expect(res.status).toBe(200);
    expect(dispatched().fastMode).toBe(true);
  });

  // Fynd 1: ett ord som «förklara» eller «kod» lägger sidans kod i turen
  // (`light`). Svar där Alina läser kod går på standard, på samma spår.
  it.each(["Vad gör koden på startsidan?", "Förklara sidan för mig"])(
    "sends %s with the page's code on the standard tier",
    async (question) => {
      const res = await send(question);
      expect(res.status).toBe(200);
      const call = dispatched();
      expect(call.route).toMatchObject({ lane: "balanced", reason: "light_context" });
      expect(call.fastMode).toBe(false);
    },
  );

  // SM-174/SM-171: the cost row says what the turn ran on and which chat it belongs to.
  it.each([
    ["Vad kostar en egen domän?", "priority"],
    ["Vad gör koden på startsidan?", null],
  ])("records %s at tier %s, tied to the owned chat", async (question, tier) => {
    mocks.gateway.mockResolvedValueOnce({
      response: new Response(
        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8,"total_tokens":128}}\n\ndata: [DONE]\n\n',
      ),
      route: { lane: "balanced", model: "openclaw:sajtagenten-balanced", agentId: "sajtagenten-balanced", reason: "x" },
    });
    const res = await send(question);
    await res.text();
    expect(recordLlmUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      workload: "openclaw_chat",
      serviceTier: tier,
      chatId: "my-chat",
      userId: "owner",
    }));
  });

  // Fynd 2: utan befogenheter blir en order `change` före `attachment`, och
  // turen hamnar på ett lättare spår. En tur med bilaga är ändå alltid standard.
  it("sends a turn with an attachment on the standard tier without powers", async () => {
    const res = await send("Lägg bilden i hero", {
      buildConsent: true,
      carriedSourceImages: [{
        url: "https://store.public.blob.vercel-storage.com/kallbild.jpg",
        fromPage: "https://www.dg97.se/",
      }],
    });
    expect(res.status).toBe(200);
    const call = dispatched();
    expect(call.route.lane).not.toBe("strong");
    expect(call.fastMode).toBe(false);
  });
});
