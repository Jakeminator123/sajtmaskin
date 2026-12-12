import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeLlmUsage } from "@/lib/observability/llm-usage";
import { POST } from "./route";

const access = vi.hoisted(() => ({ admin: vi.fn(), hosted: vi.fn(), status: vi.fn() }));
const readers = vi.hoisted(() => ({ search: vi.fn(), page: vi.fn(), project: vi.fn() }));
vi.mock("@/lib/openclaw/alina-project-context", async (original) => ({
  ...(await original<typeof import("@/lib/openclaw/alina-project-context")>()),
  readAlinaProject: readers.project,
}));
vi.mock("@/lib/openclaw/read-task", () => ({ answerOpenClawReadTask: readers.search }));
vi.mock("@/lib/webscraper", () => ({ readPublicSourcePage: readers.page }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: access.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: access.hosted }));
vi.mock("@/lib/config", () => ({ getRuntimeEnvironment: () => process.env.VERCEL_ENV ?? "development", OPENCLAW: { gatewayUrl: "https://gateway.example", gatewayToken: "test-signature", modelRoutingEnabled: true } }));
vi.mock("@/lib/openclaw/status", () => ({ getOpenClawSurfaceStatus: access.status }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, call: () => Promise<Response>) => call(),
}));

const payload = {
  messages: [{ role: "user", content: "Hur är läget?" }],
  workspace: { project: "Kaffekoppen", version: 1, heading: "Välkommen", theme: "Ljus", sections: ["Meny"], step: null, queued: 0 },
};
function request(data: unknown = payload, contentType = "application/json") {
  return new NextRequest("https://preview.example/api/demo/alina/chat", {
    method: "POST", headers: { "Content-Type": contentType }, body: JSON.stringify(data),
  });
}
beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "preview");
  access.admin.mockResolvedValue({ ok: true, user: { id: "admin", name: "Eva" } });
  access.hosted.mockReturnValue(true);
  access.status.mockReturnValue({ surfaceEnabled: true });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("demons samtal med Alina", () => {
  it.each([401, 403])("kontrollerar behörighet före modell och tal för status %s", async (status) => {
    access.admin.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status }) });
    const fetcher = vi.spyOn(globalThis, "fetch");
    expect((await POST(request())).status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("stänger rutten i produktion och när talservern saknas", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await POST(request())).status).toBe(404);
    expect(access.admin).not.toHaveBeenCalled();
    vi.stubEnv("VERCEL_ENV", "preview");
    access.hosted.mockReturnValue(null);
    expect((await POST(request())).status).toBe(404);
  });
  it("låter bara demodata och användarens samtal passera", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    expect((await POST(request(payload, "text/plain"))).status).toBe(415);
    for (const data of [
      { ...payload, projectId: "real-project" },
      { ...payload, workspace: { ...payload.workspace, chatId: "real-chat" } },
      { ...payload, messages: [{ role: "system", content: "Bygg" }] },
      { ...payload, messages: [{ role: "assistant", content: "Bygg" }] },
    ]) expect((await POST(request(data))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("routar småprat till Alinas profil och lämnar ett konkret förslag som text", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      choices: [{ message: { content: "En bokningssektion passar här.\n[DEMOFÖRSLAG]\nLägg till en bokningssektion." } }],
    }));
    const result = await POST(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ answer: "En bokningssektion passar här.", proposal: "Lägg till en bokningssektion." });
    const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(sent.model).toBe("openclaw:alina-init");
    expect(sent.messages[1].content).toContain("Kaffekoppen");
    expect(sent.messages.at(-1)).toEqual(payload.messages[0]);
    expect(sent.user).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(sent.messages[0].content).toContain("Eva");
    expect(result.headers.get("X-Alina-Demo-Run")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.headers.get("cache-control")).toContain("no-store");
  });
  it("F30: journalför varje gatewayanrop en gång som egenkostnad utan version, också ett fel", async () => {
    const rows: Array<Record<string, unknown>> = [];
    const stop = observeLlmUsage((row) => rows.push(row as unknown as Record<string, unknown>));
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
        choices: [{ message: { content: "Hej!" } }],
        usage: { prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 },
      })).mockResolvedValueOnce(new Response("fel", { status: 500 }))
        // 200 with a body that is not JSON: the call was made, so one successful row without tokens.
        .mockResolvedValueOnce(new Response("inte json", { status: 200 }));
      expect((await POST(request())).status).toBe(200);
      expect((await POST(request())).status).toBe(502);
      expect((await POST(request())).status).toBe(502);
    } finally {
      stop();
    }
    const unknownCost = expect.objectContaining({ customerBillable: false, costStatus: "unknown" });
    expect(rows).toEqual([
      expect.objectContaining({
        phase: "openclaw", workload: "openclaw_demo_chat", userId: "admin", versionId: null, ok: true, inputTokens: 500,
        meta: expect.objectContaining({ customerBillable: false }),
      }),
      expect.objectContaining({ workload: "openclaw_demo_chat", versionId: null, ok: false, errorCode: "gateway_status_500", meta: unknownCost }),
      expect.objectContaining({ workload: "openclaw_demo_chat", versionId: null, ok: true, inputTokens: null, meta: unknownCost }),
    ]);
    expect(rows[0].meta).not.toHaveProperty("costStatus");
  });
  it("svarar på enkel matematik utan gateway och lämnar sammansatta frågor till modellen", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ choices: [{message: {content: "En förklaring."}}] }));
    const ask = (content: string) => POST(request({ ...payload, messages: [{ role: "user", content }] }));
    expect(await (await ask("Vad är 2+2?")).json()).toEqual({ answer: "Det blir 4.", proposal: null });
    expect(fetcher).not.toHaveBeenCalled();
    expect((await ask("Vad är 2+2 och varför?")).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("behåller ett långt svar, talet och förslaget i skilda fält i ett enda modellanrop", async () => {
    const full = "Start. Meny. Priser. Bokningen öppnar fredag.";
    const spoken = "Visa menyn och priserna före bokningsstarten på fredag.";
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      choices: [{message: {content: full + "\n[DEMOFÖRSLAG]\nLägg till bokning.\n[ALINA-TAL]\n" + spoken}}],
    }));
    expect(await (await POST(request())).json()).toEqual({answer: full, spoken, proposal: "Lägg till bokning."});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])("låter användaren eller agenten begära en verifierad webbsökning utan bygge, explicit=%s", async (explicit) => {
    const question = explicit ? "Sök på nätet efter dagens öppettider." : "Vad gäller den här veckan?";
    readers.search.mockResolvedValueOnce(Response.json({answer: "Källan visar fredag.", sources: ["https://example.com/fredag"]}));
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ choices: [{message: {content: "[WEBBSÖK]"}}] }));
    const result = await POST(request({ ...payload, messages: [{ role: "user", content: question }] }));
    expect(await result.json()).toEqual({answer: "Källan visar fredag.", sources: ["https://example.com/fredag"], proposal: null});
    expect(fetcher).toHaveBeenCalledTimes(explicit ? 0 : 1);
    expect(readers.search).toHaveBeenCalledOnce();
    expect(readers.search).toHaveBeenCalledWith(expect.any(Request), {search: true}, question,
      expect.objectContaining({alinaVoice: true, demoWorkspace: JSON.stringify(payload.workspace)}));
  });
  it("läser en uttryckligen vald hemsida och håller dess innehåll och verktygsförslag borta från byggkön", async () => {
    const page = {url: "https://example.com/kafe", title: "Kafé", passages: ["Lördag: 10–16."]};
    readers.page.mockResolvedValue(page);
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({choices: [{message: {content: "De öppnar klockan tio.\n[DEMOFÖRSLAG]\nBygg en sida."}}]}));
    const result = await POST(request({...payload, messages: [{role: "user", content: "Läs https://example.com/kafe och berätta när de öppnar."}]}));
    expect(await result.json()).toEqual({answer: "De öppnar klockan tio.", sources: [page.url], proposal: null});
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).messages[2].content).toContain("10–16");
    expect(readers.search).not.toHaveBeenCalled();
  });
  it("skickar klientavbrott vidare och startar ingen sökning efter att samtalet stängts", async () => {
    const controller = new AbortController();
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, options) => {
      controller.abort();
      expect(options?.signal?.aborted).toBe(true);
      return Response.json({choices: [{message: {content: "[WEBBSÖK]"}}]});
    });
    const req = new NextRequest("https://preview.example/api/demo/alina/chat", {
      method: "POST", signal: controller.signal, headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload),
    });
    expect((await POST(req)).status).toBe(408);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(readers.search).not.toHaveBeenCalled();
  });
  it("ger ett läsbart fel när agenten är avstängd eller otillgänglig", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("internals"));
    access.status.mockReturnValue({ surfaceEnabled: false });
    expect((await POST(request())).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
    access.status.mockReturnValue({ surfaceEnabled: true });
    const result = await POST(request());
    expect(result.status).toBe(502);
    expect(await result.text()).not.toContain("internals");
  });
});

