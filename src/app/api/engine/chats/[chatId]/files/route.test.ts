import { beforeEach, describe, expect, it, vi } from "vitest";

const shouldUseV0Fallback = vi.hoisted(() => vi.fn(() => false));
const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const getVersionFiles = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const updateVersionFiles = vi.hoisted(() => vi.fn());
const getPreferredVersion = vi.hoisted(() => vi.fn());
const getLatestVersion = vi.hoisted(() => vi.fn());
const repairGeneratedFiles = vi.hoisted(() =>
  vi.fn((files: unknown) => ({ files, fixes: [] as unknown[] })),
);
const materializeImagesInTextFiles = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tenant", () => ({
  getChatByV0ChatIdForRequest: vi.fn(),
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
}));

vi.mock("@/lib/db/client", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => []),
        })),
      })),
    })),
  },
}));

vi.mock("@/lib/db/schema", () => ({
  versions: {
    pinned: Symbol("pinned"),
    chatId: Symbol("chatId"),
    id: Symbol("id"),
    v0VersionId: Symbol("v0VersionId"),
  },
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  or: vi.fn(),
  sql: (strings: TemplateStringsArray) => ({
    op: "sql",
    text: strings?.join?.("") ?? "",
  }),
}));

vi.mock("@/lib/gen/engine", () => ({
  shouldUseV0Fallback,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
  getVersionFilesSnapshot,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getPreferredVersion,
  getLatestVersion,
  updateVersionFiles,
}));

vi.mock("@/lib/images/image-assets", () => ({
  materializeImagesInTextFiles,
}));

vi.mock("@/lib/providers/errors/normalize-provider-error", () => ({
  normalizeProviderError: (err: unknown) => ({
    message: err instanceof Error ? err.message : "Unknown error",
    code: "error",
    status: 500,
  }),
}));

vi.mock("@/lib/gen/autofix/repair-generated-files", () => ({
  repairGeneratedFiles,
}));

import { DELETE, GET, PATCH, PUT } from "./route";
import { VersionLeaseHeldError } from "@/lib/db/version-lease-error";
import {
  acquireChatGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";

describe("own-engine file route parity", () => {
  beforeEach(() => {
    shouldUseV0Fallback.mockReturnValue(false);
    getEngineVersionForChatByIdForRequest.mockReset();
    getEngineChatByIdForRequest.mockReset();
    getVersionFiles.mockReset();
    getVersionFilesSnapshot.mockReset();
    updateVersionFiles.mockReset();
    getPreferredVersion.mockReset();
    getLatestVersion.mockReset();
    repairGeneratedFiles.mockReset();
    repairGeneratedFiles.mockImplementation((files: unknown) => ({ files, fixes: [] }));
  });

  it("updates a single own-engine file via PATCH without touching the v0 path", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      version: { id: "ver_1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "src/app/page.tsx", content: "old content", language: "tsx" },
    ]);
    updateVersionFiles.mockResolvedValue(true);

    const response = await PATCH(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver_1",
          fileName: "src/app/page.tsx",
          content: "new content",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    // Material user edit: the write must reset any promoted/passed verdict —
    // the old verdict described the previous file contents (post-#351 P1).
    expect(updateVersionFiles).toHaveBeenCalledWith(
      "ver_1",
      JSON.stringify([{ path: "src/app/page.tsx", content: "new content", language: "tsx" }]),
      // F07 (R1): the customer's own save closes an open build order.
      { invalidateVerification: true, customerEdit: true },
    );
  });

  it("deletes a single own-engine file via DELETE without touching the v0 path", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      version: { id: "ver_1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "src/app/page.tsx", content: "page", language: "tsx" },
      { path: "src/lib/util.ts", content: "util", language: "ts" },
    ]);
    updateVersionFiles.mockResolvedValue(true);

    const response = await DELETE(
      new Request(
        "https://example.com/api/engine/chats/chat_1/files?versionId=ver_1&fileName=src%2Fapp%2Fpage.tsx",
        {
          method: "DELETE",
        },
      ),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(updateVersionFiles).toHaveBeenCalledWith(
      "ver_1",
      JSON.stringify([{ path: "src/lib/util.ts", content: "util", language: "ts" }]),
      // F07 (R1): the customer's own save closes an open build order.
      { invalidateVerification: true, customerEdit: true },
    );
  });

  it.each([
    "?versionId=ver_1&fileName=../secret.txt",
    `?versionId=${"x".repeat(201)}&fileName=src%2Fapp%2Fpage.tsx`,
  ])("rejects invalid DELETE query fields before version lookup: %s", async (query) => {
    const response = await DELETE(
      new Request(`https://example.com/api/engine/chats/chat_1/files${query}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(400);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(updateVersionFiles).not.toHaveBeenCalled();
  });

  it("rejects an oversized GET version id before chat lookup", async () => {
    const response = await GET(
      new Request(
        `https://example.com/api/engine/chats/chat_1/files?versionId=${"x".repeat(201)}`,
      ),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(400);
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });
});

