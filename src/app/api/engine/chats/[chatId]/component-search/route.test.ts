import { beforeEach, describe, expect, it, vi } from "vitest";

// Routen får bara läsa: ägarkollen och katalogen. En skrivande import skulle
// fela redan här, och testet nedan låser att ingen sådan finns.
const mocks = vi.hoisted(() => ({
  tenant: { getEngineChatByIdForRequest: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/tenant", () => mocks.tenant);

import { parseComponentSearchResults } from "@/lib/openclaw/component-search";
import { POST } from "./route";

function context(chatId = "chat_1") {
  return { params: Promise.resolve({ chatId }) };
}

function req(body: unknown): Request {
  return new Request("http://localhost/api/engine/chats/chat_1/component-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenant.getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1", messages: [] });
});

describe("POST /api/engine/chats/[chatId]/component-search", () => {
  it("only has read functions to call", () => {
    for (const mocked of Object.values(mocks)) {
      for (const name of Object.keys(mocked)) expect(name).toMatch(/^(get|read)[A-Z]/);
    }
  });

  it("404 for a chat the caller does not own", async () => {
    mocks.tenant.getEngineChatByIdForRequest.mockResolvedValueOnce(null);
    const res = await POST(req({ queries: ["pricing"] }), context("stolen"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "chat_not_found" });
  });

  it.each([
    ["broken json", "{"],
    ["no queries", { queries: [] }],
    ["too many queries", { queries: ["a1", "b2", "c3", "d4"] }],
    ["too short", { queries: ["x"] }],
    ["unknown key", { queries: ["pricing"], files: [] }],
    ["an address as registry", { queries: ["pricing"], registries: ["https://evil.example/r/{name}.json"] }],
    ["empty registry list", { queries: ["pricing"], registries: [] }],
  ])("400 for an invalid body (%s)", async (_label, body) => {
    const res = await POST(req(body), context());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_body" });
  });

  it("returns ranked hits per query with install mode and no block source", async () => {
    const res = await POST(req({ queries: ["bar chart", "prislista", "zzzqqq"] }), context());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await res.json();
    expect(data.ok).toBe(true);
    const results = parseComponentSearchResults(data.results)!;
    expect(results.map((result) => result.query)).toEqual(["bar chart", "prislista", "zzzqqq"]);

    const [charts, pricing, none] = results;
    expect(charts.hits.length).toBeGreaterThan(1);
    expect(charts.hits.every((hit) => hit.id.startsWith("@shadcn/chart-bar-") && hit.installMode === "reference")).toBe(true);
    expect(pricing.hits.some((hit) => hit.id === "@sajtmaskin/pricing-section" && hit.installMode === "verified")).toBe(true);
    expect(none.hits).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/"(?:files|content|registryDependencies)"/);
    expect(data.ignoredRegistries).toBeUndefined();
  });

  it("searches only within the requested registries that are switched on", async () => {
    const res = await POST(req({ queries: ["prislista", "bar chart"], registries: ["@sajtmaskin"] }), context());
    const data = await res.json();
    const results = parseComponentSearchResults(data.results)!;
    expect(results[0].hits.length).toBeGreaterThan(0);
    expect(results.flatMap((result) => result.hits).every((hit) => hit.id.startsWith("@sajtmaskin/"))).toBe(true);
    expect(results[1].hits.some((hit) => hit.id.startsWith("@shadcn/chart-"))).toBe(false);
    expect(data.ignoredRegistries).toBeUndefined();
  });

  it("says which requested registries are not switched on and never searches them", async () => {
    const res = await POST(req({ queries: ["animated text"], registries: ["@magicui"] }), context());
    const data = await res.json();
    expect(parseComponentSearchResults(data.results)).toEqual([{ query: "animated text", hits: [] }]);
    expect(data.ignoredRegistries).toEqual(["@magicui"]);

    const mixed = await (await POST(req({ queries: ["bar chart"], registries: ["@magicui", "@shadcn"] }), context())).json();
    const [charts] = parseComponentSearchResults(mixed.results)!;
    expect(charts.hits.length).toBeGreaterThan(0);
    expect(charts.hits.every((hit) => hit.id.startsWith("@shadcn/"))).toBe(true);
    expect(mixed.ignoredRegistries).toEqual(["@magicui"]);
  });
});
