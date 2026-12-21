// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentCatalog, ComponentCatalogItem } from "@/lib/openclaw/component-proposal.server";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/openclaw/component-source.server", () => ({ readComponentForAgent: mocks.read }));
vi.mock("@/lib/openclaw/component-proposal-catalog.server", () => ({
  createComponentCatalog: () => {
    throw new Error("tests pass their own catalogue");
  },
}));

import {
  catalogueLicenceNote,
  catalogueLicenceUnverified,
  createSajtmaskinToolProvider,
  isCatalogueRegistry,
  readCatalogueItemFacts,
  readCatalogueItemSource,
  SAJTMASKIN_SEARCH_TOOL,
  SAJTMASKIN_VIEW_TOOL,
} from "./sajtmaskin.server";

const ITEMS: Record<string, ComponentCatalogItem[]> = {
  "hero saas": [
    { id: "@sajtmaskin/saas-hero", title: "SaaS hero", description: "  Hero   with product shot. ", category: "hero" },
    { id: "@tailark-oss/mist-hero-section-1", title: "Mist hero 1" },
  ],
  saas: [{ id: "@sajtmaskin/saas-hero", title: "SaaS hero" }],
  hero: Array.from({ length: 15 }, (_, index) => ({ id: `@tailark-oss/mist-hero-section-${index + 1}`, title: `Mist ${index + 1}` })),
  gallery: [
    { id: "@klarhimmel/gallery-grid", title: "Galleri" },
    { id: "@weinc/captioned-gallery", title: "Galleri med text" },
    { id: "@tailark-oss/mist-content-1", title: "Innehåll" },
    { id: "@shadcnblocks/gallery6", title: "Galleri 6" },
    { id: "@sajtmaskin/faq-accordion", title: "FAQ" },
  ],
};

function fakeCatalog(): ComponentCatalog & { searched: string[] } {
  const searched: string[] = [];
  return {
    searched,
    async read(id) {
      return Object.values(ITEMS).flat().find((item) => item.id === id) ?? null;
    },
    async search(query) {
      searched.push(query);
      return ITEMS[query] ?? [];
    },
  };
}

function agentRead(id: string, licensed: boolean) {
  return {
    overview: {
      id,
      title: "Block",
      licensed,
      files: [{ path: "components/block.tsx", lines: 40, exports: ["Block"] }],
      dependencies: ["lucide-react"],
      registryDependencies: ["button"],
    },
    files: licensed ? [] : [{ path: "components/block.tsx", content: "export function Block() {}" }],
  };
}

const context = { signal: new AbortController().signal, emit: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockImplementation(async (id: string) =>
    id.endsWith("/missing") ? null : agentRead(id, id.startsWith("@shadcnblocks/")),
  );
});

describe("sajtmaskin_search_components", () => {
  it("söker sektion + fras, sedan frasen och sektionen, utan dubbletter och högst tolv träffar", async () => {
    const catalog = fakeCatalog();
    const provider = createSajtmaskinToolProvider({ catalog });
    const result = await provider.run(SAJTMASKIN_SEARCH_TOOL, { query: " saas ", section: "hero" }, context);

    expect(catalog.searched).toEqual(["hero saas", "saas", "hero"]);
    expect(result.ok).toBe(true);
    const value = result.value as { query: string; section: string; hits: Record<string, unknown>[] };
    expect(value.query).toBe("saas");
    expect(value.section).toBe("hero");
    expect(value.hits).toHaveLength(12);
    expect(new Set(value.hits.map((hit) => hit.id)).size).toBe(12);
    expect(value.hits[0]).toMatchObject({
      id: "@sajtmaskin/saas-hero",
      description: "Hero with product shot.",
      category: "hero",
      registry: "@sajtmaskin",
      installMode: "verified",
      licence: expect.stringContaining("Sajtmaskins egna block"),
    });
    expect(value.hits[1]).toMatchObject({ registry: "@tailark-oss", installMode: "reference" });
    expect(result.summary).toBe("12 träffar i Sajtmaskins register (@sajtmaskin, @tailark-oss)");
  });

  it("avvisar en för kort fras", async () => {
    const provider = createSajtmaskinToolProvider({ catalog: fakeCatalog() });
    expect(await provider.run(SAJTMASKIN_SEARCH_TOOL, { query: "x" }, context)).toMatchObject({ ok: false });
  });
});

describe("sajtmaskin_view_component", () => {
  it("visar källan för ett öppet block och bara uppbyggnaden för ett licensierat", async () => {
    const provider = createSajtmaskinToolProvider({ catalog: fakeCatalog() });
    const open = await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@tailark-oss/mist-hero-section-1" }, context);
    expect(open).toMatchObject({
      ok: true,
      value: { licensed: false, installMode: "reference", files: [{ content: "export function Block() {}" }] },
      summary: "@tailark-oss/mist-hero-section-1: 1 filer",
    });

    const licensed = await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@shadcnblocks/hero-1" }, context);
    expect(licensed.ok).toBe(true);
    const value = licensed.value as { files: Record<string, unknown>[]; note: string; licence: string };
    expect(value.files).toEqual([{ path: "components/block.tsx", lines: 40, exports: ["Block"] }]);
    expect(value.note).toContain("källan visas inte");
    expect(value.licence).toContain("licensierat register");
  });

  it("svarar med fel för okända id:n och oläsbar källa", async () => {
    const provider = createSajtmaskinToolProvider({ catalog: fakeCatalog() });
    expect(await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@magicui/marquee" }, context)).toMatchObject({ ok: false });
    expect(mocks.read).not.toHaveBeenCalled();
    expect(await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@tailark-oss/missing" }, context)).toMatchObject({
      ok: false,
      summary: "@tailark-oss/missing: gick inte att läsa",
    });
    expect(await provider.run("other_tool", {}, context)).toMatchObject({ ok: false });
  });
});

