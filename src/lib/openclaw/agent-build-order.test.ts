import { describe, expect, it } from "vitest";
import { parseChatRequestMeta } from "@/lib/api/engine/chats/parse-chat-request-meta";
import { sendMessageSchema } from "@/lib/validations/chat-schemas";
import {
  agentBuildOrderPart, appendAgentBuildReferences, filterBuildOrderSourceImages, parseAgentBuildOrder, parseAgentBuildOrderResult,
  parseAgentBuildReferences, resolveAgentBuildOrder,
} from "./agent-build-order";
import { sourceImageTextFilter } from "./source-page";
import { resolveAgentCapabilityCandidates } from "@/lib/gen/orchestrate/customer-intent";
import { registryReferenceCustomerOrder } from "./component-proposal";
import { parseOpenClawMessage } from "./text-field-actions";

const customer = { id: "turn-1", role: "user", content: "Behåll mejlen. Gör bara loggan modern." } as const;
const newer = { id: "turn-2", role: "user", content: "Vad kostar det?" } as const;
const read = { id: "read", role: "user", content: "[Filinnehåll] header", originatingTurnId: customer.id } as const;
const action = { id: "action", role: "assistant", content: "Jag förbereder ändringen.", turnId: read.id } as const;

describe("Alinas byggorder", () => {
  it("binds the plan to the actual customer across file reads and overlapping turns", () => {
    const references = { files: ["components/header.tsx"], packages: ["framer-motion"] };
    const parsed = parseOpenClawMessage(`<openclaw-action>${JSON.stringify({
      type: "start_build", prompt: "Ändra headern", references,
    })}</openclaw-action>`);
    expect(parsed.action?.type).toBe("start_build");
    if (parsed.action?.type !== "start_build") throw new Error("Missing action");
    const order = resolveAgentBuildOrder([customer, read, newer, action], action.id, parsed.action.references);
    expect(order).toEqual({ originalCustomerPrompt: customer.content, agentCustomerTurnId: customer.id, agentActionId: action.id, references });
    const meta = parseChatRequestMeta({ buildOrder: order });
    expect(meta.originalCustomerPrompt).toBe(customer.content);
    expect(agentBuildOrderPart(meta.buildOrder!)).toEqual({ type: "sajtagent-build-order", ...order });
    expect(appendAgentBuildReferences("Bygg enligt order", meta.buildOrder!)).toContain(JSON.stringify(references));
  });

  it("never promotes machine feedback or an unbound turn to the customer", () => {
    expect(resolveAgentBuildOrder([customer, { ...read, originatingTurnId: undefined }, action], action.id)).toBeNull();
    expect(resolveAgentBuildOrder([customer, { ...action, turnId: "absent" }], action.id)).toBeNull();
    expect(parseChatRequestMeta({ buildOrder: { originalCustomerPrompt: "stray" } }).buildOrder).toBeUndefined();
  });

  it("keeps Alina's capabilities and components through the send filter to the server (B3, B4)", () => {
    const image = "https://bilder.example/hero.jpg";
    const parsed = parseOpenClawMessage(`<openclaw-action>${JSON.stringify({
      type: "start_build", prompt: "Bygg jämförelsen",
      references: {
        files: [`components/${image}`], capabilities: ["content-comparison", "finns-inte", "visual-3d"],
        components: ["@shadcn/chart-bar-default", "@okänt/x"],
      },
    })}</openclaw-action>`);
    if (parsed.action?.type !== "start_build") throw new Error("Missing action");
    const order = resolveAgentBuildOrder([customer, read, newer, action], action.id, parsed.action.references);
    // Samma steg som sendViaBuilderBridge och ChatInterface: bildfiltret före utskick.
    const filtered = filterBuildOrderSourceImages(order, sourceImageTextFilter([], [], [image]));
    expect(filtered?.references).toEqual({
      capabilities: ["content-comparison", "finns-inte", "visual-3d"], components: ["@shadcn/chart-bar-default"],
    });
    const body = sendMessageSchema.parse({ message: "Bygg jämförelsen", meta: { buildOrder: filtered } });
    const meta = parseChatRequestMeta(body.meta);
    expect(meta.buildOrder?.references?.components).toEqual(["@shadcn/chart-bar-default"]);
    // Servern släpper bara katalogens id:n, aldrig 3D utan kundens egna ord.
    expect(resolveAgentCapabilityCandidates(meta.buildOrder?.references?.capabilities, {
      literalCustomerExclusions: [], orderedGame: false,
    })).toEqual(["content-comparison"]);
  });

  it("retains the original user row for older direct replies", () => {
    expect(resolveAgentBuildOrder([customer, { ...action, turnId: undefined }], action.id)?.originalCustomerPrompt).toBe(customer.content);
  });
});

