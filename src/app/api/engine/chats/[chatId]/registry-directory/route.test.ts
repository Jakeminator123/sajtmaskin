import { beforeEach, describe, expect, it, vi } from "vitest";

// Routen får bara läsa: ägarkollen och katalogen.
const mocks = vi.hoisted(() => ({
  tenant: { getEngineChatByIdForRequest: vi.fn() },
  directory: { getRegistryDirectory: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/tenant", () => mocks.tenant);
vi.mock("@/lib/shadcn/registry-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/shadcn/registry-directory")>()),
  getRegistryDirectory: mocks.directory.getRegistryDirectory,
}));

import { parseRegistryDirectorySearch } from "@/lib/openclaw/registry-directory-search";
import { COMPONENT_PROPOSAL_NAMESPACES } from "@/lib/openclaw/registry-item-id";
import { parseRegistryDirectory } from "@/lib/shadcn/registry-directory";
import { POST } from "./route";

const DIRECTORY = parseRegistryDirectory([
  { name: "@magicui", url: "https://magicui.design/r/{name}", homepage: "https://magicui.design",
    description: "Animated components and text effects.", health: { status: "healthy" }, ranking: { score: 99, itemCount: 258 } },
  { name: "@shadcnblocks", url: "https://shadcnblocks.com/r/{name}.json",
    description: "Animated marketing blocks.", health: { status: "degraded" }, ranking: { score: 75, itemCount: 6907 } },
  { name: "@gone", description: "Animated text.", health: { status: "unavailable" }, ranking: { itemCount: 3 } },
]);

function context(chatId = "chat_1") {
  return { params: Promise.resolve({ chatId }) };
}

function req(body: unknown): Request {
  return new Request("http://localhost/api/engine/chats/chat_1/registry-directory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenant.getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1", messages: [] });
  mocks.directory.getRegistryDirectory.mockResolvedValue(DIRECTORY);
});

describe("POST /api/engine/chats/[chatId]/registry-directory", () => {
  it("only has read functions to call", () => {
    for (const mocked of Object.values(mocks)) {
      for (const name of Object.keys(mocked)) expect(name).toMatch(/^(get|read)[A-Z]/);
    }
  });

  it("404 for a chat the caller does not own, without reading the directory", async () => {
    mocks.tenant.getEngineChatByIdForRequest.mockResolvedValueOnce(null);
    const res = await POST(req({ queries: ["animated text"] }), context("stolen"));
    expect(res.status).toBe(404);
    expect(mocks.directory.getRegistryDirectory).not.toHaveBeenCalled();
  });

  it.each([
    ["broken json", "{"],
    ["no queries", { queries: [] }],
    ["too many queries", { queries: ["a1", "b2", "c3"] }],
    ["an address instead of a query", { queries: ["animated"], url: "https://evil.example/registries.json" }],
  ])("400 for an invalid body (%s)", async (_label, body) => {
    const res = await POST(req(body), context());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_body" });
  });

  it("returns matching registries with what is switched on, and no addresses", async () => {
    const res = await POST(req({ queries: ["animated text", "zzzqqq"] }), context());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await res.json();
    const search = parseRegistryDirectorySearch(data.search)!;
    expect(search.totalRegistries).toBe(3);
    expect(search.totalItems).toBe(258 + 6907 + 3);
    expect([...search.enabled].sort()).toEqual([...COMPONENT_PROPOSAL_NAMESPACES].sort());
    const [animated, none] = search.results;
    expect(animated.hits.map((hit) => [hit.name, hit.enabled])).toEqual([["@magicui", false], ["@shadcnblocks", true]]);
    expect(none.hits).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/https?:|\{name\}/u);
  });

  it("500 when the directory cannot be read, so the agent gets the unavailable turn", async () => {
    mocks.directory.getRegistryDirectory.mockRejectedValueOnce(new Error("HTTP 503"));
    const res = await POST(req({ queries: ["animated text"] }), context());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "search_failed" });
  });
});
