import { afterEach, describe, expect, it, vi } from "vitest";
import { getBuilderBridge, registerBuilderBridge, resetBuilderBridgeForTests } from "@/lib/openclaw/builder-bridge";
import { registryAdviceKind } from "@/lib/openclaw/registry-advice";
import type { ComponentProposal } from "@/lib/openclaw/component-proposal";
import {
  acceptComponentProposalItem,
  componentProposalRoutes,
  refineComponentProposalMessage,
  requestComponentProposal,
  requestComponentSearchTurn,
} from "./component-proposal-actions";

const filesRevision = "a".repeat(32);
const base = { versionId: "v1", filesRevision, planRevision: "b".repeat(64), routes: ["/", "/priser"] };
const proposal: ComponentProposal = {
  proposalId: "proposal_1", versionId: "v1", filesRevision, need: "Tydligare priser",
  section: "Priser", route: "/priser",
  items: [{
    id: "@sajtmaskin/pricing-section", title: "Prisdel", installMode: "verified",
    preview: { kind: "none" }, sourceRevision: "c".repeat(64),
  }],
  receipt: {
    itemIds: ["@sajtmaskin/pricing-section"], versionId: "v1", filesRevision,
    bodyDigest: "d".repeat(64), signature: "e".repeat(64),
  },
};
const input = {
  chatId: "chat_1", versionId: "v1", proposalId: "proposal_1", customerRequest: "Visa prisalternativ",
  action: {
    type: "propose_components" as const, need: "Tydligare priser", section: "Priser" as const, route: "/priser",
    candidates: undefined, queries: undefined,
  },
};

function stubFetch(response: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetBuilderBridgeForTests();
});

describe("componentProposalRoutes", () => {
  it("uses the agent's route when the version has no design plan", () => {
    expect(componentProposalRoutes(proposal, null)).toEqual(["/priser"]);
    expect(componentProposalRoutes(proposal, { routes: [] })).toEqual(["/priser"]);
  });

  it("puts the agent's route first when the plan has it", () => {
    expect(componentProposalRoutes(proposal, { routes: ["/", "/om", "/priser"] })).toEqual(["/priser", "/", "/om"]);
  });

  it("offers only the plan's pages when the agent guessed a page outside the plan", () => {
    expect(componentProposalRoutes({ route: "/gissad" }, { routes: ["/", "/priser"] })).toEqual(["/", "/priser"]);
  });
});