describe("byggorder för ett valt referensblock", () => {
  const registryReference = {
    itemId: "@shadcnblocks/pricing4", title: "Tre priskort", section: "Priser", route: "/priser",
    placement: { mode: "replace", anchor: "Priser" },
  } as const;
  const order = {
    originalCustomerPrompt: registryReferenceCustomerOrder(registryReference),
    agentCustomerTurnId: "turn-1",
    agentActionId: "proposal-1",
    registryReference,
  };
  const registryChoice = {
    versionId: "v1", filesRevision: "a".repeat(32), planRevision: "b".repeat(64),
    itemId: "@sajtmaskin/pricing-section", route: "/", section: "Priser", sourceRevision: "c".repeat(64),
  } as const;

  it("round-trips registryReference through the request meta and the stored part", () => {
    expect(parseAgentBuildOrder(order)).toEqual(order);
    const meta = parseChatRequestMeta({ buildOrder: order });
    expect(meta.buildOrder).toEqual(order);
    expect(meta.originalCustomerPrompt).toBe(order.originalCustomerPrompt);
    expect(agentBuildOrderPart(meta.buildOrder!)).toEqual({ type: "sajtagent-build-order", ...order });
    expect(sendMessageSchema.safeParse({ message: order.originalCustomerPrompt, meta: { buildOrder: order } }).success)
      .toBe(true);
  });

  it("rejects an order that is both a verified installation and a reference", () => {
    expect(parseAgentBuildOrder({ ...order, registryChoice })).toBeNull();
    expect(parseAgentBuildOrder({ ...order, registryReference: undefined, registryChoice })).toMatchObject({ registryChoice });
  });

  it.each([
    ["unknown registry", { ...registryReference, itemId: "@okant/pricing" }],
    ["unknown section", { ...registryReference, section: "Kassa" }],
    ["unsafe route", { ...registryReference, route: "https://evil.test" }],
    ["extra source field", { ...registryReference, files: [{ path: "app/page.tsx", content: "" }] }],
  ])("rejects an invalid reference (%s)", (_label, reference) => {
    expect(parseAgentBuildOrder({ ...order, registryReference: reference })).toBeNull();
    expect(sendMessageSchema.safeParse({ message: "x", meta: { buildOrder: { ...order, registryReference: reference } } }).success)
      .toBe(false);
  });
});

// Leverans 4 §4 (PR I): taken behålls, men en beställning över dem kapas aldrig.
describe("Alinas byggorder över kapaciteten", () => {
  const components = (count: number) => Array.from({ length: count }, (_, index) => `@shadcn/block-${index + 1}`);
  const capabilities = (count: number) => Array.from({ length: count }, (_, index) => `funktion-${index + 1}`);
  const files = (count: number) => Array.from({ length: count }, (_, index) => `app/f${index}.tsx`);
  const base = { originalCustomerPrompt: customer.content, agentCustomerTurnId: customer.id, agentActionId: "action" };

  it.each([
    ["3 komponenter", { components: components(3) }, { components: 3 }],
    ["7 funktioner", { capabilities: capabilities(7) }, { capabilities: 7 }],
    ["13 filer", { files: files(13) }, { files: 13 }],
    ["13 paket", { packages: files(13) }, { packages: 13 }],
  ])("rapporterar %s som overflow och behåller listan hel", (_label, references, overflow) => {
    expect(parseAgentBuildReferences(references)).toEqual({ references, overflow });
    expect(parseAgentBuildOrderResult({ ...base, references })).toEqual({
      rejected: { reason: "agent_order_capacity", overflow },
    });
    expect(parseAgentBuildOrder({ ...base, references })).toBeNull();
  });

  it("släpper igenom precis på gränsen (2, 6, 12) oförändrat", () => {
    const references = { components: components(2), capabilities: capabilities(6), files: files(12) };
    expect(parseAgentBuildReferences(references)).toEqual({ references, overflow: null });
    expect(parseAgentBuildOrderResult({ ...base, references })).toEqual({ order: { ...base, references } });
  });

  it("filtrerar ogiltiga id som förut, utan att de räknas mot taket", () => {
    const references = { components: [...components(2), "@okänt/x"], capabilities: ["Booking", "Ogiltig id!", "booking"] };
    expect(parseAgentBuildReferences(references)).toEqual({
      references: { components: components(2), capabilities: ["booking"] }, overflow: null,
    });
  });

  it("startar inget bygge när klienten löser en för stor order", () => {
    const direct = { ...action, turnId: undefined };
    expect(resolveAgentBuildOrder([customer, direct], action.id, { components: components(2) })?.references)
      .toEqual({ components: components(2) });
    expect(resolveAgentBuildOrder([customer, direct], action.id, { components: components(3) })).toBeNull();
  });
});
