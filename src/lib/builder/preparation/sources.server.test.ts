// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// Kontraktet §7 prov 4 (L4 PR E). Biblioteket (`callLibraryTool`, mönster
// `library-facts.server.test.ts`), katalogens uppslag och registrets läsning
// är stubbade; `readComponentSeedSource` körs på riktigt ovanpå dem. Inga
// nätanrop mot Studio eller registren, inga modellanrop.
const mocks = vi.hoisted(() => ({ call: vi.fn(), known: vi.fn(), registry: vi.fn(), indexRead: vi.fn() }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
vi.mock("@/lib/alina-library/library-client.server", async (original) => ({
  ...(await original<typeof import("@/lib/alina-library/library-client.server")>()),
  callLibraryTool: mocks.call,
}));
vi.mock("@/lib/openclaw/component-proposal-catalog.server", () => ({
  createComponentCatalog: () => ({ read: mocks.known, search: async () => [], indexRead: mocks.indexRead }),
}));
vi.mock("@/lib/shadcn/community-registry-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/shadcn/community-registry-fetch")>()),
  readRegistryItemSourceWithStatus: mocks.registry,
}));

import type { LibraryItemFacts } from "@/lib/alina-library/contract";
import { LibraryClientError, type LibraryCallResult } from "@/lib/alina-library/library-client.server";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { capacityNeedsAcknowledgement, capacityRejects, evaluatePreparationCapacity } from "./capacity";
import { frozenSourcesSchema } from "./schema";
import { sketchDossierResolver, sketchPlanCapacity } from "./sketch-build-plan";
import {
  readSourceSeeds,
  resolveSketchSources,
  SKETCH_SOURCE_BUDGET_CHARS,
  sketchSourceRefs,
  sourceUse,
  type FrozenSourcesV1,
} from "./sources.server";
import type { PreparationBasisV1 } from "./types";

const signal = new AbortController().signal;
const ok = (value: unknown): LibraryCallResult => ({ ok: true, value, text: JSON.stringify(value), bytes: 1 });
const toolError = (text: string): LibraryCallResult => ({ ok: false, value: text, text, bytes: text.length });

type StudioItem = {
  license: { spdx: string; status?: string; scope?: string; evidenceUrl?: string } | null;
  sourceUrl?: string;
  compatibility?: string;
  files: { path: string; content: string }[];
  registryDependencies?: string[];
  missing?: boolean;
  down?: boolean;
  /** One library call that Studio answers with its own no (a tool error, `isError`). */
  failTool?: "assess_compatibility" | "resolve_dependencies";
  /** One library call that never answers (timed out). */
  downTool?: "assess_compatibility" | "resolve_dependencies";
  /** One library call that Studio answers with its own error that may pass (`isError`, «Internt fel.»). */
  brokenTool?: "assess_compatibility" | "resolve_dependencies";
  /** One library call that fails in the protocol (JSON-RPC error: unknown tool, version mismatch) with «not found» in its text. */
  protocolTool?: "get_registry_item" | "assess_compatibility" | "resolve_dependencies";
  /** Studio's own no that names the item, instead of a 404. */
  missingText?: string;
  /** The text of the assessment's failure when `failTool` is `assess_compatibility`. */
  failText?: string;
};

/** Library answers per item name, as Studio 4.1 gives them (`library-facts.server.ts` header). */
let studio: Record<string, StudioItem> = {};
/**
 * Catalogue blocks per name. `unknown`: the catalogue does not have it;
 * `down`: the registry gave no answer; `throws`: the catalogue lookup threw;
 * `empty`: the registry answered with an item without code; `gone`: the registry answered 404.
 */
type CatalogueItem = {
  title: string;
  files: { path: string; content: string }[];
  state?: "unknown" | "down" | "throws" | "empty" | "gone";
};
let catalogue: Record<string, CatalogueItem> = {};
/** Namespaces whose published index the catalogue could not read (it then has only its local fallback). */
let unreadIndexes = new Set<string>();