describe("requestComponentProposal", () => {
  it("posts a read-only request and returns the proposal with a filtered base", async () => {
    const fetchMock = stubFetch(Response.json({
      ok: true, proposal, base: { ...base, routes: ["/", "https://evil.test", "/priser"] },
    }));
    expect(await requestComponentProposal(input)).toEqual({ ok: true, proposal, base });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/chat_1\/component-proposals$/),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("drops a base without any usable page", async () => {
    stubFetch(Response.json({ ok: true, proposal, base: { ...base, routes: ["https://evil.test"] } }));
    expect(await requestComponentProposal(input)).toMatchObject({ ok: true, base: null });
  });

  it.each([
    ["409", () => Response.json({ ok: false, error: "stale_version" }, { status: 409 }), "stale_version"],
    ["409 without body", () => new Response(null, { status: 409 }), "stale_version"],
    ["no match", () => Response.json({ ok: false, error: "no_match" }), "no_match"],
    ["unknown failure", () => Response.json({ ok: false, error: "proposal_failed" }), "unavailable"],
    ["server error", () => Response.json({ ok: false, error: "proposal_failed" }, { status: 500 }), "unavailable"],
    ["not json", () => new Response("<html>", { status: 200 }), "unavailable"],
    ["invalid proposal", () => Response.json({ ok: true, proposal: { ...proposal, items: [] } }), "unavailable"],
    ["another proposal", () => Response.json({ ok: true, proposal: { ...proposal, proposalId: "other" } }), "unavailable"],
    ["another version", () => Response.json({ ok: true, proposal: { ...proposal, versionId: "v2" } }), "unavailable"],
    ["network error", () => new TypeError("offline"), "unavailable"],
  ] as const)("maps %s to %s with a Swedish message", async (_label, response, reason) => {
    stubFetch(response());
    const result = await requestComponentProposal(input);
    expect(result).toMatchObject({ ok: false, reason });
    expect(result.ok ? "" : result.message).toMatch(/\p{L}/u);
  });
});

describe("acceptComponentProposalItem", () => {
  it("refuses a verified item without a design-plan base and sends nothing", async () => {
    expect(getBuilderBridge()).toBeNull();
    const result = await acceptComponentProposalItem({
      proposal, item: proposal.items[0], route: "/priser", base: null,
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("installera exakt") });
  });

  it("sends a customized own block as a reference with the customer's words, never as an exact install", async () => {
    const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" }) as const);
    registerBuilderBridge({
      getChatId: () => "chat_1", getActiveVersionId: () => "v1", canSend: () => true,
      sendMessage, cancelGeneration: vi.fn(),
    });
    const result = await acceptComponentProposalItem({
      proposal, item: proposal.items[0], route: "/priser", base,
      adjustments: { placement: { mode: "top" }, customization: "  Tre nivåer,\n blå rubrik " },
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: true });
    const registryReference = {
      itemId: "@sajtmaskin/pricing-section", title: "Prisdel", section: "Priser", route: "/priser",
      placement: { mode: "top" }, customization: "Tre nivåer, blå rubrik",
    };
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('överst på sidan. Anpassa blocket så här: "Tre nivåer, blå rubrik".'),
      expect.objectContaining({ buildOrder: expect.objectContaining({ registryReference }) }),
    );
    const [, options] = sendMessage.mock.calls[0] as unknown as [string, { buildOrder: Record<string, unknown> }];
    expect(options.buildOrder).not.toHaveProperty("registryChoice");
    expect(options.buildOrder).not.toHaveProperty("registryAdviceReceipt");
  });
});

describe("requestComponentSearchTurn", () => {
  const hit = { id: "@shadcn/chart-bar-default", title: "Chart Bar Default", category: "charts", installMode: "reference" };

  it("posts the queries and formats the hits as the agent's internal turn", async () => {
    const fetchMock = stubFetch(Response.json({ ok: true, results: [{ query: "bar chart", hits: [hit] }] }));
    const turn = await requestComponentSearchTurn("chat_1", ["bar chart"]);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/chat_1\/component-search$/), expect.objectContaining({
      method: "POST", body: JSON.stringify({ queries: ["bar chart"] }),
    }));
    expect(turn).toContain("[Registerträffar]");
    expect(turn).toContain("- @shadcn/chart-bar-default | Chart Bar Default | charts | förlaga som byggs om");
  });

  it.each([
    ["a network error", new Error("offline")],
    ["a server error", Response.json({ ok: false, error: "search_failed" }, { status: 500 })],
    ["a foreign registry in the answer", Response.json({ ok: true, results: [{ query: "x1", hits: [{ ...hit, id: "@evil/x" }] }] })],
  ])("tells the agent to propose with queries after %s", async (_label, response) => {
    stubFetch(response);
    const turn = await requestComponentSearchTurn("chat_1", ["bar chart"]);
    expect(turn).toContain("[Registerträffar] Registren gick inte att söka i just nu.");
    expect(turn).not.toContain("@evil");
  });
});

describe("refineComponentProposalMessage", () => {
  it("is read as a comparison, so the turn never carries build consent", () => {
    const message = refineComponentProposalMessage("  mer avskalat,\n utan bilder ");
    expect(message).toBe("Föreslå andra blockalternativ: mer avskalat, utan bilder");
    expect(registryAdviceKind(message)).toBe("compare");
  });
});
