import { describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent, LibraryItemRef, LibraryItemSource } from "../contract";
import type { LibraryToolProvider } from "../tool-provider";
import type { LibrarySketch } from "./model";
import { createEmptySketch, sketchPart } from "./operations";
import { BASE_OPS, buildSketch } from "./test-helpers";
import { createSketchToolProvider } from "./tools.server";

function context() {
  const events: LibraryChatEvent[] = [];
  return { events, context: { signal: new AbortController().signal, emit: (event: LibraryChatEvent) => events.push(event) } };
}

function source(ref: LibraryItemRef, content: string): LibraryItemSource {
  return {
    ref,
    facts: {
      exists: true, type: "registry:ui", description: null, fileCount: 1, files: [`ui/${ref.name}.tsx`], dependencies: [],
      registryDependencies: [], license: null, sourceUrl: null, compatibility: "candidate", compatibilityReasons: [],
    },
    files: [{ path: `ui/${ref.name}.tsx`, content, type: "registry:ui" }],
    dependencyFiles: [],
    npm: [],
    warnings: [],
  };
}

const CODE: Record<string, string> = {
  marquee: `<div className="flex animate-marquee">{children}</div>`,
  fade: `<motion.div initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} />`,
};

function provider(sketch: LibrarySketch = buildSketch(BASE_OPS), readSource?: (ref: LibraryItemRef) => Promise<LibraryItemSource | null>) {
  const created = createSketchToolProvider(JSON.parse(JSON.stringify(sketch)), readSource ? { readSource } : {});
  if (!created) throw new Error("no provider");
  return created;
}

async function run(tools: LibraryToolProvider, name: string, args: Record<string, unknown> = {}) {
  const { events, context: ctx } = context();
  const result = await tools.run(name, args, ctx);
  // Tool results are plain JSON handed to the model; the tests read them loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ...result, events, value: result.value as Record<string, any> };
}

describe("createSketchToolProvider", () => {
  it("gives no provider for a missing or broken sketch", () => {
    expect(createSketchToolProvider(undefined)).toBeNull();
    expect(createSketchToolProvider({ version: 1 })).toBeNull();
    expect(createSketchToolProvider({ ...createEmptySketch(), routes: [] })).toBeNull();
  });

  it("offers three tools with plain JSON Schema parameters", async () => {
    const tools = await provider().tools();
    expect(tools.map((tool) => tool.function.name)).toEqual(["sketch_read", "sketch_apply", "sketch_compile_directive"]);
    for (const tool of tools) {
      expect(tool.type).toBe("function");
      expect(tool.function.parameters.type).toBe("object");
      expect(JSON.stringify(tool.function.parameters)).not.toContain("$schema");
    }
    const apply = tools[1].function.parameters as { properties: { ops: { maxItems: number; items: { oneOf?: unknown[]; anyOf?: unknown[] } } }; required: string[] };
    expect(apply.required).toEqual(["ops"]);
    expect(apply.properties.ops.maxItems).toBe(12);
    expect((apply.properties.ops.items.oneOf ?? apply.properties.ops.items.anyOf)?.length).toBe(9);
  });
});

describe("sketch_read", () => {
  it("returns a compact view in page order with phases and readiness", async () => {
    const tools = provider(buildSketch([...BASE_OPS, { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }]));
    const result = await run(tools, "sketch_read");
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Läste skissen: 2 sidor, 5 delar");
    expect(result.value.pages[0]).toEqual({
      route: "/",
      title: "Startsida",
      sections: [
        {
          id: "p1", kind: "section", title: "Hero", source: "@shadcn/hero-01", slot: "start",
          children: [{ id: "p2", kind: "component", title: "Logotyper", source: "@magicui/marquee", effects: ["marquee:on"] }],
        },
        { id: "p3", kind: "section", title: "Meny", slot: "utbud" },
      ],
    });
    expect(result.value.site).toEqual([{ id: "p5", kind: "capability", title: "Betalning", capability: "payments", hard: true }]);
    expect(result.value.phases).toHaveLength(7);
    expect(result.value.readiness).toEqual({ ready: true, reason: null });
    expect(result.events).toEqual([]);
  });
});