function libraryAnswers() {
  mocks.call.mockImplementation(async (tool: string, args: Record<string, unknown>) => {
    const ref = (tool === "get_registry_item" ? args : (args.items as Record<string, unknown>[])[0]) as { registry: string; name: string };
    const entry = studio[ref.name];
    if (!entry || entry.down) throw new LibraryClientError("timeout", "Library call timed out");
    if (entry.protocolTool === tool) {
      const text = `JSON-RPC error -32602: Tool ${tool} not found`;
      return { ok: false, value: { error: text }, text, bytes: 0, protocolError: true };
    }
    if (entry.missingText) return toolError(entry.missingText);
    if (entry.missing) return toolError(`HTTP 404 från ${ref.registry}`);
    if (entry.downTool === tool) throw new LibraryClientError("timeout", "Library call timed out");
    if (entry.brokenTool === tool) return toolError("Internt fel.");
    if (entry.failTool === tool) {
      return tool === "assess_compatibility"
        ? ok({ items: [], failures: [{ item: `${ref.registry}/${ref.name}`, error: entry.failText ?? "Posten kan inte bedömas." }], complete: false })
        : toolError("Beroendet @acme/x finns inte.");
    }
    const id = `${ref.registry}/${ref.name}`;
    const item = { id, registry: ref.registry, name: ref.name, type: "registry:block", dependencies: ["motion"],
      registryDependencies: entry.registryDependencies ?? [], files: entry.files, license: entry.license, sourceUrl: entry.sourceUrl };
    if (tool === "get_registry_item") return ok(item);
    if (tool === "assess_compatibility") return ok({ items: [{ id, status: entry.compatibility ?? "candidate", issues: [] }], failures: [], complete: true });
    return ok({
      // A dependency given as a URL comes back without files, as an unresolved one would.
      items: [item, ...(entry.registryDependencies ?? []).filter((dep) => !dep.includes("://")).map((dep) =>
        ({ id: `@shadcn/${dep}`, files: [{ path: `components/ui/${dep}.tsx`, content: `export function ${dep}() {}` }] }))],
      dependencies: ["motion"], warnings: [], complete: true,
    });
  });
  mocks.known.mockImplementation(async (itemId: string) => {
    const entry = catalogue[itemId.split("/")[1]!];
    if (entry?.state === "throws") throw new Error("catalogue index unreachable");
    return entry && entry.state !== "unknown" ? { id: itemId, title: entry.title } : null;
  });
  mocks.indexRead.mockImplementation(async (namespace: string) => !unreadIndexes.has(namespace));
  mocks.registry.mockImplementation(async (_namespace: string, name: string) => {
    const entry = catalogue[name];
    if (!entry || entry.state === "down") return { status: "unreadable" };
    if (entry.state === "gone") return { status: "not-found" };
    return { status: "ok", item: { name, dependencies: ["lucide-react"], registryDependencies: ["button"],
      files: (entry.state === "empty" ? [{ path: "x.tsx", content: " " }] : entry.files).map((file) => ({ ...file, type: "registry:block" })) } };
  });
}

const code = (name: string, chars = 0) =>
  `export function ${name}() {\n  return <section />;\n}\n${"// x\n".repeat(Math.ceil(chars / 5))}`;

/** Startsidan: hero ur katalogen (p1) med marquee ur Studio (p2), sedan /om med en sektion ur Studio (p3). */
function sketchWith(): LibrarySketch {
  return buildSketch([
    { op: "add_part", kind: "section", title: "Hero", source: { registry: "@tailark-oss", name: "hero-1" } },
    { op: "add_part", kind: "component", title: "Logotyper", parentId: "p1", source: { registry: "@magicui", name: "marquee" } },
    { op: "add_route", path: "/om", title: "Om oss" },
    { op: "add_part", kind: "section", title: "Team", route: "/om", source: { registry: "@reui", name: "team-1" } },
    { op: "add_part", kind: "section", title: "Fri text", route: "/om" },
  ], "Kafé Linnea");
}

function basis(sketch: LibrarySketch | null): PreparationBasisV1 {
  return {
    version: 1, entry: "lab", prompt: "En sajt för ett kafé.", choices: { ...DEFAULT_INIT_BUILD_CHOICES },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [], factSuggestions: { registerAddress: null }, sketch,
  };
}