describe("PUT/PATCH /files request failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["PUT", PUT],
    ["PATCH", PATCH],
  ] as const)("%s rejects malformed JSON before ownership lookups", async (method, handler) => {
    const response = await handler(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method,
        headers: { "Content-Type": "application/json" },
        body: "not-json",
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(400);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unsafe path",
      PATCH,
      { versionId: "ver_1", fileName: "../secret.txt", content: "x" },
    ],
    [
      "oversized UTF-8 content",
      PUT,
      {
        versionId: "ver_1",
        files: [{ name: "app/page.tsx", content: "é".repeat(1024 * 1024 + 1) }],
      },
    ],
  ] as const)("rejects %s before ownership lookups", async (_label, handler, body) => {
    const response = await handler(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: handler === PUT ? "PUT" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(400);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("rejects an edit that would exceed the combined preview payload budget", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver_1" } });
    getVersionFiles.mockResolvedValue(
      Array.from({ length: 6 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        content: "x".repeat(2 * 1024 * 1024),
        language: "ts",
      })),
    );

    const response = await PATCH(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver_1", fileName: "src/extra.ts", content: "x" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Updated files exceed the preview file budget",
    });
    expect(updateVersionFiles).not.toHaveBeenCalled();
  });

  it("does not expose persistence failures", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver_1" } });
    getVersionFiles.mockResolvedValue([]);
    updateVersionFiles.mockRejectedValue(new Error("database host secret"));

    const response = await PATCH(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver_1", fileName: "app/page.tsx", content: "x" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to update file", code: "error" });
  });
});

describe("PUT/PATCH /files under an active version lease (P1 files_json false-green-rest)", () => {
  beforeEach(() => {
    shouldUseV0Fallback.mockReturnValue(false);
    getEngineVersionForChatByIdForRequest.mockReset();
    getVersionFiles.mockReset();
    updateVersionFiles.mockReset();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver_1" } });
    getVersionFiles.mockResolvedValue([
      { path: "src/app/page.tsx", content: "old content", language: "tsx" },
    ]);
  });

  it("PUT returns 409 version_busy (retryable) when a verify/repair job holds the lease", async () => {
    // The canonical writer throws when a foreign lease blocks the write; the
    // route must translate it to the same retryable 409 the quality-gate emits.
    updateVersionFiles.mockRejectedValue(new VersionLeaseHeldError("ver_1"));

    const response = await PUT(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver_1",
          files: [{ name: "src/app/page.tsx", content: "new content" }],
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code?: string; retryable?: boolean };
    expect(body.code).toBe("version_busy");
    expect(body.retryable).toBe(true);
    // The write was attempted once and blocked atomically — no retry-around.
    expect(updateVersionFiles).toHaveBeenCalledTimes(1);
  });

  it("PATCH returns 409 version_busy when a verify/repair job holds the lease", async () => {
    updateVersionFiles.mockRejectedValue(new VersionLeaseHeldError("ver_1"));

    const response = await PATCH(
      new Request("https://example.com/api/engine/chats/chat_1/files", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver_1",
          fileName: "src/app/page.tsx",
          content: "new content",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code?: string };
    expect(body.code).toBe("version_busy");
  });

  it("DELETE returns 409 version_busy when a verify/repair job holds the lease", async () => {
    updateVersionFiles.mockRejectedValue(new VersionLeaseHeldError("ver_1"));

    const response = await DELETE(
      new Request(
        "https://example.com/api/engine/chats/chat_1/files?versionId=ver_1&fileName=src%2Fapp%2Fpage.tsx",
        { method: "DELETE" },
      ),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code?: string; retryable?: boolean };
    expect(body.code).toBe("version_busy");
    expect(body.retryable).toBe(true);
  });
});

describe("PUT/PATCH/DELETE /files during a build (chat lock)", () => {
  const params = { params: Promise.resolve({ chatId: "chat_1" }) };
  const requests = {
    PUT: () => PUT(new Request("https://example.com/api/engine/chats/chat_1/files", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionId: "ver_1", files: [{ name: "src/app/page.tsx", content: "new content" }] }),
    }), params),
    PATCH: () => PATCH(new Request("https://example.com/api/engine/chats/chat_1/files", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionId: "ver_1", fileName: "src/app/page.tsx", content: "new content" }),
    }), params),
    DELETE: () => DELETE(new Request(
      "https://example.com/api/engine/chats/chat_1/files?versionId=ver_1&fileName=src%2Fapp%2Fpage.tsx",
      { method: "DELETE" },
    ), params),
  };
  beforeEach(() => {
    resetChatGenerationLocksForTests();
    shouldUseV0Fallback.mockReturnValue(false);
    getEngineVersionForChatByIdForRequest.mockReset();
    getVersionFiles.mockReset();
    updateVersionFiles.mockReset();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver_1" } });
    getVersionFiles.mockResolvedValue([
      { path: "src/app/page.tsx", content: "old content", language: "tsx" },
      { path: "src/lib/util.ts", content: "util", language: "ts" },
    ]);
    updateVersionFiles.mockResolvedValue(true);
  });

  it.each(["PUT", "PATCH", "DELETE"] as const)(
    "%s answers the build's 409 and writes nothing while a build holds the chat lock, and saves once it is free",
    async (method) => {
      const build = await acquireChatGenerationLock("chat_1");
      if (build.status !== "acquired") throw new Error("test setup: lock not acquired");
      const refused = await requests[method]();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: "generation_in_progress", reason: "generation_in_progress", chatId: "chat_1",
      });
      expect(updateVersionFiles).not.toHaveBeenCalled();

      await releaseChatGenerationLock(build.lock);
      const saved = await requests[method]();
      expect(saved.status).toBe(200);
      expect(updateVersionFiles).toHaveBeenCalledOnce();
      expect((await acquireChatGenerationLock("chat_1")).status).toBe("acquired");
    },
  );

  it("a build that starts while an in-place save is being written is refused", async () => {
    let finishSave!: () => void;
    updateVersionFiles.mockImplementationOnce(
      () => new Promise((resolve) => { finishSave = () => resolve(true); }),
    );
    const saving = requests.PATCH();
    await vi.waitFor(() => expect(updateVersionFiles).toHaveBeenCalledOnce());
    expect(await acquireChatGenerationLock("chat_1")).toEqual({ status: "held" });
    finishSave();
    expect((await saving).status).toBe(200);
    expect((await acquireChatGenerationLock("chat_1")).status).toBe("acquired");
  });
});

