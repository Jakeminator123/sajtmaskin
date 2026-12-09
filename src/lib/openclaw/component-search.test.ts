import { describe, expect, it } from "vitest";
import { classifyAgentMessage, describeInternalAgentTurn, isAgentLookupTurn } from "./agent-message-kind";
import {
  buildComponentSearchLimitTurn,
  buildComponentSearchTurn,
  buildComponentSearchUnavailableTurn,
  COMPONENT_SEARCH_MAX_HITS_PER_QUERY,
  COMPONENT_SEARCH_MAX_QUERIES,
  COMPONENT_SEARCH_TURN_PREFIX,
  parseComponentSearchResults,
  parseSearchComponentsAction,
  type ComponentSearchHit,
} from "./component-search";
import { buildComponentProposalSystemPrompt } from "./component-proposal-prompt";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "./message-validation";
import { parseOpenClawMessage } from "./text-field-actions";

const hit = (overrides: Partial<ComponentSearchHit> = {}): ComponentSearchHit => ({
  id: "@shadcn/chart-bar-default", title: "Chart Bar Default", category: "charts", installMode: "reference",
  ...overrides,
});

describe("search_components action", () => {
  it("keeps up to three distinct, tidy queries", () => {
    expect(parseSearchComponentsAction({
      type: "search_components",
      queries: ["  bar   chart ", "bar chart", 7, "x", "pricing", "timeline", "faq"],
      reason: "Letar efter diagram",
    })).toEqual({
      type: "search_components", queries: ["bar chart", "pricing", "timeline"], reason: "Letar efter diagram",
    });
    expect(COMPONENT_SEARCH_MAX_QUERIES).toBe(3);
  });

  it.each([
    [{ type: "search_components" }],
    [{ type: "search_components", queries: [] }],
    [{ type: "search_components", queries: ["x", 3, " "] }],
    [{ type: "propose_components", queries: ["bar chart"] }],
  ])("rejects a block without a usable query (%#)", (value) => {
    expect(parseSearchComponentsAction(value)).toBeNull();
  });

  it("is parsed from an agent reply, with a Swedish reason when it cannot be read", () => {
    const reply = (json: string) => ["Jag letar i registren.", "<openclaw-action>", json, "</openclaw-action>"].join("\n");
    expect(parseOpenClawMessage(reply('{"type":"search_components","queries":["bar chart"]}')).action)
      .toEqual({ type: "search_components", queries: ["bar chart"] });
    const broken = parseOpenClawMessage(reply('{"type":"search_components","queries":[]}'));
    expect(broken.action).toBeNull();
    expect(broken.actionError).toBe("Registersökningen saknar sökfraser.");
  });
});

describe("[Registerträffar] turn", () => {
  it("lists exact ids with title, category, install mode and description per query", () => {
    const turn = buildComponentSearchTurn([
      { query: "bar chart", hits: [hit(), hit({ id: "@sajtmaskin/pricing-section", title: "Pricing", category: undefined, installMode: "verified", description: "Three\n tiers" })] },
      { query: "zzz", hits: [] },
    ]);
    expect(turn.startsWith(COMPONENT_SEARCH_TURN_PREFIX)).toBe(true);
    expect(turn).toContain('Sökfras "bar chart":\n- @shadcn/chart-bar-default | Chart Bar Default | charts | förlaga som byggs om');
    expect(turn).toContain("- @sajtmaskin/pricing-section | Pricing | eget block som kan installeras exakt | Three tiers");
    expect(turn).toContain('Sökfras "zzz": inga träffar.');
    expect(turn).toContain("candidates");
    expect(turn).toContain("customization");
  });

  it("tells the agent what to do when nothing matched or the catalog is down", () => {
    const empty = buildComponentSearchTurn([{ query: "graf", hits: [] }]);
    expect(empty).toContain('Inga träffar i registren för "graf"');
    expect(empty).not.toContain("candidates");
    expect(buildComponentSearchUnavailableTurn()).toContain("queries");
    const limit = buildComponentSearchLimitTurn();
    expect(limit.startsWith(COMPONENT_SEARCH_TURN_PREFIX)).toBe(true);
    expect(limit).toContain("propose_components");
  });

  it("stays under the chat transport limit at the largest allowed result", () => {
    const hits = Array.from({ length: COMPONENT_SEARCH_MAX_HITS_PER_QUERY }, (_, index) => hit({
      id: `@shadcnblocks/${"x".repeat(180)}${index}`, title: "T".repeat(160),
      description: "D".repeat(400), category: "c".repeat(60),
    }));
    const results = Array.from({ length: COMPONENT_SEARCH_MAX_QUERIES }, (_, index) => ({ query: `${"q".repeat(78)}${index}`, hits }));
    expect(parseComponentSearchResults(results)).not.toBeNull();
    expect(buildComponentSearchTurn(results).length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
  });

  it("rejects results that are not from the proposal registries", () => {
    expect(parseComponentSearchResults([{ query: "x1", hits: [{ ...hit(), id: "@evil/x" }] }])).toBeNull();
    expect(parseComponentSearchResults([{ query: "x1", hits: [{ ...hit(), source: "code" }] }])).toBeNull();
    expect(parseComponentSearchResults("nope")).toBeNull();
  });

  it("is an internal lookup turn, shown as a status row and never as the customer's words", () => {
    const turn = { role: "user" as const, content: buildComponentSearchTurn([{ query: "faq", hits: [] }]) };
    expect(classifyAgentMessage(turn)).toBe("internal");
    expect(describeInternalAgentTurn(turn.content)).toBe("Alina söker i registren");
    expect(isAgentLookupTurn(turn.content)).toBe(true);
    expect(isAgentLookupTurn("[Filinnehåll] --- app/page.tsx ---")).toBe(true);
    expect(isAgentLookupTurn("[Byggresultat] klart")).toBe(false);
  });
});

describe("proposal system prompt", () => {
  it("teaches search first, then a proposal with exact ids and the customer's customization", () => {
    const prompt = buildComponentProposalSystemPrompt();
    expect(prompt).toContain('"type":"search_components"');
    expect(prompt).toContain('"type":"propose_components"');
    expect(prompt).toContain(COMPONENT_SEARCH_TURN_PREFIX);
    expect(prompt).toContain('"customization"');
    expect(prompt).toContain("Hitta aldrig på register-id:n");
    expect(prompt).toContain("utelämna candidates och skicka queries");
    expect(prompt).toContain("Ett enda passande block räcker");
    for (const block of prompt.match(/<openclaw-action>\n([^\n]+)\n<\/openclaw-action>/g) ?? []) {
      expect(parseOpenClawMessage(`Text\n${block}`).action).not.toBeNull();
    }
    // search_components, propose_components och view_component (B4).
    expect(prompt.match(/<openclaw-action>/g)).toHaveLength(3);
    expect(prompt).toContain('"type":"view_component"');
    expect(prompt).toContain("skriv aldrig ut licensierad källkod för kunden");
  });
});
