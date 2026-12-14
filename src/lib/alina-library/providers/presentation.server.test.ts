// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent, LibraryItemFacts, LibraryItemRef } from "../contract";

const facts = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../library-facts.server", () => ({
  normalizeLibraryRef: (ref: LibraryItemRef) => ({
    registry: ref.registry.startsWith("@") ? ref.registry : `@${ref.registry}`,
    name: ref.name,
    ...(ref.style && { style: ref.style }),
  }),
  readLibraryItemFacts: facts.read,
}));

import {
  createPresentationToolProvider,
  PRESENT_PROPOSALS_TOOL,
  WRITE_DIRECTIVE_TOOL,
} from "./presentation.server";

function itemFacts(overrides: Partial<LibraryItemFacts> = {}): LibraryItemFacts {
  return {
    exists: true,
    type: "registry:block",
    description: "Ett block.",
    fileCount: 1,
    files: ["components/x.tsx"],
    dependencies: ["motion"],
    registryDependencies: [],
    license: "MIT",
    sourceUrl: null,
    compatibility: "candidate",
    compatibilityReasons: ["Inga kända hinder."],
    ...overrides,
  };
}

const MISSING = new Set(["@magicui/does-not-exist"]);

function setup(sketchRevision: number | null = null) {
  const events: LibraryChatEvent[] = [];
  const context = { signal: new AbortController().signal, emit: (event: LibraryChatEvent) => events.push(event) };
  const provider = createPresentationToolProvider({ sketchRevision: () => sketchRevision });
  return { events, context, provider };
}

beforeEach(() => {
  vi.clearAllMocks();
  facts.read.mockImplementation(async (ref: LibraryItemRef) =>
    MISSING.has(`${ref.registry}/${ref.name}`)
      ? itemFacts({ exists: false, compatibility: "unknown", compatibilityReasons: ["HTTP 404."], dependencies: [] })
      : itemFacts(),
  );
});

describe("present_proposals", () => {
  it("visar korten med serverns fakta, tar bort dubbletter och ber modellen byta saknade id:n", async () => {
    const { events, context, provider } = setup();
    const result = await provider.run(
      PRESENT_PROPOSALS_TOOL,
      {
        items: [
          { registry: "magicui", name: "marquee", title: "Rullande loggor", why: "Visar kunderna." },
          { registry: "@magicui", name: "marquee", title: "Igen", why: "Dubblett." },
          { registry: "@magicui", name: "does-not-exist", title: "Påhittad", why: "Finns inte.", placement: " " },
        ],
      },
      context,
    );

    expect(facts.read).toHaveBeenCalledTimes(2);
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event.type).toBe("proposals");
    if (event.type !== "proposals") return;
    expect(event.proposals.map((proposal) => proposal.id)).toEqual(["@magicui/marquee", "@magicui/does-not-exist"]);
    expect(event.proposals[0]).toMatchObject({ title: "Rullande loggor", placement: null, adaptations: [] });
    expect(event.proposals[1].facts.exists).toBe(false);

    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({
      shown: 2,
      note: "Dubbletter togs bort.",
      next: expect.stringContaining("@magicui/does-not-exist"),
    });
    expect(result.summary).toBe("2 förslag visade, 1 saknas i biblioteket");
  });

  it("avvisar ogiltiga argument på svenska och visar ingenting", async () => {
    const { events, context, provider } = setup();
    const result = await provider.run(
      PRESENT_PROPOSALS_TOOL,
      { items: [{ registry: "@magicui", name: "../etc", title: "", why: "x", extra: true }] },
      context,
    );
    expect(result.ok).toBe(false);
    const problems = (result.value as { problems: string[] }).problems;
    expect(problems.some((line) => line.startsWith("items.0.name: ogiltigt format"))).toBe(true);
    expect(problems.some((line) => line.includes("okända fält extra"))).toBe(true);
    expect(problems.some((line) => line.startsWith("items.0.title: för kort"))).toBe(true);
    expect(events).toEqual([]);
    expect(facts.read).not.toHaveBeenCalled();
  });
});