describe("GET /files reads persisted snapshots only", () => {
  const files = [
    { path: "app/page.tsx", content: 'export default function Page() { return <img src="https://remote.example/image.png"> }', language: "tsx" },
    { path: "env.example", content: "EXAMPLE=1", language: "text" },
  ];
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver_1" } });
    getVersionFiles.mockResolvedValue(files);
    getVersionFilesSnapshot.mockResolvedValue({ files, filesRevision: "rev-v1" });
    getPreferredVersion.mockResolvedValue({ id: "ver_1" });
    repairGeneratedFiles.mockImplementation(() => { throw new Error("GET must not heal"); });
    materializeImagesInTextFiles.mockRejectedValue(new Error("GET must not upload"));
  });

  it.each(["", "&materialize=1"])("returns the unchanged selected snapshot with legacy query %s", async (query) => {
    const res = await GET(new Request("http://localhost/api/engine/chats/chat_1/files?versionId=ver_1" + query), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ versionId: "ver_1", filesRevision: "rev-v1", files: files.map(f => ({
      name: f.path, content: f.content, language: f.language,
    })) });
    expect(repairGeneratedFiles).not.toHaveBeenCalled();
    expect(materializeImagesInTextFiles).not.toHaveBeenCalled();
    expect(updateVersionFiles).not.toHaveBeenCalled();
  });

  it("reads without mutation even with Blob configured and an aborted request", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "mock-token");
    try {
      const controller = new AbortController();
      controller.abort();
      const res = await GET(new Request("http://localhost/api/engine/chats/chat_1/files?versionId=ver_1&materialize=1", {
        signal: controller.signal,
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
      expect(res.status).toBe(200);
      expect((await res.json()).files[0].content).toBe(files[0].content);
      expect(updateVersionFiles).not.toHaveBeenCalled();
      expect(materializeImagesInTextFiles).not.toHaveBeenCalled();
      expect(repairGeneratedFiles).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("preserves tenant guards and refuses an unscoped version", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/engine/chats/chat_1/files?versionId=foreign&materialize=1"), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(404);
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(updateVersionFiles).not.toHaveBeenCalled();
  });

  it("reads the preferred snapshot when no version was requested", async () => {
    const res = await GET(new Request("http://localhost/api/engine/chats/chat_1/files"), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).versionId).toBe("ver_1");
    expect(getVersionFilesSnapshot).toHaveBeenCalledWith("ver_1");
    expect(updateVersionFiles).not.toHaveBeenCalled();
  });
});

