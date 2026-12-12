// @vitest-environment node
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), configured: vi.fn(), info: vi.fn(), tools: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, call: () => Promise<Response>) => call(),
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
vi.mock("@/lib/alina-library/library-client.server", async (original) => ({
  ...(await original<typeof import("@/lib/alina-library/library-client.server")>()),
  isLibraryConfigured: mocks.configured,
  readLibraryServerInfo: mocks.info,
  listLibraryTools: mocks.tools,
}));

import { LibraryClientError } from "@/lib/alina-library/library-client.server";
import { GET } from "./route";

const request = () => new NextRequest("https://preview.example/api/admin/alina-library/status");

beforeEach(() => {
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "admin-1", name: "Eva" } });
  mocks.configured.mockReturnValue(true);
  mocks.info.mockResolvedValue({ name: "shadcn-registry-studio", version: "4.1.0" });
  mocks.tools.mockResolvedValue([
    { name: "search_registries", title: "Search", description: "Search registries.", inputSchema: { type: "object" } },
  ]);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("registerlabbets status", () => {
  it("släpper inte igenom den som inte är admin", async () => {
    mocks.admin.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 403 }) });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.tools).not.toHaveBeenCalled();
  });

  it("visar server, version och verktyg när biblioteket svarar", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      configured: true,
      reachable: true,
      serverName: "shadcn-registry-studio",
      serverVersion: "4.1.0",
      tools: [{ name: "search_registries", title: "Search", description: "Search registries." }],
      problem: null,
    });
  });

  it("säger på svenska när biblioteket saknas eller inte svarar", async () => {
    mocks.configured.mockReturnValue(false);
    expect(await (await GET(request())).json()).toMatchObject({
      configured: false,
      reachable: false,
      problem: "Registerbiblioteket är inte inställt i den här miljön.",
    });
    expect(mocks.info).not.toHaveBeenCalled();

    mocks.configured.mockReturnValue(true);
    mocks.tools.mockRejectedValue(new LibraryClientError("http", "Forbidden", 401));
    const failed = await GET(request());
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({
      configured: true,
      reachable: false,
      tools: [],
      problem: "Registerbiblioteket nekade åtkomst. Nyckeln behöver kontrolleras.",
    });
  });
});