describe("register med overifierad licens (ägarbeslut 2026-12-14)", () => {
  const ids = (result: { value: unknown }) => (result.value as { hits: { id: string }[] }).hits.map((hit) => hit.id);

  it("läser registrets eget licensfält, inte namnet", () => {
    // Marked, not verified: held out.
    expect(catalogueLicenceUnverified("@klarhimmel")).toBe(true);
    expect(catalogueLicenceUnverified("@weinc")).toBe(true);
    // The library read and the confirmation compare the name in lower case, so the rule does too.
    expect(catalogueLicenceUnverified("@KlarHimmel")).toBe(true);
    expect(catalogueLicenceUnverified(" @WEINC ")).toBe(true);
    // No licence field, our own, the official one and an unknown namespace: kept.
    expect(catalogueLicenceUnverified("@shadcnblocks")).toBe(false);
    expect(catalogueLicenceUnverified("@tailark-oss")).toBe(false);
    expect(catalogueLicenceUnverified("@sajtmaskin")).toBe(false);
    expect(catalogueLicenceUnverified("@shadcn")).toBe(false);
    expect(catalogueLicenceUnverified("@magicui")).toBe(false);
  });

  it("med uteslutningen föreslås ett overifierat register aldrig, varken i sökningen eller som block", async () => {
    const provider = createSajtmaskinToolProvider({ catalog: fakeCatalog(), excludeRegistry: catalogueLicenceUnverified });
    const result = await provider.run(SAJTMASKIN_SEARCH_TOOL, { query: "gallery" }, context);
    expect(ids(result)).toEqual(["@tailark-oss/mist-content-1", "@shadcnblocks/gallery6", "@sajtmaskin/faq-accordion"]);

    const view = await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@klarhimmel/gallery-grid" }, context);
    expect(view).toMatchObject({ ok: false, summary: "@klarhimmel/gallery-grid: registret används inte här" });
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("utan uteslutningen ser övriga buildern samma register som förut", async () => {
    const provider = createSajtmaskinToolProvider({ catalog: fakeCatalog() });
    const result = await provider.run(SAJTMASKIN_SEARCH_TOOL, { query: "gallery" }, context);
    expect(ids(result)).toEqual(ITEMS.gallery.map((item) => item.id));
    expect(await provider.run(SAJTMASKIN_VIEW_TOOL, { id: "@klarhimmel/gallery-grid" }, context)).toMatchObject({ ok: true });
  });
});

describe("katalogens fakta och källa", () => {
  it("känner igen katalogens namnrymder men inte bibliotekets", () => {
    expect(isCatalogueRegistry("@tailark-oss")).toBe(true);
    expect(isCatalogueRegistry("@sajtmaskin")).toBe(true);
    expect(isCatalogueRegistry("@shadcn")).toBe(false);
    expect(isCatalogueRegistry("@magicui")).toBe(false);
    expect(catalogueLicenceNote("@shadcn")).toBe("MIT (shadcn/ui)");
  });

  it("ger kandidat för ett verifierat block och kräver anpassning för en förlaga", async () => {
    const catalog = fakeCatalog();
    const verified = await readCatalogueItemFacts({ registry: "@sajtmaskin", name: "saas-hero" }, { catalog });
    expect(verified).toMatchObject({
      exists: true,
      description: "Hero   with product shot.",
      fileCount: 1,
      files: ["components/block.tsx"],
      dependencies: ["lucide-react"],
      registryDependencies: ["button"],
      compatibility: "candidate",
    });

    const reference = await readCatalogueItemFacts({ registry: "@tailark-oss", name: "mist-hero-section-1" }, { catalog });
    expect(reference.compatibility).toBe("needs-adaptation");
    expect(reference.sourceUrl).toBe("https://oss.tailark.com/r/radix/mist-hero-section-1.json");

    const missing = await readCatalogueItemFacts({ registry: "@tailark-oss", name: "missing" }, { catalog });
    expect(missing).toMatchObject({ exists: false, compatibility: "unknown" });
  });

  it("lämnar inte ut källan för ett licensierat block", async () => {
    const source = await readCatalogueItemSource({ registry: "@shadcnblocks", name: "hero-1" }, { catalog: fakeCatalog() });
    expect(source.files).toEqual([]);
    expect(source.facts.exists).toBe(true);
    expect(source.warnings[0]).toContain("Licensierat register");
    expect(source.npm).toEqual(["lucide-react"]);
  });
});
