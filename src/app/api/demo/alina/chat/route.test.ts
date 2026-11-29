import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const access = vi.hoisted(() => ({ admin: vi.fn(), hosted: vi.fn(), status: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: access.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: access.hosted }));
vi.mock("@/lib/config", () => ({ OPENCLAW: { gatewayUrl: "https://gateway.example", gatewayToken: "", modelRoutingEnabled: true } }));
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
  access.admin.mockResolvedValue({ ok: true });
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
    vi.stubEnv("VERCEL_ENV", "preview");
    access.hosted.mockReturnValue(null);
    expect((await POST(request())).status).toBe(404);
    expect(access.admin).not.toHaveBeenCalled();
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
  it("routar småprat till den snabba agenten och lämnar ett konkret förslag som text", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      choices: [{ message: { content: "En bokningssektion passar här.\n[DEMOFÖRSLAG]\nLägg till en bokningssektion." } }],
    }));
    const result = await POST(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ answer: "En bokningssektion passar här.", proposal: "Lägg till en bokningssektion." });
    const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(sent.model).toBe("openclaw:sajtagenten-fast");
    expect(sent.messages[1].content).toContain("Kaffekoppen");
    expect(sent.messages.at(-1)).toEqual(payload.messages[0]);
    expect(sent).not.toHaveProperty("user");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.headers.get("cache-control")).toContain("no-store");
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