describe("sketch_apply", () => {
  it("applies operations, emits the sketch once and keeps it for the next call", async () => {
    const tools = provider();
    const result = await run(tools, "sketch_apply", {
      label: "Lade till ett diagram",
      ops: [
        { op: "add_part", kind: "chart", title: "Siffror", parentId: "p3" },
        { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Ändrade skissen: 2 ändringar");
    expect(result.value).toMatchObject({
      applied: ["Lade till diagrammet «Siffror» i «Meny»", "Lade till «Parallax» på «Hero»"],
      created: ["p5"],
      removed: [],
      failed: null,
      revision: 7,
    });
    expect(result.value.phases).toHaveLength(7);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: "sketch", label: "Lade till ett diagram" });
    const emitted = (result.events[0] as { sketch: LibrarySketch }).sketch;
    expect(sketchPart(emitted, "p5")).toMatchObject({ kind: "chart", parentId: "p3", addedBy: "alina" });

    const read = await run(tools, "sketch_read");
    expect(read.value.revision).toBe(7);
    expect(read.value.pages[0].sections[1].children).toEqual([{ id: "p5", kind: "chart", title: "Siffror" }]);
  });

  it("stops at the first refused operation, keeps the earlier ones and still emits them", async () => {
    const tools = provider();
    const result = await run(tools, "sketch_apply", {
      ops: [
        { op: "add_part", kind: "section", title: "Om oss" },
        { op: "add_part", kind: "modal", title: "Ruta", route: "/kontakt", parentId: "p1" },
        { op: "add_part", kind: "section", title: "Aldrig" },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.value.applied).toEqual(["Lade till sektionen «Om oss» på sidan «Startsida»"]);
    expect(result.value.failed).toEqual({ index: 1, reason: "Sektionen «Hero» ligger på en annan sida.", needs: null });
    expect(result.summary).toBe("1 av 3 ändringar gjordes. Stopp: Sektionen «Hero» ligger på en annan sida.");
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: "sketch", label: "Lade till sektionen «Om oss» på sidan «Startsida»" });
  });

  it("emits nothing when nothing was applied", async () => {
    const tools = provider(createEmptySketch());
    const refused = await run(tools, "sketch_apply", { ops: [{ op: "add_part", kind: "component", title: "Knapp" }] });
    expect(refused.ok).toBe(false);
    expect(refused.summary).toBe("Ingen ändring: Lägg först till en sektion på sidan «Startsida» som komponenten ska ligga i.");
    expect(refused.value.failed.needs).toBe("sections");
    expect(refused.events).toEqual([]);

    const malformed = await run(tools, "sketch_apply", { ops: [{ op: "add_part", kind: "widget", title: "X" }] });
    expect(malformed.ok).toBe(false);
    expect(malformed.value.index).toBe(0);
    expect(malformed.summary).toBe("Ändring 1 gick inte att läsa");
    expect(malformed.events).toEqual([]);

    for (const ops of [undefined, [], Array.from({ length: 13 }, () => ({ op: "remove_part", id: "p1" }))]) {
      const bad = await run(tools, "sketch_apply", { ops });
      expect(bad.ok).toBe(false);
      expect(bad.events).toEqual([]);
    }
  });

  it("marks the effects in a library item's own code and suggests a kind without overriding it", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch(BASE_OPS), readSource);
    const result = await run(tools, "sketch_apply", {
      ops: [{
        op: "add_part", kind: "component", title: "Omdömen", parentId: "p3",
        source: { registry: "@magicui", name: "marquee" }, effects: [{ id: "marquee", enabled: false }, { id: "hover-motion" }],
      }],
    });
    expect(result.ok).toBe(true);
    expect(readSource).toHaveBeenCalledWith({ registry: "@magicui", name: "marquee" }, expect.any(AbortSignal));
    expect(result.value.kindSuggestions).toEqual([{ index: 0, kind: "component", suggested: "effect" }]);
    const part = sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p5")!;
    expect(part.kind).toBe("component");
    expect(part.effects).toEqual([
      { id: "marquee", enabled: false, level: null, origin: "source" },
      { id: "hover-motion", enabled: true, level: null, origin: "added" },
    ]);
  });

  it("re-reads the effects when a part gets a new library item", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch(BASE_OPS), readSource);
    const result = await run(tools, "sketch_apply", { ops: [{ op: "update_part", id: "p2", source: { registry: "@magicui", name: "fade" } }] });
    const part = sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p2")!;
    expect(part.effects).toEqual([{ id: "scroll-reveal", enabled: true, level: null, origin: "source" }]);
  });

  it("leaves a switched-off effect off when the same library item is given again", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch([...BASE_OPS, { op: "set_effect", partId: "p2", effect: "marquee", enabled: false, level: 0.4 }]), readSource);
    const result = await run(tools, "sketch_apply", {
      ops: [{ op: "update_part", id: "p2", title: "Kunder", source: { registry: "@magicui", name: "marquee" } }],
    });
    expect(result.ok).toBe(true);
    const part = sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p2")!;
    expect(part.title).toBe("Kunder");
    expect(part.effects).toEqual([{ id: "marquee", enabled: false, level: 0.4, origin: "source" }]);
  });

  it("marks a new item's effects before a later operation in the same call switches one off", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch(BASE_OPS), readSource);
    const result = await run(tools, "sketch_apply", {
      ops: [
        { op: "update_part", id: "p2", source: { registry: "@magicui", name: "fade" } },
        { op: "set_effect", partId: "p2", effect: "scroll-reveal", enabled: false },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.value.applied[1]).toBe("Stängde av «Tona in vid scroll» på «Logotyper»");
    const part = sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p2")!;
    expect(part.effects).toEqual([{ id: "scroll-reveal", enabled: false, level: null, origin: "source" }]);
  });

  it("keeps the switch of an effect Alina had added when the new item's code carries the same effect", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch([...BASE_OPS, { op: "set_effect", partId: "p2", effect: "scroll-reveal", enabled: false }]), readSource);
    const result = await run(tools, "sketch_apply", { ops: [{ op: "update_part", id: "p2", source: { registry: "@magicui", name: "fade" } }] });
    const part = sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p2")!;
    expect(part.effects).toEqual([{ id: "scroll-reveal", enabled: false, level: null, origin: "source" }]);
  });

  it("treats an effect Alina names as one she adds, whatever origin she gives it", async () => {
    const tools = provider(buildSketch(BASE_OPS), async (ref) => source(ref, ""));
    const siteWide = await run(tools, "sketch_apply", {
      ops: [{ op: "add_part", kind: "component", title: "Knapp", parentId: "p3", effects: [{ id: "smooth-scroll", origin: "source" }] }],
    });
    expect(siteWide.ok).toBe(false);
    expect(siteWide.value.failed.reason).toBe("«Mjuk scroll» gäller hela sajten och kan inte läggas på en enskild del.");
    expect(siteWide.events).toEqual([]);

    const fits = await run(tools, "sketch_apply", {
      ops: [{ op: "add_part", kind: "component", title: "Kort", parentId: "p3", effects: [{ id: "hover-motion", origin: "source" }] }],
    });
    expect(fits.ok).toBe(true);
    expect(sketchPart((fits.events[0] as { sketch: LibrarySketch }).sketch, "p5")!.effects).toEqual([
      { id: "hover-motion", enabled: true, level: null, origin: "added" },
    ]);
  });

  it("does not read a connection's code for effects, when it is added or gets a new item", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, CODE[ref.name] ?? ""));
    const tools = provider(buildSketch(BASE_OPS), readSource);
    const added = await run(tools, "sketch_apply", {
      ops: [{
        op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true,
        source: { registry: "@magicui", name: "marquee" },
      }],
    });
    expect(added.ok).toBe(true);
    expect(sketchPart((added.events[0] as { sketch: LibrarySketch }).sketch, "p5")!.effects).toEqual([]);

    const changed = await run(tools, "sketch_apply", { ops: [{ op: "update_part", id: "p5", source: { registry: "@magicui", name: "fade" } }] });
    expect(changed.ok).toBe(true);
    const part = sketchPart((changed.events[0] as { sketch: LibrarySketch }).sketch, "p5")!;
    expect(part.source).toEqual({ registry: "@magicui", name: "fade" });
    expect(part.effects).toEqual([]);
  });

  it("still applies when the library cannot be read", async () => {
    const tools = provider(buildSketch(BASE_OPS), async () => { throw new Error("offline"); });
    const result = await run(tools, "sketch_apply", {
      ops: [{ op: "add_part", kind: "component", title: "Rad", parentId: "p3", source: { registry: "@magicui", name: "marquee" } }],
    });
    expect(result.ok).toBe(true);
    expect(sketchPart((result.events[0] as { sketch: LibrarySketch }).sketch, "p5")!.effects).toEqual([]);
  });
});

