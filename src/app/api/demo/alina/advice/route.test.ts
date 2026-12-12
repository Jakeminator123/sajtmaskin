import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  hosted: vi.fn(),
  status: vi.fn(),
  post: vi.fn(),
  project: vi.fn(),
  messages: vi.fn(),
}));
vi.mock("@/lib/openclaw/alina-advice", async (original) => {
  const actual = await original<typeof import("@/lib/openclaw/alina-advice")>();
  mocks.messages.mockImplementation(actual.buildAdviceMessages);
  return { ...actual, buildAdviceMessages: mocks.messages };
});
vi.mock("@/lib/openclaw/alina-project-context", async (original) => ({
  ...(await original<typeof import("@/lib/openclaw/alina-project-context")>()),
  readAlinaProject: mocks.project,
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: mocks.hosted }));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: mocks.status,
}));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  OPENCLAW: { gatewayUrl: "https://gateway.example", gatewayToken: "test-key" },
}));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_r: Request, _k: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/openclaw/gateway-client", () => ({ postOpenClawChatCompletion: mocks.post }));

import { POST } from "./route";
import { observeLlmUsage } from "@/lib/observability/llm-usage";
import { ALINA_INIT_ROUTE } from "@/lib/openclaw/model-routing";
import { ROSA_ADVICE_QUESTION_MAX } from "@/lib/openclaw/alina-rosa-options";
function request(input: unknown = { prompt: "En enkel ateljé för keramik" }, run?: string) {
  return new NextRequest("https://preview.example/api/demo/alina/advice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stage: "scaffold", input, run }),
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.hosted.mockReturnValue(true);
  mocks.status.mockReturnValue({ surfaceEnabled: true });
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "one", name: "Eva" } });
});
describe("Alina recommendation gate", () => {
  it("låter Alina tolka en fri studiofråga mot verkliga val och respekterar låst struktur och bortval", async () => {
    vi.stubEnv("IMPLEMENT_UNDERSCORE_CLAW", "1");
    const send = (surface: string) => POST(new NextRequest("https://preview.example/api/demo/alina/advice", {
      method: "POST", body: JSON.stringify({
        surface, stage: "plan", question: "Vilka typsnitt passar för Bankkollen?",
        input: { prompt: "Bankkollen jämför banker", scaffoldId: "base-nextjs", excludedDossierIds: ["supabase-auth", "clerk-auth"] },
      }),
    }));
    expect((await send("rosa")).status).toBe(400);
    mocks.post.mockImplementation(async ({ body }) => {
      const context = JSON.parse(body.messages[1].content);
      expect(context.customerDisplayName).toBe("Eva");
      expect(body.messages[0].content).not.toContain("Eva");
      expect(Object.keys(context).indexOf("candidates")).toBeLessThan(Object.keys(context).indexOf("order"));
      expect(context.customerQuestion).toContain("Bankkollen");
      expect(context.candidates.some((c: { kind: string }) => c.kind === "scaffold")).toBe(false);
      expect(context.candidates.some((c: { registryId: string }) => c.registryId === "supabase-auth")).toBe(false);
      const choices = context.candidates.filter((c: { kind: string }) => c.kind === "variant").slice(0, 2)
        .map((c: { id: string; detail: string }) => {
          expect(c.detail).toContain("Rubrik ");
          return { id: c.id, title: "Typsnitt", reason: "Lätt att läsa banknamn.", effect: "Rubriken får ett tydligt uttryck." };
        });
      return { response: Response.json({ choices: [{ message: { content: JSON.stringify({ choices }) } }] }) };
    });
    try {
      const response = await send("studio");
      expect(response.status).toBe(200);
      const { choices } = await response.json();
      expect(choices).toHaveLength(2);
      expect(choices[0].kind).toBe("variant");
      expect(choices[0].id).not.toContain(":");
    } finally { vi.unstubAllEnvs(); }
  });
  it("skickar stegets fråga som kunddata till Alina endast från den rosa guiden", async () => {
    const send = (question: string, surface?: "rosa", selectedInSketch?: string[]) => POST(new NextRequest("https://preview.example/api/demo/alina/advice", {
      method: "POST",
      body: JSON.stringify({ stage: "scaffold", surface, question, selectedInSketch, input: { prompt: "En enkel ateljé för keramik" } }),
    }));
    expect((await send("Behöver kurserna en sida var?")).status).toBe(400);
    expect((await send("x".repeat(ROSA_ADVICE_QUESTION_MAX + 1), "rosa")).status).toBe(400);
    expect((await send("Mitt val?", "rosa", ["warm-local"])).status).toBe(400);
    expect((await send("Mitt val?", "rosa", ["base-nextjs", "landing-page"])).status).toBe(400);
    expect(mocks.post).not.toHaveBeenCalled();
    mocks.post.mockResolvedValueOnce({ response: Response.json({ choices: [{ message: { content: '{"choices":[]}' } }] }) });
    const response = await send("  Behöver kurserna en sida var?  ", "rosa", ["base-nextjs"]);
    expect(response.status).toBe(200);
    const { route, body } = mocks.post.mock.calls[0][0];
    expect(route.model).toBe("openclaw:alina-init");
    expect(JSON.parse(body.messages[1].content)).toMatchObject({
      stage: "scaffold", order: "En enkel ateljé för keramik", customerQuestion: "Behöver kurserna en sida var?",
      selectedInSketch: ["base-nextjs"], locked: { scaffold: null },
    });
    expect(body.messages[0].content).not.toContain("Behöver kurserna en sida var?");
    expect(await response.json()).toEqual({ choices: [] });
  });
  it("validerar funktioner och öppna markeringar mot just det synliga steget", async () => {
    const send = (stage: string, selectedInSketch: string[], guidance = {}) => POST(new NextRequest("https://preview.example/api/demo/alina/advice", {
      method: "POST",
      body: JSON.stringify({ stage, surface: "rosa", selectedInSketch, guidance, input: { prompt: "En fotoateljé" } }),
    }));
    expect((await send("dossiers", ["none", "gallery-lightbox"])).status).toBe(400);
    expect((await send("dossiers", ["gallery-lightbox"], { excludedDossierIds: ["gallery-lightbox"] })).status).toBe(400);
    expect((await send("scaffold", ["auto"], { buildTarget: "app" })).status).toBe(400);
    expect(mocks.post).not.toHaveBeenCalled();
    for (const [stage, selected] of [
      ["dossiers", ["resend-contact-form", "gallery-lightbox"]], ["dossiers", ["none"]],
      ["variant", ["auto"]], ["variant", ["warm-local"]], ["scaffold", ["auto"]],
    ] as [string, string[]][]) {
      mocks.post.mockResolvedValueOnce({ response: Response.json({ choices: [{ message: { content: '{"choices":[]}' } }] }) });
      expect((await send(stage, selected)).status).toBe(200);
      expect(JSON.parse(mocks.post.mock.lastCall![0].body.messages[1].content).selectedInSketch).toEqual(selected);
    }
  });
  it("stops before gateway dispatch on denied access, forged run, or an explicit scaffold", async () => {
    mocks.admin.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await POST(request())).status).toBe(403);
    expect((await POST(request(undefined, "forged"))).status).toBe(403);
    expect(
      (await POST(request({ prompt: "En sida om konst", scaffoldId: "portfolio" }))).status,
    ).toBe(409);
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it("returns a manual-choice fallback when the isolated agent is unavailable", async () => {
    mocks.post.mockResolvedValueOnce({ response: new Response(null, { status: 503 }) });
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("välja själv");
    expect(mocks.post.mock.calls[0][0].route.model).toBe("openclaw:alina-init");
    expect(mocks.post).toHaveBeenCalledOnce();
  });
  it("F30: journalför varje gatewayanrop en gång som egenkostnad utan version, också ett fel", async () => {
    const rows: Array<Record<string, unknown>> = [];
    const stop = observeLlmUsage((row) => rows.push(row as unknown as Record<string, unknown>));
    try {
      mocks.post.mockResolvedValueOnce({
        response: Response.json({
          choices: [{ message: { content: '{"choices":[]}' } }],
          usage: { prompt_tokens: 800, completion_tokens: 30, total_tokens: 830 },
        }),
        route: ALINA_INIT_ROUTE,
      }).mockResolvedValueOnce({ response: new Response(null, { status: 503 }), route: ALINA_INIT_ROUTE })
        .mockRejectedValueOnce(new Error("nät"));
      expect((await POST(request())).status).toBe(200);
      expect((await POST(request())).status).toBe(503);
      expect((await POST(request())).status).toBe(503);
    } finally {
      stop();
    }
    expect(rows).toEqual([
      expect.objectContaining({ phase: "openclaw", workload: "openclaw_demo_advice", userId: "one", versionId: null, ok: true, inputTokens: 800 }),
      expect.objectContaining({ workload: "openclaw_demo_advice", versionId: null, ok: false, errorCode: "gateway_status_503" }),
      expect.objectContaining({ workload: "openclaw_demo_advice", versionId: null, ok: false, errorCode: "gateway_unreachable" }),
    ]);
  });
  it("F30: en oläsbar 200 blir en lyckad rad utan tokens, och ett fel före anropet ger ingen rad", async () => {
    const rows: Array<Record<string, unknown>> = [];
    const stop = observeLlmUsage((row) => rows.push(row as unknown as Record<string, unknown>));
    try {
      mocks.post.mockResolvedValueOnce({ response: new Response("inte json", { status: 200 }), route: ALINA_INIT_ROUTE });
      expect((await POST(request())).status).toBe(503);
      mocks.messages.mockImplementationOnce(() => {
        throw new Error("meddelandet gick inte att bygga");
      });
      expect((await POST(request())).status).toBe(503);
    } finally {
      stop();
    }
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(rows).toEqual([
      expect.objectContaining({
        workload: "openclaw_demo_advice", ok: true, inputTokens: null,
        meta: expect.objectContaining({ customerBillable: false, costStatus: "unknown" }),
      }),
    ]);
  });
});

