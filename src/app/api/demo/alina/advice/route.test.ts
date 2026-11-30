import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), hosted: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: mocks.hosted }));
vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => ({ surfaceEnabled: true }),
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
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "one", name: "Eva" } });
});
describe("Alina recommendation gate", () => {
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
});
