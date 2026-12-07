import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  scopedVersion: vi.fn(),
  latestVersion: vi.fn(),
  resolveFileContext: vi.fn(),
  commit: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  OPENCLAW: {
    gatewayUrl: "https://gateway.example",
    gatewayToken: "secret",
    modelRoutingEnabled: true,
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (
    _req: NextRequest,
    _key: string,
    callback: () => Promise<Response>,
  ) => callback(),
}));

vi.mock("@/lib/credits/server", () => ({
  prepareCredits: vi.fn(async () => ({
    ok: true,
    cost: 1,
    commit: mocks.commit,
  })),
}));

vi.mock("@/lib/openclaw/status", () => ({
  getOpenClawSurfaceStatus: () => ({ surfaceEnabled: true }),
}));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest: mocks.scopedVersion,
  getLatestEngineVersionForChatForRequest: mocks.latestVersion,
}));

vi.mock("@/lib/openclaw/resolve-file-context", () => ({
  resolveFileContext: mocks.resolveFileContext,
}));

vi.mock("@/lib/db/services/transactions", () => {
  class InsufficientCreditsError extends Error {
    readonly required: number;
    readonly available: number;
    constructor(required: number, available: number) {
      super(`Insufficient credits: need ${required}, have ${available}`);
      this.name = "InsufficientCreditsError";
      this.required = required;
      this.available = available;
    }
  }
  return { InsufficientCreditsError };
});

import { InsufficientCreditsError } from "@/lib/db/services/transactions";
import { POST } from "./route";

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function request(context: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/openclaw/tips", {
    method: "POST",
    body: JSON.stringify({ context }),
  });
}

describe("POST /api/openclaw/tips", () => {
  it("returns tenant-safe 404 before reading files for an unowned chat", async () => {
    mocks.scopedVersion.mockResolvedValue(null);
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const response = await POST(
      request({
        chatId: "another-tenant-chat",
        activeVersionId: "another-tenant-version",
        _fileManifest: "client supplied secret-looking manifest",
      }),
    );

    expect(response.status).toBe(404);
    expect(mocks.resolveFileContext).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("replaces a client manifest with bounded server-owned context", async () => {
    mocks.scopedVersion.mockResolvedValue({ version: { id: "owned-version" } });
    mocks.resolveFileContext.mockResolvedValue({
      manifest: "  app/page.tsx (tsx, 100b)",
      files: [],
      fullText: null,
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ choices: [{ message: { content: "Justera rubriken." } }] }),
    );

    const response = await POST(
      request({
        chatId: "owned-chat",
        activeVersionId: "owned-version",
        _fileManifest: "MALICIOUS CLIENT MANIFEST",
      }),
    );
    const upstreamBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const contextMessage = upstreamBody.messages[1].content as string;

    expect(response.status).toBe(200);
    expect(contextMessage).toContain("app/page.tsx");
    expect(contextMessage).not.toContain("MALICIOUS CLIENT MANIFEST");
    expect(upstreamBody.model).toBe("openclaw:sajtagenten-fast");
  });

  it("bounds client-supplied UI surfaces in the prompt", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ choices: [{ message: { content: "Justera rubriken." } }] }),
    );

    const response = await POST(
      request({
        uiSurfaces: Array.from({ length: 25 }, (_, index) => `surface-${index}`),
      }),
    );
    const upstreamBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const contextMessage = upstreamBody.messages[1].content as string;

    expect(response.status).toBe(200);
    expect(contextMessage).toContain("surface-19");
    expect(contextMessage).not.toContain("surface-20");
  });

  it("H03: charges the tip without overdraft and answers 402 instead of a negative balance", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: "Justera rubriken." } }] }),
    );

    const charged = await POST(request({}));
    expect(charged.status).toBe(200);
    expect(mocks.commit).toHaveBeenCalledWith({ rejectIfNegative: true });

    mocks.commit.mockRejectedValueOnce(new InsufficientCreditsError(2, 1));
    const raced = await POST(request({}));
    expect(raced.status).toBe(402);
    const body = await raced.json();
    expect(body).toMatchObject({ success: false, insufficientCredits: true, required: 2, current: 1 });
    expect(body.tip).toBeUndefined();
  });

  it("does not expose gateway failure details", async () => {
    mocks.latestVersion.mockResolvedValue(null);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("connect ECONNREFUSED gateway.internal:443 token=secret"),
    );

    const response = await POST(request({}));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      success: false,
      error: "Gateway unreachable",
      detail: "Upstream request failed",
    });
  });
});