const dossierFor = sketchDossierResolver(getAllDossiers());
/** The init start's report as the confirmation computes it (L4 PR F): with the sketch build's plan. */
function initReport(value: PreparationBasisV1, sources: FrozenSourcesV1 | null) {
  return evaluatePreparationCapacity(value, "init-choices", sources, sketchPlanCapacity(value, 1, { dossierFor }));
}

async function resolved(sketch = sketchWith(), options: Parameters<typeof resolveSketchSources>[2] = { env: "preview" }): Promise<FrozenSourcesV1> {
  const result = await resolveSketchSources(sketch, signal, options);
  if (!result.ok || !result.sources) throw new Error(`resolve failed: ${JSON.stringify(result)}`);
  return result.sources;
}

beforeEach(() => {
  mocks.call.mockReset();
  mocks.known.mockReset();
  mocks.registry.mockReset();
  mocks.indexRead.mockReset();
  unreadIndexes = new Set();
  studio = {
    marquee: { license: { spdx: "MIT", status: "allowed" }, files: [{ path: "components/marquee.tsx", content: code("Marquee") }] },
    "team-1": { license: { spdx: "GPL-3.0" }, files: [{ path: "components/team.tsx", content: code("Team") }] },
  };
  catalogue = { "hero-1": { title: "Hero 1", files: [{ path: "components/hero-1.tsx", content: code("Hero1") }] } };
  libraryAnswers();
});

describe("which source a customer site may use (Q1)", () => {
  const facts = (over: Partial<LibraryItemFacts>): LibraryItemFacts => ({
    exists: true, type: "registry:block", description: null, fileCount: 1, files: [], dependencies: [], registryDependencies: [],
    license: "MIT (allowed)", sourceUrl: null, compatibility: "candidate", compatibilityReasons: [], ...over,
  });

  it.each([
    ["MIT (allowed)", "candidate", "reference"],
    ["Apache-2.0", "needs-adaptation", "reference"],
    ["ISC (allowed)", "unknown", "reference"],
    ["BSD-3-Clause (allowed)", "candidate", "reference"],
    ["MIT (review)", "candidate", "structure"],
    ["MIT (verified-repository-license)", "candidate", "structure"],
    ["GPL-3.0 (allowed)", "candidate", "structure"],
    ["okänd licens (allowed)", "candidate", "structure"],
    [null, "candidate", "structure"],
    ["MIT (allowed)", "incompatible", "none"],
  ] as const)("Studio: licens %s, %s → %s", (license, compatibility, use) => {
    expect(sourceUse(facts({ license, compatibility }), "@magicui/x", "production").use).toBe(use);
  });

  it("a missing Studio item is none; a catalogue block is reference, except a preview-only registry in production", () => {
    expect(sourceUse(facts({ exists: false }), "@magicui/x", "preview").use).toBe("none");
    expect(sourceUse(facts({ license: null }), "@tailark-oss/hero-1", "production").use).toBe("reference");
    expect(sourceUse(facts({}), "@klarhimmel/hero", "production"))
      .toEqual({ use: "none", reason: "Registret finns bara i förhandsmiljön, inte i produktion." });
  });

  it("a registry whose licence is marked but not verified is never a model, whatever the case of its name (owner decision 2026-12-14)", () => {
    const unverified = { use: "none", reason: "Registrets licens är inte verifierad, så blocket används inte som förlaga." };
    for (const item of ["@klarhimmel/hero", "@KlarHimmel/hero", "@weinc/menu"]) {
      expect(sourceUse(facts({}), item, "preview")).toEqual(unverified);
    }
    // No licence field, and our own registry: as before.
    expect(sourceUse(facts({}), "@tailark-oss/hero-1", "preview").use).toBe("reference");
    expect(sourceUse(facts({}), "@shadcnblocks/hero1", "preview").use).toBe("reference");
    expect(sourceUse(facts({}), "@sajtmaskin/saas-hero", "preview").use).toBe("reference");
  });
});

