import { describe, expect, it } from "vitest";
import { resolveGoogleFontImportName } from "@/lib/gen/data/google-font-registry";
import type { LibraryItemFacts } from "@/lib/alina-library/contract";
import type { SketchEffectState, SketchPart, SketchTokens } from "@/lib/alina-library/sketch/model";
import { SKETCH_SITE_ROUTE } from "@/lib/alina-library/sketch/model";
import { applySketchOp, applySketchOps, createEmptySketch, sketchRouteSections } from "@/lib/alina-library/sketch/operations";
import { BODY_FONTS, HEADING_FONTS, registryTypeLabel } from "./lab-text";
import { EMPTY_MOUNT_QUEUE, mayMount, mountQueueReducer } from "./mount-queue";
import {
  NEW_SECTION,
  PROPOSAL_PART_KINDS,
  mayStandOutsideSections,
  partEditOps,
  placementRoutes,
  type PlacementChoice,
  buildAddPartOp,
  buildAddPartOps,
  defaultPlacement,
  effectsAreSiteScoped,
  effectToggleOps,
  guessKindFromFacts,
  matchSection,
  moveTarget,
  proposalNote,
  slugifyRoute,
  tokenOverrides,
} from "./placement";

function section(id: string, title: string): SketchPart {
  return {
    id,
    kind: "section",
    title,
    route: "/",
    parentId: null,
    slot: null,
    source: null,
    capabilityId: null,
    hard: false,
    effects: [],
    tokens: {},
    note: null,
    addedBy: "customer",
  };
}

const facts = (type: string): LibraryItemFacts => ({
  exists: true,
  type,
  description: null,
  fileCount: 1,
  files: [],
  dependencies: [],
  registryDependencies: [],
  license: null,
  sourceUrl: null,
  compatibility: "unknown",
  compatibilityReasons: [],
});

const site: SketchTokens = {
  mode: "light",
  primary: "#2563eb",
  accent: null,
  background: null,
  radius: "md",
  fontHeading: null,
  fontBody: null,
  density: null,
  motion: "moderate",
};

