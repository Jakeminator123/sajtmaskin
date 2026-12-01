import { describe, expect, it } from "vitest";
import { parseChatRequestMeta } from "@/lib/api/engine/chats/parse-chat-request-meta";
import { agentBuildOrderPart, appendAgentBuildReferences, resolveAgentBuildOrder } from "./agent-build-order";
import { parseOpenClawMessage } from "./text-field-actions";

const customer = { id: "turn-1", role: "user", content: "Behåll mejlen. Gör bara loggan modern." } as const;
const newer = { id: "turn-2", role: "user", content: "Vad kostar det?" } as const;
const read = { id: "read", role: "user", content: "[Filinnehåll] header", originatingTurnId: customer.id } as const;
const action = { id: "action", role: "assistant", content: "Jag förbereder ändringen.", turnId: read.id } as const;

describe("Sajtagentens byggorder", () => {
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

  it("retains the original user row for older direct replies", () => {
    expect(resolveAgentBuildOrder([customer, { ...action, turnId: undefined }], action.id)?.originalCustomerPrompt).toBe(customer.content);
  });
});