describe("a part already on the sketch from a registry with an unverified licence", () => {
  it("is frozen as none without reading its code, and the confirmation builds the rest and says so", async () => {
    catalogue.gallery = { title: "Galleri", files: [{ path: "components/gallery.tsx", content: code("Gallery") }] };
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Hero", source: { registry: "@tailark-oss", name: "hero-1" } },
      { op: "add_part", kind: "section", title: "Galleri", source: { registry: "@KlarHimmel", name: "gallery" } },
    ], "Frisören");
    const sources = await resolved(sketch);
    expect(sources.items.map((source) => [source.item, source.use])).toEqual([
      ["@tailark-oss/hero-1", "reference"],
      ["@klarhimmel/gallery", "none"],
    ]);
    expect(sources.items[1]).toMatchObject({ reason: expect.stringContaining("inte verifierad"), chars: 0, fileDigests: {} });
    // Neither the catalogue nor the registry was asked for it.
    expect(new Set(mocks.known.mock.calls.map(([id]) => id))).toEqual(new Set(["@tailark-oss/hero-1"]));
    expect(new Set(mocks.registry.mock.calls.map(([, name]) => name))).toEqual(new Set(["hero-1"]));

    const report = initReport(basis(sketch), sources);
    const row = report.items.find((item) => item.key === "sources")!;
    expect(row).toMatchObject({ outcome: "reduced", ids: ["@klarhimmel/gallery"] });
    expect(row.customerText).toContain("@klarhimmel/gallery följer med utan källa");
    expect(capacityRejects(report)).toBe(false);

    // At the start only the model is read again; the part without one is never seeded.
    mocks.known.mockClear();
    const seeds = await readSourceSeeds(sources, signal, { env: "preview" });
    expect(seeds.ok).toBe(true);
    expect(new Set(mocks.known.mock.calls.map(([id]) => id))).toEqual(new Set(["@tailark-oss/hero-1"]));
  });
});

