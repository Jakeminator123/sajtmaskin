import { afterEach, describe, expect, it, vi } from "vitest";
import { postPreviewHeartbeat, postPreviewHibernate } from "./api";

describe("postPreviewHibernate lifecycle fencing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("serializes an explicit legacy null token instead of omitting lifecycle identity", async () => {
    const fetchMock = vi.fn<
      (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    >(async () => new Response(JSON.stringify({ ok: true, hibernated: true })));
    vi.stubGlobal("fetch", fetchMock);

    await postPreviewHibernate({
      chatId: "chat_1",
      versionId: "v1",
      previewSessionId: "ps_1",
      lifecycleToken: null,
    });

    const init = fetchMock.mock.calls[0]?.[1];
    expect(init).toBeDefined();
    if (!init) throw new Error("fetch init missing");
    expect(JSON.parse(String(init.body))).toMatchObject({
      versionId: "v1",
      previewSessionId: "ps_1",
      lifecycleToken: null,
    });
  });
});

describe("postPreviewHeartbeat status", () => {
  afterEach(() => vi.unstubAllGlobals());

  const params = { chatId: "chat_1", versionId: "v1", previewSessionId: "ps_1", viewerId: "smv_1" };

  it("returns the HTTP status with the body, so the hook can back off on 429/503", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 })),
    );
    await expect(postPreviewHeartbeat(params)).resolves.toEqual({
      status: 429,
      data: { error: "Too many requests" },
    });
  });

  it("keeps the status when the body is not JSON, and null status on a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    await expect(postPreviewHeartbeat(params)).resolves.toEqual({ status: 503, data: null });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    await expect(postPreviewHeartbeat(params)).resolves.toEqual({ status: null, data: null });
  });
});
