// @vitest-environment node
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryItemSource } from "@/lib/alina-library/contract";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), configured: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, call: () => Promise<Response>) => call(),
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
vi.mock("@/lib/alina-library/library-client.server", async (original) => ({
  ...(await original<typeof import("@/lib/alina-library/library-client.server")>()),
  isLibraryConfigured: mocks.configured,
}));
vi.mock("@/lib/alina-library/library-facts.server", () => ({ readLibraryItemSourceWithStatus: mocks.read }));
vi.mock("@/lib/alina-library/providers/sajtmaskin.server", () => ({
  isCatalogueRegistry: (registry: string) => registry === "@sajtmaskin",
}));

import { LibraryClientError } from "@/lib/alina-library/library-client.server";
import { GET } from "./route";

const request = (query: string) => new NextRequest(`https://preview.example/api/admin/alina-library/item?${query}`);

function source(exists: boolean): LibraryItemSource {
  return {
    ref: { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
    facts: {
      exists,
      type: exists ? "registry:ui" : null,
      description: null,
      fileCount: exists ? 1 : 0,
      files: exists ? ["accordion.tsx"] : [],
      dependencies: [],
      registryDependencies: [],
      license: null,
      sourceUrl: null,
      compatibility: exists ? "candidate" : "unknown",
      compatibilityReasons: exists ? [] : ["HTTP 404 från x.json."],
    },
    files: exists ? [{ path: "accordion.tsx", content: "export {}", type: "registry:ui" }] : [],
    dependencyFiles: [],
    npm: [],
    warnings: [],
  };
}

beforeEach(() => {
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "admin-1", name: "Eva" } });
  mocks.configured.mockReturnValue(true);
  mocks.read.mockResolvedValue({ source: source(true), definitive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("registerlabbets källa för en post", () => {
  it("släpper inte igenom den som inte är admin", async () => {
    mocks.admin.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request("registry=shadcn&name=accordion"))).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("kräver register och ett giltigt namn", async () => {
    for (const query of ["name=accordion", "registry=@shadcn", "registry=@shadcn&name=../x", "registry=@shadcn&name=a&extra=1"]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("ger källan med normaliserat register och stil", async () => {
    const response = await GET(request("registry=SHADCN&name=accordion&style=new-york-v4"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).files).toHaveLength(1);
    expect(mocks.read).toHaveBeenCalledWith(
      { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
      expect.any(AbortSignal),
    );
  });

  it("skiljer en post som saknas (404) från ett bibliotek som inte svarar (502)", async () => {
    mocks.read.mockResolvedValueOnce({ source: source(false), definitive: true });
    const missing = await GET(request("registry=@shadcn&name=nope"));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Posten finns inte i biblioteket.", reasons: ["HTTP 404 från x.json."] });

    mocks.read.mockResolvedValueOnce({ source: source(false), definitive: false });
    expect((await GET(request("registry=@shadcn&name=nope"))).status).toBe(502);

    mocks.read.mockRejectedValueOnce(new LibraryClientError("aborted", "aborted"));
    expect((await GET(request("registry=@shadcn&name=accordion"))).status).toBe(504);
  });

  it("svarar 503 utan bibliotek, men läser Sajtmaskins egna block ändå", async () => {
    mocks.configured.mockReturnValue(false);
    const closed = await GET(request("registry=@magicui&name=marquee"));
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({ error: "Registerbiblioteket är inte inställt i den här miljön." });
    expect((await GET(request("registry=sajtmaskin&name=saas-hero"))).status).toBe(200);
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });
});