describe("freezing at confirmation", () => {
  it("reads each item once, in page order, and stores digests and facts but never code", async () => {
    const sources = await resolved();
    expect(sources.items.map((source) => [source.item, source.provider, source.use])).toEqual([
      ["@tailark-oss/hero-1", "catalogue", "reference"],
      ["@magicui/marquee", "studio", "reference"],
      ["@reui/team-1", "studio", "structure"],
    ]);
    expect(sources.budgetChars).toBe(SKETCH_SOURCE_BUDGET_CHARS);
    expect(SKETCH_SOURCE_BUDGET_CHARS).toBe(42_000);
    expect(frozenSourcesSchema.parse(sources)).toEqual(sources);
    expect(JSON.stringify(sources)).not.toContain("return <section />");
    expect(sources.items[0]!.fileDigests).toEqual({ "components/hero-1.tsx": expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(sources.items[2]).toMatchObject({ license: "GPL-3.0", reason: expect.stringContaining("GPL-3.0") });
  });

  it("gives the same content digest whatever order the library lists files in, and another for changed code", async () => {
    studio.marquee!.files = [
      { path: "b.tsx", content: code("B") }, { path: "a.tsx", content: code("A") },
    ];
    const first = (await resolved()).items[1]!;
    studio.marquee!.files = [...studio.marquee!.files].reverse();
    const reordered = (await resolved()).items[1]!;
    expect(reordered.contentDigest).toBe(first.contentDigest);
    expect(Object.keys(reordered.fileDigests)).not.toEqual(Object.keys(first.fileDigests));
    studio.marquee!.files = [{ path: "a.tsx", content: code("A") }, { path: "b.tsx", content: code("B2") }];
    expect((await resolved()).items[1]!.contentDigest).not.toBe(first.contentDigest);
  });

  it("counts registry dependency files in the digest and marks missing ones incomplete", async () => {
    studio.marquee!.registryDependencies = ["button"];
    const complete = (await resolved()).items[1]!;
    expect(complete).toMatchObject({ complete: true, fileDigests: { "@shadcn/button#components/ui/button.tsx": expect.any(String) } });
    studio.marquee!.registryDependencies = ["button", "https://example.test/r/dialog.json"];
    expect((await resolved()).items[1]!.complete).toBe(false);
  });

  it("spends the budget in page order and turns what does not fit into structure, told in the capacity report", async () => {
    catalogue["hero-1"]!.files = [{ path: "components/hero-1.tsx", content: code("Hero1", 900) }];
    studio.marquee!.files = [{ path: "components/marquee.tsx", content: code("Marquee", 900) }];
    const heroChars = code("Hero1", 900).length;
    const sources = await resolved(sketchWith(), { env: "preview", budgetChars: heroChars + 10 });
    expect(sources.items.map((source) => source.use)).toEqual(["reference", "structure", "structure"]);
    expect(sources.items[1]!.reason).toMatch(/ryms inte i bygget/);

    const report = initReport(basis(sketchWith()), sources);
    const row = report.items.find((item) => item.key === "sources")!;
    expect(row).toMatchObject({ outcome: "reduced", limit: heroChars + 10, ids: ["@magicui/marquee", "@reui/team-1"] });
    expect(row.customerText).toMatch(/^1 del följer med i bygget med sin källkod som förlaga\. @magicui\/marquee följer med som uppbyggnad utan kod: /);
    expect(report.items.map((item) => item.customerText).join(" ")).not.toMatch(/följer inte med|fryses inför skissbygget/);
    expect(capacityNeedsAcknowledgement(report)).toBe(true);
    expect(capacityRejects(report)).toBe(false);
    // Without sources there is no sources item, and the order text reserves nothing for seeds.
    const plain = initReport(basis(sketchWith()), null);
    expect(plain.items.some((item) => item.key === "sources")).toBe(false);
    const orderText = (value: typeof report) => value.items.find((item) => item.key === "orderText")!.requested;
    expect(orderText(report)).toBeGreaterThan(orderText(plain));
  });

  it("refuses with the item named when a read fails on our side, and reads nothing for a sketch without sources", async () => {
    studio.marquee!.down = true;
    expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    studio.marquee!.down = false;
    // A block the catalogue has but whose registry did not answer, or a catalogue that threw: our failure.
    for (const state of ["down", "throws"] as const) {
      catalogue["hero-1"]!.state = state;
      expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
        .toEqual({ ok: false, reason: "sources_unreadable", items: ["@tailark-oss/hero-1"] });
    }

    mocks.call.mockClear();
    mocks.known.mockClear();
    mocks.registry.mockClear();
    const plain = buildSketch([{ op: "add_part", kind: "section", title: "Fri text" }]);
    expect(await resolveSketchSources(plain, signal)).toEqual({ ok: true, sources: null });
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.known).not.toHaveBeenCalled();
    expect(mocks.registry).not.toHaveBeenCalled();
  });

  it("freezes an item the library does not have as none, without refusing", async () => {
    studio.marquee!.missing = true;
    expect((await resolved()).items[1]).toMatchObject({ use: "none", chars: 0, fileDigests: {} });
  });

  // Review F1: a lasting answer about a catalogue block is `none` with its reason, never a 503 that locks the confirmation.
  it.each([
    ["unknown", "Blocket finns inte i Sajtmaskins katalog."],
    ["empty", "Blocket har ingen källkod i registret."],
    // Rest 3 on #2256: a known block the registry answers 404 for is a lasting answer, not an eternal 503.
    ["gone", "Registret har inte blocket längre."],
  ] as const)("freezes a catalogue block that is %s as none with its reason", async (state, reason) => {
    catalogue["hero-1"]!.state = state;
    expect((await resolved()).items[0]).toMatchObject({ item: "@tailark-oss/hero-1", use: "none", reason, chars: 0 });
  });

  it("freezes a block from a registry our configuration cannot read here as none: missing key, preview-only in production", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "");
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Priser", source: { registry: "@shadcnblocks", name: "pricing3" } },
      { op: "add_part", kind: "section", title: "Galleri", source: { registry: "@klarhimmel", name: "gallery-1" } },
    ]);
    const sources = await resolved(sketch, { env: "production" });
    expect(sources.items.map(({ item, use, reason }) => ({ item, use, reason }))).toEqual([
      { item: "@shadcnblocks/pricing3", use: "none", reason: "Registret kräver en nyckel som inte finns i den här miljön." },
      { item: "@klarhimmel/gallery-1", use: "none", reason: "Registret finns bara i förhandsmiljön, inte i produktion." },
    ]);
    expect(mocks.registry).not.toHaveBeenCalled();
    const report = initReport(basis(sketch), sources);
    expect(report.items.find((item) => item.key === "sources")).toMatchObject({ outcome: "reduced", ids: ["@shadcnblocks/pricing3", "@klarhimmel/gallery-1"] });
    vi.unstubAllEnvs();
  });

  // N1 on #2256: when the registry's index could not be read, the catalogue has only its local fallback.
  it("refuses a block missing from a catalogue whose registry index could not be read, and freezes one the fallback has", async () => {
    unreadIndexes = new Set(["@tailark-oss"]);
    catalogue["hero-1"]!.state = "unknown";
    expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@tailark-oss/hero-1"] });
    expect(mocks.indexRead).toHaveBeenCalledWith("@tailark-oss");
    catalogue["hero-1"]!.state = undefined;
    expect((await resolved()).items[0]).toMatchObject({ item: "@tailark-oss/hero-1", use: "reference" });
  });

  // Review F3: a compatibility check or dependency resolution that got no answer is never frozen as `unknown` or «no dependencies».
  it.each(["assess_compatibility", "resolve_dependencies"] as const)("refuses when Studio's %s does not answer", async (tool) => {
    studio.marquee!.downTool = tool;
    expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
  });

  // P1 on #2261: Studio's own error that may pass («Internt fel.») is our retry, never a frozen no; the next try freezes.
  it.each(["assess_compatibility", "resolve_dependencies"] as const)(
    "refuses when Studio's %s fails with an error that may pass, and freezes once it answers",
    async (tool) => {
      studio.marquee!.brokenTool = tool;
      expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
        .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
      studio.marquee!.brokenTool = undefined;
      expect((await resolved()).items[1]).toMatchObject({
        item: "@magicui/marquee", compatibility: "candidate", use: "reference", complete: true, warnings: [],
      });
    },
  );

  // Q1 on #2270: a protocol error (unknown tool, version mismatch) says «not found» about the tool, never about the item.
  it.each(["get_registry_item", "assess_compatibility", "resolve_dependencies"] as const)(
    "refuses when Studio's %s fails in the protocol with «not found», and freezes once it answers",
    async (tool) => {
      studio.marquee!.protocolTool = tool;
      expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
        .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
      studio.marquee!.protocolTool = undefined;
      expect((await resolved()).items[1]).toMatchObject({ item: "@magicui/marquee", use: "reference", complete: true });
    },
  );

  it("refuses an item Studio says is not available just now, and freezes one it says by name is not there", async () => {
    studio.marquee!.missingText = "@magicui/marquee finns inte tillgänglig just nu.";
    expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    studio.marquee!.missingText = "Posten @magicui/marquee finns inte i registret.";
    expect((await resolved()).items[1]).toMatchObject({ item: "@magicui/marquee", use: "none", chars: 0, fileDigests: {} });
    // S1 on #2271: a catalogue reference is Studio's lasting no even when the text also says the source is not available.
    studio.marquee!.missingText = "@magicui/marquee finns endast som katalogreferens och källan är inte tillgänglig.";
    expect((await resolved()).items[1]).toMatchObject({ item: "@magicui/marquee", use: "none", chars: 0, fileDigests: {} });
  });

  // S3 on #2271: an assessment failure that may pass is our retry, never a frozen `unknown`.
  it("refuses when the assessment's failure may pass, and freezes once Studio answers", async () => {
    studio.marquee!.failTool = "assess_compatibility";
    studio.marquee!.failText = "Registret svarade inte i tid, försök igen.";
    expect(await resolveSketchSources(sketchWith(), signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    studio.marquee!.failText = undefined;
    expect((await resolved()).items[1]).toMatchObject({ item: "@magicui/marquee", compatibility: "unknown", use: "reference" });
  });

  // N2 on #2256: Studio's own no is its answer, frozen with the reason; it never gives a 503 on every attempt.
  it("freezes Studio's own no on the compatibility check as unknown with the reason", async () => {
    studio.marquee!.failTool = "assess_compatibility";
    expect((await resolved()).items[1]).toMatchObject({
      item: "@magicui/marquee", compatibility: "unknown", use: "reference", complete: true,
      warnings: ["Biblioteket bedömde inte kompatibiliteten: Posten kan inte bedömas."],
    });
  });

  it("freezes Studio's own no on the dependency resolution as incomplete with the reason", async () => {
    studio.marquee!.failTool = "resolve_dependencies";
    const frozen = (await resolved()).items[1]!;
    expect(frozen).toMatchObject({ item: "@magicui/marquee", complete: false, warnings: ["Beroendet @acme/x finns inte."] });
    const read = await readSourceSeeds(await resolved(), signal, { env: "preview" });
    expect((read as { seeds: string }).seeds).toContain("; registerberoendena kom inte med i sin helhet");
  });

  it("lists each item once even when several parts use it", () => {
    const twice = buildSketch([
      { op: "add_part", kind: "section", title: "A", source: { registry: "@magicui", name: "marquee" } },
      { op: "add_part", kind: "section", title: "B", source: { registry: "@magicui", name: "marquee" } },
    ]);
    expect(sketchSourceRefs(twice)).toEqual([{ registry: "@magicui", name: "marquee" }]);
  });
});