describe("placement", () => {
  it("guesses a kind before the source has arrived", () => {
    expect(guessKindFromFacts({ registry: "@shadcn", name: "chart-bar-multiple" }, facts("registry:example"))).toBe("chart");
    expect(guessKindFromFacts({ registry: "@shadcn", name: "dialog-demo" }, facts("registry:example"))).toBe("modal");
    expect(guessKindFromFacts({ registry: "@shadcn", name: "login-01" }, facts("registry:block"))).toBe("section");
    expect(guessKindFromFacts({ registry: "@magicui", name: "marquee" }, facts("registry:ui"))).toBe("effect");
    expect(guessKindFromFacts({ registry: "@cult-ui", name: "family-button" }, facts("registry:ui"))).toBe("component");
  });

  it("finds the section the placement text names, longest title first", () => {
    const sections = [section("p1", "Hero"), section("p2", "Hero video"), section("p3", "Kontakt")];
    expect(matchSection("Startsidan, under Hero video", sections)?.id).toBe("p2");
    expect(matchSection("längst ner på sidan", sections)).toBeNull();
    expect(matchSection("I Kontakt, längst ner", sections)?.id).toBe("p3");
    expect(matchSection(null, sections)).toBeNull();
  });

  it("places by default after the named section, first, last, or in the last section", () => {
    const sections = [section("p1", "Hero"), section("p2", "Priser")];
    expect(defaultPlacement({ kind: "section", placementText: "Under Hero", activeRoute: "/", sections }).after).toBe("p1");
    expect(defaultPlacement({ kind: "section", placementText: "Överst på startsidan", activeRoute: "/", sections }).after).toBe("start");
    expect(defaultPlacement({ kind: "section", placementText: null, activeRoute: "/", sections }).after).toBe("end");
    expect(defaultPlacement({ kind: "chart", placementText: "I Priser", activeRoute: "/", sections }).parentId).toBe("p2");
    expect(defaultPlacement({ kind: "modal", placementText: null, activeRoute: "/", sections }).parentId).toBe("p2");
    expect(defaultPlacement({ kind: "effect", placementText: null, activeRoute: "/", sections }).parentId).toBe("p2");
    expect(defaultPlacement({ kind: "effect", placementText: "På hela sajten", activeRoute: "/", sections }).route).toBe("*");
  });

  it("gives a part its own new section on a page without sections, and the whole site only when it belongs there", () => {
    const empty = { activeRoute: "/", sections: [] as SketchPart[], placementText: null };
    expect(defaultPlacement({ kind: "chart", ...empty })).toMatchObject({ route: "/", parentId: NEW_SECTION });
    expect(defaultPlacement({ kind: "effect", ...empty })).toMatchObject({ route: "/", parentId: NEW_SECTION });
    expect(defaultPlacement({ kind: "effect", ...empty, siteScoped: true })).toMatchObject({ route: "*", parentId: null });
    expect(defaultPlacement({ kind: "capability", ...empty })).toMatchObject({ route: "*", parentId: null });
    expect(effectsAreSiteScoped([{ id: "smooth-scroll" }, { id: "page-transition" }])).toBe(true);
    expect(effectsAreSiteScoped([{ id: "smooth-scroll" }, { id: "marquee" }])).toBe(false);
    expect(effectsAreSiteScoped([])).toBe(false);
  });

  it("does not put a part in a section its placement did not name", () => {
    const sections = [section("p1", "Hero"), section("p2", "Priser")];
    const egen = { activeRoute: "/", sections, placementText: "Startsidan, i en egen omdömessektion" };
    expect(defaultPlacement({ kind: "component", ...egen }).parentId).toBe(NEW_SECTION);
    expect(defaultPlacement({ kind: "effect", ...egen }).parentId).toBe(NEW_SECTION);
    expect(defaultPlacement({ kind: "component", ...egen, placementText: "I Hero, under rubriken" }).parentId).toBe("p1");
    expect(defaultPlacement({ kind: "component", ...egen, placementText: "  " }).parentId).toBe("p2");
  });

  it("adds the new section first, then the part inside it, as one step the sketch logic accepts", () => {
    const sketch = createEmptySketch("Salong");
    const proposal = {
      ref: { registry: "@magicui", name: "marquee" },
      title: "Det säger våra kunder",
      placement: "Startsidan, efter tjänsterna",
      adaptations: [],
    };
    const effects = [{ id: "marquee" as const, enabled: true, level: null, origin: "source" as const }];
    const choice = defaultPlacement({ kind: "effect", placementText: proposal.placement, activeRoute: "/", sections: [] });
    const ops = buildAddPartOps({ proposal, choice, effects, tokens: {}, site: sketch.tokens, nextPartNumber: sketch.nextPartNumber });
    expect(ops.map((op) => (op.op === "add_part" ? op.kind : op.op))).toEqual(["section", "effect"]);
    const result = applySketchOps(sketch, ops, "customer");
    expect(result.failed).toBeNull();
    const [made, part] = result.sketch.parts;
    expect(made).toMatchObject({ kind: "section", title: "Det säger våra kunder", route: "/" });
    expect(part).toMatchObject({ kind: "effect", parentId: made.id, source: proposal.ref });

    // With a section chosen, or for a section itself, it stays a single operation.
    const inSection = buildAddPartOps({
      proposal, choice: { kind: "effect", route: "/", parentId: made.id, after: "end" }, effects, tokens: {}, site: sketch.tokens, nextPartNumber: 3,
    });
    expect(inSection).toHaveLength(1);
    const asSection = buildAddPartOps({
      proposal, choice: { kind: "section", route: "/", parentId: NEW_SECTION, after: "end" }, effects: [], tokens: {}, site: sketch.tokens, nextPartNumber: 3,
    });
    expect(asSection).toEqual([expect.objectContaining({ kind: "section", parentId: null })]);
  });

  it("keeps only the token choices that differ from the site", () => {
    expect(tokenOverrides(site, { primary: "#2563EB", accent: "#0f766e", radius: "md" })).toEqual({ accent: "#0f766e" });
    expect(tokenOverrides(site, { primary: null, radius: "xl" })).toEqual({ radius: "xl" });
  });

  it("builds one add_part with source, effects, overrides and Alina's note", () => {
    const op = buildAddPartOp({
      proposal: {
        ref: { registry: "@magicui", name: "hero-beams" },
        title: "Hero med ljusstrålar",
        placement: "Startsidan, överst.",
        adaptations: ["Mörkare text", "Byt bilden"],
      },
      choice: { kind: "section", route: "/", parentId: "p9", after: "start" },
      effects: [{ id: "animated-background", enabled: false, level: null, origin: "source" }],
      tokens: { primary: "#2563eb", accent: "#be123c" },
      site,
    });
    expect(op).toEqual({
      op: "add_part",
      kind: "section",
      title: "Hero med ljusstrålar",
      route: "/",
      parentId: null,
      source: { registry: "@magicui", name: "hero-beams" },
      effects: [{ id: "animated-background", enabled: false, level: null, origin: "source" }],
      tokens: { accent: "#be123c" },
      note: "Startsidan, överst. Anpassa: Mörkare text, Byt bilden.",
      after: "start",
    });
    expect(proposalNote({ placement: null, adaptations: [] })).toBeNull();
  });

  it("lands where the sketch logic expects: a chart inside the chosen section", () => {
    let sketch = createEmptySketch("Test");
    const added = applySketchOp(sketch, { op: "add_part", kind: "section", title: "Priser", route: "/" }, "customer");
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    sketch = added.sketch;
    const sections = sketchRouteSections(sketch, "/");
    const choice = defaultPlacement({ kind: "chart", placementText: "I Priser", activeRoute: "/", sections });
    const op = buildAddPartOp({
      proposal: { ref: { registry: "@shadcn", name: "chart-bar" }, title: "Prisjämförelse", placement: "I Priser", adaptations: [] },
      choice,
      effects: [],
      tokens: {},
      site: sketch.tokens,
    });
    const result = applySketchOp(sketch, op, "customer");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sketch.parts.find((p) => p.title === "Prisjämförelse")?.parentId).toBe(sections[0].id);
  });

  it("moves one step among siblings, and not past the edge", () => {
    const list = [section("p1", "A"), section("p2", "B"), section("p3", "C")];
    expect(moveTarget(list, "p1", "up")).toBeNull();
    expect(moveTarget(list, "p2", "up")).toBe("start");
    expect(moveTarget(list, "p3", "up")).toBe("p1");
    expect(moveTarget(list, "p1", "down")).toBe("p2");
    expect(moveTarget(list, "p3", "down")).toBeNull();
  });

  it("emits set_effect only for switches that changed", () => {
    expect(
      effectToggleOps(
        "p4",
        [
          { id: "scroll-parallax", enabled: true, level: null, origin: "source" },
          { id: "marquee", enabled: true, level: null, origin: "source" },
        ],
        [
          { id: "scroll-parallax", enabled: false, level: null, origin: "source" },
          { id: "marquee", enabled: true, level: null, origin: "source" },
        ],
      ),
    ).toEqual([{ op: "set_effect", partId: "p4", effect: "scroll-parallax", enabled: false }]);
  });

  it("offers only placements the sketch logic accepts when a proposal is placed", () => {
    const base = applySketchOp(createEmptySketch("Salong"), { op: "add_part", kind: "section", title: "Hero", route: "/" }, "customer");
    if (!base.ok) throw new Error(base.reason);
    const sketch = base.sketch;
    const effectSets: SketchEffectState[][] = [
      [],
      [{ id: "smooth-scroll", enabled: true, level: null, origin: "source" }],
      [{ id: "marquee", enabled: true, level: null, origin: "source" }],
      [{ id: "hover-motion", enabled: true, level: null, origin: "source" }],
    ];
    expect(PROPOSAL_PART_KINDS).not.toContain("capability");
    for (const kind of PROPOSAL_PART_KINDS) {
      for (const effects of kind === "effect" ? effectSets : [[]]) {
        const where = placementRoutes(kind, effects);
        const choices: PlacementChoice[] = [];
        if (where.pages) {
          if (kind === "section") choices.push({ kind, route: "/", parentId: null, after: "end" });
          else {
            choices.push({ kind, route: "/", parentId: "p1", after: "end" }, { kind, route: "/", parentId: NEW_SECTION, after: "end" });
            if (mayStandOutsideSections(kind)) choices.push({ kind, route: "/", parentId: null, after: "end" });
          }
        }
        if (where.site) choices.push({ kind, route: SKETCH_SITE_ROUTE, parentId: null, after: "end" });
        expect(choices.length, `${kind} ${effects.map((e) => e.id).join()}`).toBeGreaterThan(0);
        for (const choice of choices) {
          const ops = buildAddPartOps({
            proposal: { ref: { registry: "@magicui", name: "item" }, title: "Del", placement: null, adaptations: [] },
            choice,
            effects,
            tokens: {},
            site: sketch.tokens,
            nextPartNumber: sketch.nextPartNumber,
          });
          const label = `${kind} ${effects.map((e) => e.id).join()} ${choice.route} ${choice.parentId}`;
          expect(applySketchOps(sketch, ops, "customer").failed, label).toBeNull();
        }
      }
    }
  });

  it("hides the placements the sketch logic refuses", () => {
    const sketch = createEmptySketch("Salong");
    const withSection = applySketchOp(sketch, { op: "add_part", kind: "section", title: "Hero", route: "/" }, "customer");
    if (!withSection.ok) throw new Error(withSection.reason);
    const marquee: SketchEffectState[] = [{ id: "marquee", enabled: true, level: null, origin: "source" }];
    const smooth: SketchEffectState[] = [{ id: "smooth-scroll", enabled: true, level: null, origin: "source" }];
    const add = (kind: "effect" | "component", route: string, parentId: string | null, effects: SketchEffectState[]) =>
      applySketchOp(
        withSection.sketch,
        { op: "add_part", kind, title: "Del", route, parentId, source: { registry: "@magicui", name: "item" }, effects },
        "customer",
      ).ok;
    // Loose on a page: refused for an effect and a component, so not offered.
    expect(add("effect", "/", null, [])).toBe(false);
    expect(add("component", "/", null, [])).toBe(false);
    expect(mayStandOutsideSections("effect")).toBe(false);
    expect(mayStandOutsideSections("component")).toBe(false);
    // A section effect on the whole site, and a site effect in a section: refused, so not offered.
    expect(add("effect", SKETCH_SITE_ROUTE, null, marquee)).toBe(false);
    expect(placementRoutes("effect", marquee).site).toBe(false);
    expect(add("effect", "/", "p1", smooth)).toBe(false);
    expect(placementRoutes("effect", smooth).pages).toBe(false);
  });

  it("saves only what changed on a part, so the effect switches are not refused with an empty update", () => {
    const base = applySketchOp(
      createEmptySketch("Salong"),
      {
        op: "add_part",
        kind: "section",
        title: "Hero",
        route: "/",
        tokens: { accent: "#be123c" },
        effects: [{ id: "marquee", enabled: true, origin: "added" }],
      },
      "customer",
    );
    if (!base.ok) throw new Error(base.reason);
    const sketch = base.sketch;
    const part = sketch.parts[0];
    const unchanged = { part, site: sketch.tokens, title: part.title, note: part.note ?? "", tokens: { primary: sketch.tokens.primary, accent: "#be123c", radius: sketch.tokens.radius } };

    expect(partEditOps({ ...unchanged, effects: part.effects })).toEqual([]);

    const switched = partEditOps({ ...unchanged, effects: part.effects.map((e) => ({ ...e, enabled: false })) });
    expect(switched).toEqual([{ op: "set_effect", partId: part.id, effect: "marquee", enabled: false }]);
    const result = applySketchOps(sketch, switched, "customer");
    expect(result.failed).toBeNull();
    expect(result.sketch.parts[0].effects[0].enabled).toBe(false);

    const renamed = partEditOps({ ...unchanged, title: " Välkommen ", note: "Lugn ton", effects: part.effects });
    expect(renamed).toEqual([{ op: "update_part", id: part.id, title: "Välkommen", note: "Lugn ton" }]);
    const recoloured = partEditOps({ ...unchanged, tokens: { ...unchanged.tokens, accent: "#0f766e" }, effects: part.effects });
    expect(recoloured).toEqual([
      { op: "update_part", id: part.id, tokens: { accent: "#0f766e" } },
    ]);
    expect(applySketchOps(sketch, recoloured, "customer").failed).toBeNull();
  });

  it("sends only the colour the customer changed, so a part colour Alina set meanwhile is kept", () => {
    const base = applySketchOp(
      createEmptySketch("Salong"),
      { op: "add_part", kind: "section", title: "Hero", route: "/", tokens: { accent: "#be123c" } },
      "customer",
    );
    if (!base.ok) throw new Error(base.reason);
    const opened = { part: base.sketch.parts[0], site: base.sketch.tokens };
    const later = applySketchOp(base.sketch, { op: "update_part", id: opened.part.id, tokens: { primary: "#1d4ed8" } }, "alina");
    if (!later.ok) throw new Error(later.reason);

    const ops = partEditOps({
      ...opened,
      title: opened.part.title,
      note: opened.part.note ?? "",
      tokens: { primary: opened.site.primary, accent: "#0f766e", radius: opened.site.radius },
      effects: opened.part.effects,
    });
    expect(ops).toEqual([{ op: "update_part", id: opened.part.id, tokens: { accent: "#0f766e" } }]);
    const saved = applySketchOps(later.sketch, ops, "customer");
    expect(saved.failed).toBeNull();
    expect(saved.sketch.parts[0].tokens).toEqual({ primary: "#1d4ed8", accent: "#0f766e" });

    // Clearing a colour still sends that field alone, as null.
    const cleared = partEditOps({
      ...opened,
      title: opened.part.title,
      note: opened.part.note ?? "",
      tokens: { primary: opened.site.primary, accent: opened.site.accent, radius: opened.site.radius },
      effects: opened.part.effects,
    });
    expect(cleared).toEqual([{ op: "update_part", id: opened.part.id, tokens: { accent: null } }]);
    expect(applySketchOps(later.sketch, cleared, "customer").sketch.parts[0].tokens).toEqual({ primary: "#1d4ed8" });
  });

  it("compares the drafts with the part as it was when they were taken, so Alina's later changes are not written back", () => {
    const base = applySketchOp(
      createEmptySketch("Salong"),
      { op: "add_part", kind: "section", title: "Hero", route: "/", effects: [{ id: "marquee", enabled: true, origin: "added" }] },
      "customer",
    );
    if (!base.ok) throw new Error(base.reason);
    const opened = { part: base.sketch.parts[0], site: base.sketch.tokens };
    const drafts = {
      title: opened.part.title,
      note: opened.part.note ?? "",
      tokens: { primary: opened.site.primary, accent: opened.site.accent, radius: opened.site.radius },
      effects: opened.part.effects,
    };
    // While the overlay stood open, Alina renamed the part, switched its effect off and recoloured the site.
    const later = applySketchOps(
      base.sketch,
      [
        { op: "update_part", id: opened.part.id, title: "Välkommen" },
        { op: "set_effect", partId: opened.part.id, effect: "marquee", enabled: false },
        { op: "set_tokens", tokens: { primary: "#0f766e" } },
      ],
      "alina",
    );
    expect(later.failed).toBeNull();

    expect(partEditOps({ ...opened, ...drafts })).toEqual([]);

    const noted = partEditOps({ ...opened, ...drafts, note: "Lugn ton" });
    expect(noted).toEqual([{ op: "update_part", id: opened.part.id, note: "Lugn ton" }]);
    const saved = applySketchOps(later.sketch, noted, "customer");
    expect(saved.failed).toBeNull();
    expect(saved.sketch.parts[0]).toMatchObject({ title: "Välkommen", note: "Lugn ton", tokens: {} });
    expect(saved.sketch.parts[0].effects[0].enabled).toBe(false);
  });

  it("leaves a part colour equal to the site's alone, so a colour Alina set meanwhile is not cleared (#2228)", () => {
    const site = applySketchOp(createEmptySketch("Salong"), { op: "set_tokens", tokens: { accent: "#be123c" } }, "customer");
    if (!site.ok) throw new Error(site.reason);
    // The part's own accent is the same colour as the site's.
    const base = applySketchOp(
      site.sketch,
      { op: "add_part", kind: "section", title: "Hero", route: "/", tokens: { accent: "#be123c" } },
      "customer",
    );
    if (!base.ok) throw new Error(base.reason);
    const opened = { part: base.sketch.parts[0], site: base.sketch.tokens };
    expect(opened.part.tokens).toEqual({ accent: "#be123c" });
    // While the overlay stood open, Alina gave the part an accent of its own.
    const later = applySketchOp(base.sketch, { op: "update_part", id: opened.part.id, tokens: { accent: "#0f766e" } }, "alina");
    if (!later.ok) throw new Error(later.reason);

    // The overlay drafts the accent as the site's (what it showed); the customer only writes a note.
    const ops = partEditOps({
      ...opened,
      title: opened.part.title,
      note: "Lugn ton",
      tokens: { primary: opened.site.primary, accent: opened.site.accent, radius: opened.site.radius },
      effects: opened.part.effects,
    });
    expect(ops).toEqual([{ op: "update_part", id: opened.part.id, note: "Lugn ton" }]);
    const saved = applySketchOps(later.sketch, ops, "customer");
    expect(saved.failed).toBeNull();
    expect(saved.sketch.parts[0].tokens).toEqual({ accent: "#0f766e" });
  });

  it("makes page paths from Swedish titles", () => {
    expect(slugifyRoute("Om oss")).toBe("/om-oss");
    expect(slugifyRoute("Våra tjänster & priser")).toBe("/vara-tjanster-priser");
    expect(slugifyRoute("Café")).toBe("/cafe");
  });

  it("offers only fonts the builder's registry knows", () => {
    for (const font of [...HEADING_FONTS, ...BODY_FONTS]) {
      expect(resolveGoogleFontImportName(font), font).toBeTruthy();
    }
  });
});