it("validates the version's project and a locked pink choice before advice", async () => {
  const send = (extra: object) =>
    POST(
      new NextRequest("https://preview.example/api/demo/alina/advice", {
        method: "POST",
        body: JSON.stringify({
          stage: "dossiers",
          surface: "rosa",
          input: { prompt: "En fotoateljé" },
          ...extra,
        }),
      }),
    );
  mocks.project.mockResolvedValue(null);
  expect((await send({ project: { projectId: "other", chatId: "other" } })).status).toBe(404);
  expect((await send({ project: { projectId: "one", versionId: "v1" } })).status).toBe(400);
  expect(
    (await send({ input: { prompt: "En fotoateljé", dossierIds: ["gallery-lightbox"] } })).status,
  ).toBe(409);
  expect(mocks.post).not.toHaveBeenCalled();
});

it("går via rosa textgateway utan talstudio och nekar avstängd gateway och produktion", async () => {
  mocks.hosted.mockReturnValue(null);
  const send = () => POST(new NextRequest("https://preview.example/api/demo/alina/advice", {
    method: "POST",
    body: JSON.stringify({ surface: "rosa", stage: "scaffold", input: { prompt: "En fotoateljé" } }),
  }));
  mocks.post.mockResolvedValueOnce({ response: new Response(null, { status: 503 }) });
  expect((await send()).status).toBe(503);
  expect(mocks.post).toHaveBeenCalledOnce();
  expect((await POST(request())).status).toBe(404);
  mocks.status.mockReturnValue({ surfaceEnabled: false });
  expect((await send()).status).toBe(404);
  mocks.status.mockReturnValue({ surfaceEnabled: true });
  vi.stubEnv("VERCEL_ENV", "production");
  try {
    expect((await send()).status).toBe(404);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(mocks.post).toHaveBeenCalledOnce();
});