describe("sketch_compile_directive", () => {
  it("refuses and emits nothing until the start page has a section", async () => {
    const result = await run(provider(createEmptySketch()), "sketch_compile_directive");
    expect(result).toMatchObject({
      ok: false,
      value: { ready: false, reason: "Startsidan behöver minst en sektion innan bygget kan starta." },
      summary: "Inte redo att bygga: Startsidan behöver minst en sektion innan bygget kan starta.",
      events: [],
    });
  });

  it("compiles the sketch it holds and emits the directive", async () => {
    const tools = provider();
    await run(tools, "sketch_apply", { ops: [{ op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }] });
    const result = await run(tools, "sketch_compile_directive");
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({ ready: true, steps: 4, deferred: 1, revision: 6 });
    expect(result.summary).toBe("Byggdirektiv med 4 steg från skissen");
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: "directive", directive: { sketchRevision: 6, deferred: [{ capabilityId: "payments" }] } });
  });

  it("answers an unknown tool without throwing", async () => {
    const result = await run(provider(), "sketch_delete");
    expect(result.ok).toBe(false);
    expect(result.summary).toBe("Okänt verktyg: sketch_delete");
  });
});

describe("calls made together", () => {
  it("run one at a time in the order they were made, and current() follows the sketch", async () => {
    // The first call's source is slow to read: without the queue the second call would be applied first.
    const slow = (ref: LibraryItemRef) =>
      new Promise<LibraryItemSource | null>((resolve) => setTimeout(() => resolve(source(ref, CODE.fade)), ref.name === "hero-02" ? 30 : 0));
    const tools = provider(createEmptySketch(), slow);
    const { context: ctx } = context();
    const [section, child, read] = await Promise.all([
      tools.run("sketch_apply", { ops: [{ op: "add_part", kind: "section", title: "Hero", source: { registry: "@shadcn", name: "hero-02" } }] }, ctx),
      tools.run("sketch_apply", { ops: [{ op: "add_part", kind: "component", title: "Knapp", parentId: "p1" }] }, ctx),
      tools.run("sketch_read", {}, ctx),
    ]);
    expect(section.ok).toBe(true);
    expect(child.ok).toBe(true);
    expect((read.value as { revision: number }).revision).toBe(2);
    expect(tools.current().parts.map((part) => part.id)).toEqual(["p1", "p2"]);
    expect(tools.current().revision).toBe(2);
  });
});

