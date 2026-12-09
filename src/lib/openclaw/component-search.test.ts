import { describe, expect, it, vi } from "vitest";
import { classifyAgentMessage, describeInternalAgentTurn, isAgentLookupTurn } from "./agent-message-kind";
import {
  buildComponentSearchLimitTurn,
  buildComponentSearchTurn,
  buildComponentSearchUnavailableTurn,
  COMPONENT_SEARCH_MAX_HITS_PER_QUERY,
  COMPONENT_SEARCH_MAX_QUERIES,
  COMPONENT_SEARCH_MAX_REGISTRIES,
  COMPONENT_SEARCH_TURN_PREFIX,
  parseComponentSearchResults,
  parseIgnoredRegistries,
  parseSearchComponentsAction,
  type ComponentSearchHit,
} from "./component-search";
import { buildComponentProposalSystemPrompt, buildRegistrySkillLines } from "./component-proposal-prompt";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "./message-validation";
import { REGISTRY_DIRECTORY_TURN_PREFIX } from "./registry-directory-search";
import { COMPONENT_PROPOSAL_NAMESPACES } from "./registry-item-id";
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

  it("keeps up to six well-formed registry names to search within, and drops the rest", () => {
    expect(parseSearchComponentsAction({
      type: "search_components",
      queries: ["pricing"],
      registries: [" @Tailark-OSS ", "@tailark-oss", "ShadcnBlocks", "https://evil.example/r/{name}.json", 4, "@a1", "@a2", "@a3", "@a4", "@a5", "@a6"],
    })?.registries).toEqual(["@tailark-oss", "@shadcnblocks", "@a1", "@a2", "@a3", "@a4"]);
    // En lång lista kortas till de första tolv posterna i stället för att kastas.
    expect(parseSearchComponentsAction({
      type: "search_components", queries: ["pricing"], registries: [...Array.from({ length: 12 }, () => "x y"), "@late"],
    })?.registries).toBeUndefined();
    expect(parseSearchComponentsAction({
      type: "search_components", queries: ["pricing"], registries: ["@shadcn", ...Array.from({ length: 20 }, (_, i) => `@r${i}`)],
    })?.registries).toEqual(["@shadcn", "@r0", "@r1", "@r2", "@r3", "@r4"]);
    expect(parseSearchComponentsAction({ type: "search_components", queries: ["pricing"], registries: ["no pe", "@"] })?.registries)
      .toBeUndefined();
    expect(parseSearchComponentsAction({ type: "search_components", queries: ["pricing"], registries: "@shadcn" })?.registries)
      .toEqual(["@shadcn"]);
    expect(parseSearchComponentsAction({ type: "search_components", queries: ["pricing"], registries: { a: 1 } })?.registries)
      .toBeUndefined();
    expect(COMPONENT_SEARCH_MAX_REGISTRIES).toBe(6);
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

  it("says which requested registries are not switched on", () => {
    const withHits = buildComponentSearchTurn([{ query: "pricing", hits: [hit()] }], { ignoredRegistries: ["@magicui"] });
    expect(withHits).toContain("Inte påslagna i Sajtmaskin, så sökningen hoppade över dem: @magicui.");
    const empty = buildComponentSearchTurn([{ query: "pricing", hits: [] }], { ignoredRegistries: ["@magicui"] });
    expect(empty).toContain("@magicui");
    expect(empty).toContain("utan registries");
    expect(parseIgnoredRegistries(["@magicui"])).toEqual(["@magicui"]);
    expect(parseIgnoredRegistries(["https://evil"])).toEqual([]);
    expect(parseIgnoredRegistries(undefined)).toEqual([]);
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
    // search_components, propose_components, view_component (B4) och search_registries.
    expect(prompt.match(/<openclaw-action>/g)).toHaveLength(4);
    expect(prompt).toContain('"type":"view_component"');
    expect(prompt).toContain("skriv aldrig ut licensierad källkod för kunden");
    expect(prompt).toContain('"type":"search_registries"');
    expect(prompt).toContain(REGISTRY_DIRECTORY_TURN_PREFIX);
    expect(prompt).toContain("Föreslå aldrig block därifrån");
  });

  it("lists exactly the registries that can be searched here, from the registry descriptors", () => {
    const lines = buildRegistrySkillLines();
    const listed = lines.map((line) => line.slice(0, line.indexOf(" ")));
    expect([...listed].sort()).toEqual([...COMPONENT_PROPOSAL_NAMESPACES].sort());
    expect(lines.find((line) => line.startsWith("@shadcnblocks "))).toContain("Pro-block: källan stannar på servern");
    expect(lines.find((line) => line.startsWith("@sajtmaskin "))).toContain("Egna block som kan installeras exakt.");
    const prompt = buildComponentProposalSystemPrompt();
    for (const line of lines) expect(prompt).toContain(`- ${line}`);
  });

  it("drops a preview-only registry from the list in production", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    try {
      const listed = buildRegistrySkillLines().join("\n");
      expect(listed).not.toContain("@klarhimmel");
      expect(listed).not.toContain("@weinc");
      expect(listed).toContain("@shadcnblocks");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