describe("reading the seeds at the start", () => {
  it("uses verified official shadcn code and checks the evidence again at build start", async () => {
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Rum", source: { registry: "@shadcn", name: "card" } },
    ], "Kontor");
    const license = {
      spdx: "MIT", status: "verified-repository-license", scope: "official-source",
      evidenceUrl: `https://github.com/shadcn-ui/ui/blob/${"a".repeat(40)}/LICENSE.md`,
    };
    studio.card = {
      license, sourceUrl: "https://ui.shadcn.com/r/styles/new-york-v4/card.json", compatibility: "needs-adaptation",
      files: [{ path: "components/ui/card.tsx", content: code("VerifiedCard") }],
    };
    const frozen = await resolved(sketch);
    expect(frozen.items[0]?.use).toBe("reference");
    const read = await readSourceSeeds(frozen, signal, { env: "preview" });
    expect(read.ok && read.seeds).toContain(code("VerifiedCard"));
    studio.card.license = { ...license, evidenceUrl: "https://example.org/LICENSE.md" };
    expect(await readSourceSeeds(frozen, signal, { env: "preview" })).toEqual({
      ok: false, reason: "sources_changed", items: ["@shadcn/card"],
    });
    expect((await resolved(sketch)).items[0]?.use).toBe("structure");
    studio.card.license = { spdx: "MIT" };
    expect(await readSourceSeeds(frozen, signal, { env: "preview" })).toMatchObject({ ok: false, reason: "sources_changed" });
    studio.card.license = license;
    studio.card.sourceUrl = "https://ui.shadcn.com.example.org/r/styles/new-york-v4/card.json";
    expect((await resolved(sketch)).items[0]?.use).toBe("structure");
  });

  it("gives reference code whole and structure without code", async () => {
    const sources = await resolved();
    const read = await readSourceSeeds(sources, signal, { env: "preview" });
    expect(read.ok).toBe(true);
    const seeds = (read as { seeds: string }).seeds;
    expect(seeds).toMatch(/^REGISTRY SEED \(frozen with the customer's confirmed sketch\)/);
    expect(seeds).toContain(`Registerblock @tailark-oss/hero-1 («Hero 1»), paket: lucide-react:\n\`\`\`tsx components/hero-1.tsx\n${code("Hero1")}\n\`\`\``);
    expect(seeds).toContain(code("Marquee"));
    expect(seeds).toContain("REGISTRY STRUCTURE");
    expect(seeds).toContain("- components/team.tsx (exporterar Team)");
    expect(seeds).not.toContain(code("Team"));
    expect(seeds).not.toContain("klippt");
  });

  it("refuses with sources_changed when an item changed after the confirmation", async () => {
    const sources = await resolved();
    studio.marquee!.files = [{ path: "components/marquee.tsx", content: code("MarqueeV2") }];
    expect(await readSourceSeeds(sources, signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_changed", items: ["@magicui/marquee"] });
  });

  it("refuses with sources_unreadable when the library is down at the start", async () => {
    const sources = await resolved();
    studio["team-1"]!.down = true;
    expect(await readSourceSeeds(sources, signal, { env: "preview" }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@reui/team-1"] });
  });

  it("names incomplete registry dependencies in the seed", async () => {
    studio.marquee!.registryDependencies = ["dialog"];
    const sources = await resolved();
    sources.items[1]!.complete = false;
    const read = await readSourceSeeds(sources, signal, { env: "preview" });
    expect((read as { seeds: string }).seeds).toContain("; registerberoendena kom inte med i sin helhet");
  });
});