describe("sketch_apply: refuseSource", () => {
  it("stoppar vid en nekad källa, behåller det som gjordes före och läser aldrig den nekade källan", async () => {
    const readSource = vi.fn(async (ref: LibraryItemRef) => source(ref, "<section />"));
    const refuseSource = (ref: LibraryItemRef) => (ref.registry === "@klarhimmel" ? "Används inte här." : null);
    const created = createSketchToolProvider(createEmptySketch(), { readSource, refuseSource });
    if (!created) throw new Error("no provider");
    const result = await run(created, "sketch_apply", {
      ops: [
        { op: "add_part", kind: "section", title: "Hero", route: "/", source: { registry: "@tailark-oss", name: "mist-hero-section-1" } },
        { op: "add_part", kind: "section", title: "Galleri", route: "/", source: { registry: "@klarhimmel", name: "gallery-grid" } },
        { op: "add_part", kind: "section", title: "Kontakt", route: "/" },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.value.failed).toEqual({ index: 1, reason: "Används inte här.", needs: null });
    expect(created.current().parts.map((part) => part.source?.registry ?? null)).toEqual(["@tailark-oss"]);
    expect(readSource.mock.calls.map(([ref]) => ref.registry)).toEqual(["@tailark-oss"]);
    // The part that was applied is still emitted; the refused one never reaches the sketch.
    expect(result.events).toHaveLength(1);
  });

  it("utan regeln tas samma källa in som förut", async () => {
    const created = createSketchToolProvider(createEmptySketch());
    if (!created) throw new Error("no provider");
    const result = await run(created, "sketch_apply", {
      ops: [{ op: "add_part", kind: "section", title: "Galleri", route: "/", source: { registry: "@klarhimmel", name: "gallery-grid" } }],
    });
    expect(result.ok).toBe(true);
    expect(created.current().parts[0].source).toMatchObject({ registry: "@klarhimmel", name: "gallery-grid" });
  });
});
