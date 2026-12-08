import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getEngineChatByIdForRequest: vi.fn(),
  readComponentForAgent: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/tenant", () => ({ getEngineChatByIdForRequest: mocks.getEngineChatByIdForRequest }));
vi.mock("@/lib/openclaw/component-source.server", () => ({ readComponentForAgent: mocks.readComponentForAgent }));

import { POST } from "./route";

const context = (chatId = "chat_1") => ({ params: Promise.resolve({ chatId }) });
const req = (body: unknown) => new Request("http://localhost/api/engine/chats/chat_1/component-source", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const overview = (licensed: boolean) => ({
  id: licensed ? "@shadcnblocks/hero1" : "@shadcn/hero", title: "Hero", licensed,
  files: [{ path: "components/hero.tsx", lines: 3, exports: ["Hero"] }], dependencies: [], registryDependencies: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
});

describe("POST /api/engine/chats/[chatId]/component-source", () => {
  it("404 för en chatt som kunden inte äger", async () => {
    mocks.getEngineChatByIdForRequest.mockResolvedValueOnce(null);
    expect((await POST(req({ id: "@shadcn/hero" }), context("stolen"))).status).toBe(404);
    expect(mocks.readComponentForAgent).not.toHaveBeenCalled();
  });

  it("400 för ett id utanför de tillåtna registren", async () => {
    expect((await POST(req({ id: "https://evil.example/x" }), context())).status).toBe(400);
  });

  it("skickar fri källa men aldrig licensierad", async () => {
    mocks.readComponentForAgent.mockResolvedValueOnce({ overview: overview(false), files: [{ path: "components/hero.tsx", content: "fri-kod" }] });
    const free = await (await POST(req({ id: "@shadcn/hero" }), context())).json();
    expect(free.turn).toContain("fri-kod");

    mocks.readComponentForAgent.mockResolvedValueOnce({ overview: overview(true), files: [] });
    const licensed = await (await POST(req({ id: "@shadcnblocks/hero1" }), context())).json();
    expect(licensed.turn).toContain("licensierat register");
    expect(licensed.turn).toContain("components/hero.tsx: 3 rader");
  });

  it("säger att källan inte gick att läsa", async () => {
    mocks.readComponentForAgent.mockResolvedValueOnce(null);
    const data = await (await POST(req({ id: "@shadcn/hero" }), context())).json();
    expect(data.turn).toMatch(/^\[Blockkälla\] Källan för @shadcn\/hero gick inte att läsa/);
  });
});
