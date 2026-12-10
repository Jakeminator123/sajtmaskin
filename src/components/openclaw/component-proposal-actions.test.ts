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
  requestRegistryDirectoryTurn,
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
      proposal: { ...proposal, placement: { mode: "replace" } }, item: proposal.items[0], route: "/priser", base: null,
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("installera exakt") });
  });

  it.each([
    ["automatic", undefined],
    ["a named section", { mode: "replace", anchor: "Våra paket" }],
  ] as const)("never sends an own block as an exact section replacement for %s placement", async (_label, placement) => {
    const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" }) as const);
    registerBuilderBridge({
      getChatId: () => "chat_1", getActiveVersionId: () => "v1", canSend: () => true,
      sendMessage, cancelGeneration: vi.fn(),
    });
    const placed: ComponentProposal = { ...proposal, ...(placement && { placement }) };
    // Både kundens val i ytan och ett anrop utan justeringar går referensvägen.
    for (const adjustments of [{ placement }, undefined]) {
      sendMessage.mockClear();
      const result = await acceptComponentProposalItem({
        proposal: placed, item: placed.items[0], route: "/priser", base, adjustments,
        target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
      });
      expect(result).toEqual({ ok: true });
      const [text, options] = sendMessage.mock.calls[0] as unknown as [string, { buildOrder: Record<string, unknown> }];
      expect(options.buildOrder).not.toHaveProperty("registryChoice");
      expect(options.buildOrder.registryReference).toEqual({
        itemId: "@sajtmaskin/pricing-section", title: "Prisdel", section: "Priser", route: "/priser",
        ...(placement && { placement }),
      });
      expect(text).toContain(placement ? "i stället för sektionen ”Våra paket”" : "där den passar bäst på sidan");
    }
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

  function bridge() {
    const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" }) as const);
    registerBuilderBridge({
      getChatId: () => "chat_1", getActiveVersionId: () => "v1", canSend: () => true,
      sendMessage, cancelGeneration: vi.fn(),
    });
    return sendMessage;
  }
  const reference = { id: "@shadcnblocks/pricing4", title: "Tre priskort", installMode: "reference", preview: { kind: "none" } } as const;

  it("carries the chosen page and an in-place replacement into the order text and the order", async () => {
    const sendMessage = bridge();
    const result = await acceptComponentProposalItem({
      proposal: { ...proposal, route: "/", items: [reference] }, item: reference, route: "/priser", base,
      adjustments: { placement: { mode: "replace" } },
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('Lägg in blocket "Tre priskort" som priser på /priser, i stället för den befintliga sektionen.'),
      expect.objectContaining({ buildOrder: expect.objectContaining({
        registryReference: { itemId: reference.id, title: "Tre priskort", section: "Priser", route: "/priser", placement: { mode: "replace" } },
      }) }),
    );
  });

  it("carries the untouched proposed placement into the order", async () => {
    const sendMessage = bridge();
    const placed: ComponentProposal = { ...proposal, placement: { mode: "after", anchor: "Tjänster" }, items: [reference] };
    await acceptComponentProposalItem({
      proposal: placed, item: reference, route: "/priser", base,
      adjustments: { placement: placed.placement },
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining("på /priser, direkt efter sektionen ”Tjänster”."),
      expect.objectContaining({ buildOrder: expect.objectContaining({
        registryReference: expect.objectContaining({ route: "/priser", placement: { mode: "after", anchor: "Tjänster" } }),
      }) }),
    );
  });

  it("never sends an own block as an exact install when the untouched placement is not a replacement", async () => {
    const sendMessage = bridge();
    const placed: ComponentProposal = { ...proposal, placement: { mode: "after", anchor: "Hero" } };
    const result = await acceptComponentProposalItem({
      proposal: placed, item: placed.items[0], route: "/priser", base,
      adjustments: { placement: placed.placement },
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: true });
    const [, options] = sendMessage.mock.calls[0] as unknown as [string, { buildOrder: Record<string, unknown> }];
    expect(options.buildOrder).not.toHaveProperty("registryChoice");
    expect(options.buildOrder.registryReference).toMatchObject({ route: "/priser", placement: { mode: "after", anchor: "Hero" } });
  });

  it("reports the builder's acceptance before the build is over, and a later failure as a failed build", async () => {
    let accepted = false;
    const sendMessage = vi.fn(async (_text: string, options?: { onTurnAccepted?: () => void }) => {
      options?.onTurnAccepted?.();
      expect(accepted).toBe(true);
      return { status: "failed", message: "tidsgräns" } as const;
    });
    registerBuilderBridge({
      getChatId: () => "chat_1", getActiveVersionId: () => "v1", canSend: () => true,
      sendMessage, cancelGeneration: vi.fn(),
    });
    const result = await acceptComponentProposalItem({
      proposal: { ...proposal, items: [reference] }, item: reference, route: "/priser", base,
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
      onAccepted: () => { accepted = true; },
    });
    expect(result).toEqual({ ok: false, error: "Bygget misslyckades: tidsgräns" });
  });

  it("keeps the exact install for an untouched replacement and binds it to the chosen page", async () => {
    const sendMessage = bridge();
    const placed: ComponentProposal = { ...proposal, route: "/", placement: { mode: "replace", anchor: "Våra paket" } };
    const result = await acceptComponentProposalItem({
      proposal: placed, item: placed.items[0], route: "/priser", base,
      // Förslagsytan släpper den förra sidans sektionsnamn när kunden byter sida.
      adjustments: { placement: { mode: "replace" } },
      target: { chatId: "chat_1", versionId: "v1" }, order: null, customerRequest: "Visa prisalternativ",
    });
    expect(result).toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining("i sektionen Priser på /priser."),
      expect.objectContaining({ buildOrder: expect.objectContaining({
        registryChoice: expect.objectContaining({ itemId: "@sajtmaskin/pricing-section", route: "/priser", section: "Priser" }),
      }) }),
    );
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

  it("sends the registries to search within and passes on the ones that were skipped", async () => {
    const fetchMock = stubFetch(Response.json({
      ok: true, results: [{ query: "bar chart", hits: [hit] }], ignoredRegistries: ["@magicui"],
    }));
    const turn = await requestComponentSearchTurn("chat_1", ["bar chart"], { registries: ["@shadcn", "@magicui"] });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/component-search$/), expect.objectContaining({
      body: JSON.stringify({ queries: ["bar chart"], registries: ["@shadcn", "@magicui"] }),
    }));
    expect(turn).toContain("sökningen hoppade över dem: @magicui");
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

describe("requestRegistryDirectoryTurn", () => {
  const search = {
    totalRegistries: 653,
    totalItems: 187_302,
    enabled: ["@shadcn", "@shadcnblocks"],
    results: [{ query: "animated text", hits: [
      { name: "@magicui", description: "Animated components.", itemCount: 258, health: "healthy", enabled: false },
    ] }],
  };

  it("posts the queries and formats the registries as the agent's internal turn", async () => {
    const fetchMock = stubFetch(Response.json({ ok: true, search }));
    const turn = await requestRegistryDirectoryTurn("chat_1", ["animated text"]);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/chat_1\/registry-directory$/), expect.objectContaining({
      method: "POST", body: JSON.stringify({ queries: ["animated text"] }),
    }));
    expect(turn).toContain("[Registerkatalog]");
    expect(turn).toContain("- @magicui | inte påslaget | 258 poster | «Animated components.»");
  });

  it.each([
    ["a network error", new Error("offline")],
    ["a server error", Response.json({ ok: false, error: "search_failed" }, { status: 500 })],
    ["an address in the answer", Response.json({ ok: true, search: {
      ...search, results: [{ query: "x1", hits: [{ ...search.results[0].hits[0], url: "https://evil/{name}" }] }],
    } })],
  ])("tells the agent the directory could not be read after %s", async (_label, response) => {
    stubFetch(response);
    const turn = await requestRegistryDirectoryTurn("chat_1", ["animated text"]);
    expect(turn).toContain("[Registerkatalog] Katalogen gick inte att läsa just nu.");
    expect(turn).not.toContain("evil");
  });
});

describe("refineComponentProposalMessage", () => {
  it("is read as a comparison, so the turn never carries build consent", () => {
    const message = refineComponentProposalMessage("  mer avskalat,\n utan bilder ");
    expect(message).toBe("Föreslå andra blockalternativ: mer avskalat, utan bilder");
    expect(registryAdviceKind(message)).toBe("compare");
  });

  it.each(["lägg till staplar i blått", "ändra färgerna till grönt", "byt till ett linjediagram"])(
    "H07: stays a comparison when the customer's words contain a build verb (%s)", (description) => {
      expect(registryAdviceKind(refineComponentProposalMessage(description))).toBe("compare");
    },
  );
});