describe("mount queue", () => {
  it("lets three frames mount at once and the next one in when one settles", () => {
    const reduce = mountQueueReducer(3);
    let state = EMPTY_MOUNT_QUEUE;
    for (const id of ["a", "b", "c", "d", "e"]) state = reduce(state, { type: "visible", id });
    expect(state.mounting).toEqual(["a", "b", "c"]);
    expect(state.queue).toEqual(["d", "e"]);
    expect(mayMount(state, "d")).toBe(false);
    state = reduce(state, { type: "settled", id: "b" });
    expect(state.mounting).toEqual(["a", "c", "d"]);
    expect(mayMount(state, "b")).toBe(true);
    expect(mayMount(state, "d")).toBe(true);
    // Seen again after settling: no second mount.
    expect(reduce(state, { type: "visible", id: "b" })).toBe(state);
  });

  it("frees the slot of a frame that goes away while it loads, and lets the next one in", () => {
    const reduce = mountQueueReducer(3);
    let state = EMPTY_MOUNT_QUEUE;
    for (const id of ["a", "b", "c", "d", "e"]) state = reduce(state, { type: "visible", id });
    state = reduce(state, { type: "release", id: "a" });
    expect(state.mounting).toEqual(["b", "c", "d"]);
    expect(mayMount(state, "a")).toBe(false);
    // One still waiting leaves the line.
    state = reduce(state, { type: "release", id: "e" });
    expect(state.queue).toEqual([]);
    // All gone (page switched mid-load): nothing is left holding a slot.
    for (const id of ["b", "c", "d"]) state = reduce(state, { type: "release", id });
    expect(state).toEqual(EMPTY_MOUNT_QUEUE);
    // An unknown id changes nothing.
    expect(reduce(state, { type: "release", id: "x" })).toBe(state);
  });

  it("makes a settled frame that comes back wait its turn again, and starts anew on reset", () => {
    const reduce = mountQueueReducer(1);
    let state = reduce(EMPTY_MOUNT_QUEUE, { type: "visible", id: "a" });
    state = reduce(state, { type: "settled", id: "a" });
    state = reduce(state, { type: "visible", id: "b" });
    state = reduce(state, { type: "release", id: "a" });
    expect(mayMount(state, "a")).toBe(false);
    state = reduce(state, { type: "visible", id: "a" });
    expect(state.queue).toEqual(["a"]);
    expect(reduce(state, { type: "reset" })).toEqual(EMPTY_MOUNT_QUEUE);
  });
});

describe("registry type label", () => {
  it("speaks Swedish for known types and passes unknown ones through", () => {
    expect(registryTypeLabel("registry:block")).toBe("Färdig sektion");
    expect(registryTypeLabel("registry:example")).toBe("Exempel");
    expect(registryTypeLabel("registry:file")).toBe("registry:file");
    expect(registryTypeLabel(null)).toBe("Okänd");
  });
});