describe("write_build_directive", () => {
  const step = {
    route: "/",
    placement: "Under hero",
    action: "add",
    source: { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
    instruction: "Lägg in en FAQ med fem frågor.",
    dependencies: ["motion", "@radix-ui/react-accordion@1.2.0"],
  };

  it("skickar direktivet med del, effekter, uppskjutna delar och skissens revision", async () => {
    const { events, context, provider } = setup(7);
    const result = await provider.run(
      WRITE_DIRECTIVE_TOOL,
      {
        summary: "En FAQ under hero och parallax på bilden.",
        steps: [
          { ...step, part: "p2" },
          {
            route: "*",
            placement: "Hero-bilden",
            action: "effect",
            source: null,
            instruction: "Lägg parallax på hero-bilden.",
            effects: ["scroll-parallax", "scroll-parallax"],
          },
        ],
        design: { notes: "  ", preset: { radius: "0.5rem" } },
        deferred: [{ title: "Bokning", reason: "Kräver ett konto hos bokningstjänsten." }],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, summary: "Byggdirektiv med 2 steg" });
    expect(events).toHaveLength(1);
    const event = events[0];
    if (event.type !== "directive") throw new Error("expected a directive event");
    const { directive } = event;
    expect(directive).toMatchObject({
      version: 1,
      summary: "En FAQ under hero och parallax på bilden.",
      design: { notes: null, preset: { radius: "0.5rem" } },
      deferred: [{ title: "Bokning", capabilityId: null, reason: "Kräver ett konto hos bokningstjänsten." }],
      sketchRevision: 7,
    });
    expect(directive.steps[0]).toMatchObject({
      target: { route: "/", placement: "Under hero", action: "add" },
      source: { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
      dependencies: ["motion", "@radix-ui/react-accordion@1.2.0"],
      part: "p2",
      effects: [],
    });
    expect(directive.steps[0].facts?.exists).toBe(true);
    expect(directive.steps[1]).toMatchObject({ source: null, facts: null, part: null, effects: ["scroll-parallax"], capabilityId: null });
    expect(facts.read).toHaveBeenCalledTimes(1);
  });

  it("bär funktionens id in i steget och avvisar ett id i fel form", async () => {
    const { events, context, provider } = setup();
    const capability = { route: "/kontakt", placement: "Sist", action: "capability", instruction: "Lägg till bokning." };
    await provider.run(WRITE_DIRECTIVE_TOOL, { summary: "Bokning.", steps: [{ ...capability, capabilityId: "booking-request" }] }, context);
    const event = events[0];
    if (event.type !== "directive") throw new Error("expected a directive event");
    expect(event.directive.steps[0].capabilityId).toBe("booking-request");

    const result = await provider.run(
      WRITE_DIRECTIVE_TOOL,
      { summary: "Bokning.", steps: [{ ...capability, capabilityId: "Booking Request" }] },
      context,
    );
    expect(result.ok).toBe(false);
    expect((result.value as { problems: string[] }).problems).toContain("steps.0.capabilityId: ogiltigt format.");
    expect(events).toHaveLength(1);
  });

  it("utan skiss blir revisionen null och listorna tomma", async () => {
    const { events, context, provider } = setup(null);
    await provider.run(WRITE_DIRECTIVE_TOOL, { summary: "FAQ.", steps: [step] }, context);
    const event = events[0];
    if (event.type !== "directive") throw new Error("expected a directive event");
    expect(event.directive.sketchRevision).toBeNull();
    expect(event.directive.deferred).toEqual([]);
    expect(event.directive.design).toEqual({ notes: null, preset: null });
  });

  it("stoppar ett direktiv som pekar på en post som inte finns", async () => {
    const { events, context, provider } = setup();
    const result = await provider.run(
      WRITE_DIRECTIVE_TOOL,
      { summary: "Test.", steps: [{ ...step, source: { registry: "@magicui", name: "does-not-exist" } }] },
      context,
    );
    expect(result.ok).toBe(false);
    expect((result.value as { problems: string[] }).problems).toEqual([
      "steps.0.source: @magicui/does-not-exist finns inte i biblioteket (HTTP 404.).",
    ]);
    expect(events).toEqual([]);
  });

  it("kräver effekter i ett effektsteg och känner bara till kontraktets åtgärder och effekter", async () => {
    const { events, context, provider } = setup();
    const result = await provider.run(
      WRITE_DIRECTIVE_TOOL,
      {
        summary: "Test.",
        steps: [
          { route: "/", placement: "Hero", action: "effect", instruction: "Effekt." },
          { route: "/", placement: "Hero", action: "remove", instruction: "Ta bort." },
          { route: "/", placement: "Hero", action: "add", instruction: "Lägg till.", effects: ["confetti"] },
          { route: "priser", placement: "Hero", action: "add", instruction: "Fel route." },
        ],
      },
      context,
    );
    expect(result.ok).toBe(false);
    const problems = (result.value as { problems: string[] }).problems;
    expect(problems).toContain("steps.0.effects: ett effektsteg behöver minst en effekt.");
    expect(problems.find((line) => line.startsWith("steps.1.action"))).toContain("capability");
    expect(problems.some((line) => line.startsWith("steps.2.effects.0: måste vara ett av"))).toBe(true);
    expect(problems).toContain("steps.3.route: ogiltigt format.");
    expect(events).toEqual([]);
  });

  it("listar åtgärderna och effekterna i verktygets schema", async () => {
    const { provider } = setup();
    const tools = await provider.tools();
    const directiveTool = tools.find((tool) => tool.function.name === WRITE_DIRECTIVE_TOOL);
    const stepProps = (
      (directiveTool?.function.parameters.properties as Record<string, { items: { properties: Record<string, unknown> } }>)
        .steps.items.properties
    );
    expect(stepProps.action).toEqual({ type: "string", enum: ["add", "replace", "restyle", "effect", "capability"] });
    expect(JSON.stringify(stepProps.effects)).toContain("scroll-parallax");
    expect(stepProps.capabilityId).toMatchObject({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(await provider.run("something_else", {}, setup().context)).toMatchObject({ ok: false });
  });
});
