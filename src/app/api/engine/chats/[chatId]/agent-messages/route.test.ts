import { afterEach, describe, expect, it, vi } from "vitest";

const getChat = vi.hoisted(() => vi.fn());
const listMessages = vi.hoisted(() => vi.fn());
const appendMessages = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest: getChat,
}));
vi.mock("@/lib/db/services/agent-messages", () => ({
  listAgentMessages: listMessages,
  appendAgentMessages: appendMessages,
}));
vi.mock("@/lib/config", () => ({ OPENCLAW: { gatewayToken: "receipt-test-secret" } }));

import { GET, POST } from "./route";
import { signRegistryAdviceReceipt } from "@/lib/openclaw/registry-advice-receipt.server";

function context(chatId: string) {
  return { params: Promise.resolve({ chatId }) };
}

function req(method: "GET" | "POST", body?: unknown): Request {
  return new Request("http://localhost/api/engine/chats/chat_1/agent-messages", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/engine/chats/[chatId]/agent-messages", () => {
  it("404 när chatten inte ägs — och läser aldrig DB", async () => {
    getChat.mockResolvedValue(null);
    const res = await GET(req("GET"), context("stolen"));
    expect(res.status).toBe(404);
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("returnerar raderna med ISO-tid", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    listMessages.mockResolvedValue([
      {
        id: "oc-1",
        chatId: "chat_1",
        role: "user",
        kind: "chat",
        content: "Vad tycker du?",
        meta: { anchorBuilderMessageId: "assistant-1" },
        createdAt: new Date("2026-10-22T10:00:00.000Z"),
      },
    ]);
    const res = await GET(req("GET"), context("chat_1"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { messages: Array<Record<string, unknown>> };
    expect(data.messages).toEqual([
      {
        id: "oc-1",
        role: "user",
        kind: "chat",
        content: "Vad tycker du?",
        meta: { anchorBuilderMessageId: "assistant-1" },
        createdAt: "2026-10-22T10:00:00.000Z",
      },
    ]);
  });

  it("only reloads a valid receipt on its original assistant reply and retains other history metadata", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    const id = "advice-receipt";
    const content = "1. @sajtmaskin/restaurant-menu-list";
    const receipt = signRegistryAdviceReceipt({ chatId: "chat_1", assistantMessageId: id }, content, {
      itemIds: ["@sajtmaskin/restaurant-menu-list"], versionId: "v1", filesRevision: null,
    }, "receipt-test-secret");
    const anchor = { anchorBuilderMessageId: "a1" };
    const row = { id, role: "assistant", kind: "chat", content, createdAt: new Date(1),
      meta: { ...anchor, verifiedRegistryChoices: receipt } };
    listMessages.mockResolvedValue([
      row,
      { ...row, id: "replayed", content: "Ändrad text" },
      { ...row, role: "user" },
      { ...row, kind: "internal" },
      { ...row, meta: { ...anchor, verifiedRegistryChoices: { ...receipt, signature: "1".repeat(64) } } },
      { ...row, meta: { ...anchor, verifiedRegistryChoices: { itemIds: receipt.itemIds } } },
      { ...row, meta: null },
    ]);
    const { messages } = await (await GET(req("GET"), context("chat_1"))).json();
    expect(messages.map((message: { meta: unknown }) => message.meta))
      .toEqual([row.meta, anchor, anchor, anchor, anchor, anchor, null]);
  });
});

describe("POST /api/engine/chats/[chatId]/agent-messages", () => {
  it("404 när chatten inte ägs — och skriver aldrig", async () => {
    getChat.mockResolvedValue(null);
    const res = await POST(
      req("POST", { messages: [{ id: "x", role: "user", content: "hej" }] }),
      context("stolen"),
    );
    expect(res.status).toBe(404);
    expect(appendMessages).not.toHaveBeenCalled();
  });

  it("400 på ogiltig payload", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    const res = await POST(req("POST", { messages: [] }), context("chat_1"));
    expect(res.status).toBe(400);
    expect(appendMessages).not.toHaveBeenCalled();
  });

  it("persisterar med klientens tid och speglar builderTarget mot URL-chatten", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    appendMessages.mockResolvedValue(true);
    const res = await POST(
      req("POST", {
        messages: [
          {
            id: "oc-1",
            role: "assistant",
            kind: "chat",
            content: "Svar",
            timestamp: 1_700_000_000_000,
            meta: {
              anchorBuilderMessageId: null,
              builderTarget: { chatId: "other", versionId: "v9" },
            },
          },
          { id: "oc-2", role: "user", content: "[Byggresultat] x", kind: "internal" },
        ],
      }),
      context("chat_1"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ persisted: true, count: 2 });
    expect(appendMessages).toHaveBeenCalledWith("chat_1", [
      {
        id: "oc-1",
        role: "assistant",
        kind: "chat",
        content: "Svar",
        meta: { anchorBuilderMessageId: null, builderTarget: null },
        createdAt: new Date(1_700_000_000_000),
      },
      { id: "oc-2", role: "user", kind: "internal", content: "[Byggresultat] x", meta: null, createdAt: null },
    ]);
  });

  it("svarar persisted:false när DB saknas utan att fela", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    appendMessages.mockResolvedValue(false);
    const res = await POST(
      req("POST", { messages: [{ id: "oc-3", role: "user", content: "hej" }] }),
      context("chat_1"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ persisted: false, count: 1 });
  });

  it("only persists a registry receipt for its bound assistant reply, chat and content", async () => {
    getChat.mockResolvedValue({ id: "chat_1" });
    const content = "1. @sajtmaskin/restaurant-menu-list";
    const id = "receipt-1";
    const receipt = signRegistryAdviceReceipt({ chatId: "chat_1", assistantMessageId: id }, content, {
      itemIds: ["@sajtmaskin/restaurant-menu-list"], versionId: "v1", filesRevision: "a".repeat(32),
    }, "receipt-test-secret");
    const row = { id, role: "assistant", content, meta: { verifiedRegistryChoices: receipt } };
    const res = await POST(req("POST", { messages: [
      row,
      { ...row, id: "replayed-1" },
      { ...row, content: "Ändrat svar" },
      { ...row, role: "user" },
      { ...row, meta: { verifiedRegistryChoices: { ...receipt, signature: "1".repeat(64) } } },
    ] }), context("chat_1"));
    expect(res.status).toBe(200);
    const persisted = appendMessages.mock.calls[0][1] as typeof row[];
    expect(persisted.map((entry) => entry.meta.verifiedRegistryChoices)).toEqual([
      receipt, undefined, undefined, undefined, undefined,
    ]);

    await POST(req("POST", { messages: [row] }), context("chat_other"));
    expect(appendMessages.mock.calls[1][1][0].meta.verifiedRegistryChoices).toBeUndefined();
  });
});