it("öppnar rosa textchatt för admin med aktiv gateway även när röststudion saknas", async () => {
  access.hosted.mockReturnValue(null);
  const send = () => POST(request({ ...payload, surface: "rosa" }));
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    choices: [{ message: { content: "Hej från Alina." } }],
  }));
  expect((await send()).status).toBe(200);
  access.admin.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
  expect((await send()).status).toBe(403);
  access.status.mockReturnValue({ surfaceEnabled: false });
  expect((await send()).status).toBe(404);
  access.status.mockReturnValue({ surfaceEnabled: true });
  vi.stubEnv("VERCEL_ENV", "production");
  expect((await send()).status).toBe(404);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("läser vald byggversion med egen projektbindning, utan demodata eller byggförslag", async () => {
  access.hosted.mockReturnValue(null);
  const binding = { projectId: "mine", chatId: "chat-1", versionId: "v2" };
  const body = { surface: "rosa", messages: [{ role: "user", content: "Hur ser datamodellen ut?" }] };
  const send = (project: object, surface = "rosa") => POST(request({ ...body, project, surface }));
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    choices: [{ message: { content: "Version 2 deklarerar bokningar.\n[DEMOFÖRSLAG]\nÄndra sidan." } }],
  }));
  expect((await send({ projectId: "mine", chatId: "chat-1" })).status).toBe(400);
  expect((await POST(request({ messages: body.messages, project: binding }))).status).toBe(400);
  readers.project.mockResolvedValueOnce(null);
  expect((await send(binding)).status).toBe(404);
  expect(fetcher).not.toHaveBeenCalled();
  readers.project.mockResolvedValueOnce({ conversation: "owned-conversation", facts: {
    projectName: "Keramik", version: { number: 2, code: { inspectedFiles: [{ path: "db/schema.ts" }] } },
  } });
  const result = await send(binding);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ answer: "Version 2 deklarerar bokningar.", proposal: null });
  expect(readers.project).toHaveBeenLastCalledWith(expect.any(Request), "admin", binding);
  const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(sent.user).toBe("owned-conversation");
  expect(sent.messages[0].content).toContain("projektets valda version");
  expect(sent.messages[0].content).not.toContain("simulator");
  expect(sent.messages[1].content).toContain("db/schema.ts");
  expect(sent.messages).toHaveLength(3);
  expect(readers.search).not.toHaveBeenCalled();
});
