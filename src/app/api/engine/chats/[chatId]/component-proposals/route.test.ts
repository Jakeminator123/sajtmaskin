import { beforeEach, describe, expect, it, vi } from "vitest";

// Varje mockad modul exponerar bara läsfunktioner. En skrivande import i
// routen (skapa version, spara meddelande, uppdatera chatt) skulle därför
// fela redan vid import, och testet nedan låser att ingen sådan finns.
const mocks = vi.hoisted(() => ({
  tenant: { getEngineChatByIdForRequest: vi.fn() },
  repository: { getVersionsByChat: vi.fn() },
  registryChoice: { readRegistryChoiceBase: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: async (_req: Request, _key: string, fn: () => Promise<Response>) => fn(),
}));
vi.mock("@/lib/tenant", () => mocks.tenant);
vi.mock("@/lib/db/chat-repository-pg", () => mocks.repository);
vi.mock("@/lib/openclaw/registry-choice.server", () => mocks.registryChoice);
vi.mock("@/lib/config", () => ({ OPENCLAW: { gatewayToken: "proposal-test-secret" } }));

import { componentProposalSchema } from "@/lib/openclaw/component-proposal";
import { verifyRegistryAdviceReceipt } from "@/lib/openclaw/registry-advice-receipt.server";
import { POST } from "./route";

const filesRevision = "a".repeat(32);
const base = { versionId: "v2", filesRevision, planRevision: "b".repeat(64), routes: ["/", "/priser"] };

function context(chatId = "chat_1") {
  return { params: Promise.resolve({ chatId }) };
}

function req(body: unknown): Request {
  return new Request("http://localhost/api/engine/chats/chat_1/component-proposals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function proposalBody(overrides: Record<string, unknown> = {}) {
  return {
    proposalId: "assistant_1",
    versionId: "v2",
    customerRequest: "Kan du visa några sätt att visa våra priser?",
    action: { type: "propose_components", need: "En prislista med tre nivåer", section: "Priser", route: "/" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenant.getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1", messages: [] });
  mocks.repository.getVersionsByChat.mockResolvedValue([
    { id: "v2", chat_id: "chat_1", files_revision: filesRevision },
    { id: "v1", chat_id: "chat_1", files_revision: "c".repeat(32) },
  ]);
  mocks.registryChoice.readRegistryChoiceBase.mockResolvedValue(base);
});

describe("POST /api/engine/chats/[chatId]/component-proposals", () => {
  it("only has read functions to call", () => {
    for (const mocked of Object.values(mocks)) {
      for (const name of Object.keys(mocked)) expect(name).toMatch(/^(get|read)[A-Z]/);
    }
  });

  it("404 for a chat the caller does not own, before any read of versions", async () => {
    mocks.tenant.getEngineChatByIdForRequest.mockResolvedValueOnce(null);
    const res = await POST(req(proposalBody()), context("stolen"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "chat_not_found" });
    expect(mocks.repository.getVersionsByChat).not.toHaveBeenCalled();
  });

  it.each([
    ["broken json", "{"],
    ["missing need", proposalBody({ action: { type: "propose_components", section: "Priser" } })],
    ["wrong action type", proposalBody({ action: { type: "start_build", need: "Prislista" } })],
    ["unsafe proposal id", proposalBody({ proposalId: "../x" })],
    ["unknown key", { ...proposalBody(), files: [] }],
  ])("400 for an invalid body (%s)", async (_label, body) => {
    const res = await POST(req(body), context());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_body" });
    expect(mocks.repository.getVersionsByChat).not.toHaveBeenCalled();
  });

  it.each([["an older version", "v1"], ["an unknown version", "v9"]])(
    "409 stale_version for %s",
    async (_label, versionId) => {
      const res = await POST(req(proposalBody({ versionId })), context());
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ ok: false, error: "stale_version" });
      expect(mocks.registryChoice.readRegistryChoiceBase).not.toHaveBeenCalled();
    },
  );

  it("409 when the chat has no version yet", async () => {
    mocks.repository.getVersionsByChat.mockResolvedValueOnce([]);
    const res = await POST(req(proposalBody()), context());
    expect(res.status).toBe(409);
  });

  it("200 no_match when the catalog has nothing for the need", async () => {
    const res = await POST(req(proposalBody({
      action: { type: "propose_components", need: "Något helt eget", section: "Annat" },
    })), context());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: "no_match" });
  });

  it("200 with a schema-valid, signed proposal bound to the latest version", async () => {
    const res = await POST(req(proposalBody()), context());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.base).toEqual(base);
    const proposal = componentProposalSchema.parse(data.proposal);
    expect(proposal).toMatchObject({ proposalId: "assistant_1", versionId: "v2", filesRevision, section: "Priser" });
    expect(proposal.items[0]).toMatchObject({ id: "@sajtmaskin/pricing-section", installMode: "verified" });
    expect(verifyRegistryAdviceReceipt(proposal.receipt, {
      chatId: "chat_1", assistantMessageId: "assistant_1",
    }, "proposal-test-secret")).toBe(true);
    expect(mocks.registryChoice.readRegistryChoiceBase).toHaveBeenCalledWith(
      "chat_1", expect.objectContaining({ id: "v2" }), [],
    );
  });

  it("offers only the reference path when the version has no saved design plan", async () => {
    mocks.registryChoice.readRegistryChoiceBase.mockResolvedValueOnce(null);
    const res = await POST(req(proposalBody()), context());
    const data = await res.json();
    expect(data.base).toBeNull();
    const proposal = componentProposalSchema.parse(data.proposal);
    expect(proposal.items.every((item) => item.installMode === "reference")).toBe(true);
  });
});
