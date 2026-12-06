import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BuildSpec } from "../build-spec";
import { getCompositionRecipeTools, type RecipeDiscoveryTrace } from "./shadcn-composition-recipe-tools";
import { descriptionRespectsRecipeExclusions, type CompositionRecipeItem } from "./shadcn-composition-recipes";
import { _setRecipeCatalogSourcesForTests, readCompositionRecipeSource, type ShadcnUiRecipe } from "./shadcn-ui-recipes";
import { createUiRecipeDirectory } from "./ui-recipe-discovery";

const policy = { hasImages: false, excludedCapabilities: [] };
const options = { toolCallId: "catalog-test", messages: [] };
const readInput = { sectionIndex: null, formFree: false, imageFree: false };

function block(name: string, description = name): CompositionRecipeItem {
  return { name, description, groups: ["contact"], source: "community", itemType: "block" };
}

afterEach(() => {
  _setRecipeCatalogSourcesForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("model-directed component discovery", () => {
  it("makes every allowed ID reachable by group and page, including later items from the same registry", () => {
    const many = Array.from({ length: 42 }, (_, i) => block(`@vendor/pattern${i + 1}`));
    const directory = createUiRecipeDirectory([...many, block("@another/reference")], policy);
    expect(directory.browse(null, 0).groups).toContainEqual({ group: "contact", count: 43 });
    expect(directory.inspectedItem("@vendor/pattern18", "Ring Lasse", true)).toBeUndefined();
    const first = directory.browse("contact", 0);
    expect(first.items?.map(({ id }) => id)).toContain("@another/reference");
    const second = directory.browse("contact", first.nextOffset!);
    expect(second.items?.map(({ id }) => id)).toContain("@vendor/pattern18");
    expect(directory.inspectedItem("@vendor/pattern18", "Ring Lasse", true)?.selection?.avoidImages).toBe(true);
    const last = directory.browse("contact", second.nextOffset!);
    expect(last.nextOffset).toBeNull();
    const seen = [...first.items!, ...second.items!, ...last.items!].map(({ id }) => id);
    expect(new Set(seen).size).toBe(43);
  });

  it("offers different visitor actions for comparison without requiring a matching customer phrase", () => {
    const directory = createUiRecipeDirectory([
      block("a", "Visitors can send a question through a form."),
      block("b", "Visitors can call or email with confirmed contact details."),
      { ...block("c"), material: { media: "portrait" } },
      { ...block("d"), groups: [], itemType: "example" },
    ], policy);
    const result = directory.browse("contact", 0);
    expect(result.items?.map(({ id, description }) => [id, description])).toEqual([
      ["a", "Visitors can send a question through a form."],
      ["b", "Visitors can call or email with confirmed contact details."],
    ]);
    expect(directory.browse("example", 0).items?.[0].id).toBe("d");
    expect(directory.browse("Ring min kusin", 0).status).toBe("unknown-group");
    expect(directory.inspectedItem("never-seen", "Hur når man oss?", true)).toBeUndefined();
  });

  it("keeps positive and negated provider descriptions distinct for an explicit exclusion", () => {
    const excluded = new Set(["contact-form"]);
    expect(descriptionRespectsRecipeExclusions("Contact channels without a contact form", excluded)).toBe(true);
    expect(descriptionRespectsRecipeExclusions("A contact form for enquiries", excluded)).toBe(false);
    expect(descriptionRespectsRecipeExclusions("Begär pris genom ett offertformulär", excluded)).toBe(false);
    expect(descriptionRespectsRecipeExclusions("Request a quote by telephone or email", excluded)).toBe(true);
    const directory = createUiRecipeDirectory([
      block("a", "Visitors can send a question through a form."),
      block("b", "Kunder använder ett förfrågningsformulär"),
      block("c", "Form-free contact links for phone and email"),
      block("d", "Kontaktvägar utan intresseformulär"),
    ], { ...policy, excludedCapabilities: [...excluded] });
    expect(directory.browse("contact", 0).items?.map(({ id }) => id)).toEqual(["c", "d"]);
  });

  it("lazily browses the real local toolkit, reads two displayed IDs and records the evidence", async () => {
    const officialIndex = vi.fn(async () => null);
    _setRecipeCatalogSourcesForTests({ officialIndex, registryIndex: async () => null });
    const discovery: RecipeDiscoveryTrace = { browsed: [], sources: [] };
    const tools = getCompositionRecipeTools({ uiRecipeDiscovery: policy }, { discovery });
    expect(officialIndex).not.toHaveBeenCalled();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await tools.browseUiRecipes.execute?.({ group: "filter-control", offset: 0, sectionIndex: null }, options);
    await tools.browseUiRecipes.execute?.({ group: "carousel", offset: 0, sectionIndex: null }, options);
    const result = await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["toggle-group", "carousel"] }, options);
    expect(result).toMatchObject({ recipes: [
      { id: "toggle-group", status: "complete", files: expect.arrayContaining([expect.objectContaining({ path: "components/ui/toggle-group.tsx" })]) },
      { id: "carousel", status: "complete", files: expect.arrayContaining([expect.objectContaining({ path: "components/ui/carousel.tsx" })]) },
    ] });
    expect(discovery.browsed[0].ids).toContain("toggle-group");
    const digest = expect.stringMatching(/^[a-f0-9]{64}$/u);
    expect(discovery.sources).toEqual([
      { id: "toggle-group", status: "complete", sectionIndex: null, registry: "toolkit", license: null,
        fileDigests: expect.objectContaining({ "components/ui/toggle-group.tsx": digest }) },
      { id: "carousel", status: "complete", sectionIndex: null, registry: "toolkit", license: null,
        fileDigests: expect.objectContaining({ "components/ui/carousel.tsx": digest }) },
    ]);
    expect(await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["toggle-group"] }, options)).toEqual({ status: "limit-reached" });
    expect(officialIndex).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { contactForm: "forbidden", media: null, markup: "<form />", expected: "unavailable" },
    { contactForm: "required", media: "none", markup: "<form />", expected: "complete" },
    { contactForm: null, media: "none", markup: "<img />", expected: "unavailable" },
    { contactForm: "forbidden", media: "none", markup: '<a href="tel:123">Ring</a>', expected: "complete" },
  ])("enforces the saved section contract on the complete reference ($contactForm, $media, $markup)", async ({ contactForm, media, markup, expected }) => {
    _setRecipeCatalogSourcesForTests({
      officialIndex: async () => [{ name: "pattern", type: "registry:block", categories: ["contact"] }],
      registryIndex: async () => null,
    });
    const buildSpec = { designPlan: { composition: { sectionNeeds: [{ section: "Nå Lasse", contactForm, media }] } } } as BuildSpec;
    const tools = getCompositionRecipeTools({ buildSpec, uiRecipeDiscovery: { ...policy, hasImages: true } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      name: "pattern", files: [
        { path: "section.tsx", content: `export default () => ${markup}` },
        { path: "helper.ts", content: "export const title = 'Hej';" },
      ],
    }));
    await tools.browseUiRecipes.execute?.({ group: "contact", offset: 0, sectionIndex: null }, options);
    const result = await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["pattern", "unseen"], sectionIndex: 0 }, options);
    expect(result).toMatchObject({ recipes: [{ id: "pattern", status: expected }, { id: "unseen", status: "unknown-candidate" }] });
  });

  it("preserves source reads for earlier packages and keeps pruned IDs unavailable", async () => {
    const legacy: ShadcnUiRecipe = {
      name: "@sajtmaskin/restaurant-menu-list", source: "community", itemType: "block", reason: "Saved candidate", files: [],
      selection: { section: "Meny", hasImages: false, avoidImages: true },
    };
    const tools = getCompositionRecipeTools({ uiRecipes: [legacy], sources: [{
      kind: "ui-recipe", id: legacy.name, origin: "sajtmaskin", reason: legacy.reason, authority: "mönster", reachedPrompt: true,
    }] });
    const result = await tools.readUiRecipeSource.execute?.({ ids: [legacy.name, "unseen"] }, options);
    expect(result).toMatchObject({ recipes: [
      { id: legacy.name, status: "complete", files: expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining("export") })]) },
      { id: "unseen", status: "unknown-candidate" },
    ] });
    expect(getCompositionRecipeTools({ uiRecipes: [legacy], sources: [] })).toEqual({});
  });

  it("reads official source from the approved fallback after the primary style misses", async () => {
    vi.stubEnv("NEXT_PUBLIC_REGISTRY_BASE_URL", "https://ui.shadcn.com");
    vi.stubEnv("NEXT_PUBLIC_REGISTRY_STYLE", "new-york-v4");
    const mockFetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockImplementationOnce(async () => Response.json({
        name: "chart-area-default",
        files: [{ path: "chart.tsx", content: "export const Chart = () => null;" }],
      }));
    try {
      const result = await readCompositionRecipeSource({
        name: "chart-area-default", source: "official", itemType: "example", reason: "Composition shortlist", files: [],
        selection: { section: "Metrics", hasImages: false, avoidImages: true },
      }, new Set());
      expect(result).toMatchObject({ status: "complete", files: [{ path: "chart.tsx" }] });
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://ui.shadcn.com/r/styles/new-york-v4/chart-area-default.json",
        "https://ui.shadcn.com/r/styles/new-york/chart-area-default.json",
      ]);
      expect(mockFetch.mock.calls.map(([, options]) => options?.redirect)).toEqual(["error", "error"]);
    } finally {
      mockFetch.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("H07: section-led catalog order and the source read budget", () => {
  const ids = (result: unknown) => (result as { items: { id: string }[] }).items.map(({ id }) => id);
  const opening = (name: string, description?: string) =>
    ({ name, type: "registry:block", categories: ["opening-test"], ...(description && { description }) });

  it("lists site section groups before other catalog groups", () => {
    const directory = createUiRecipeDirectory(["aaa-misc", "accordion", "testimonials", "hero", "menu"].map((group) =>
      ({ ...block(`@vendor/${group}1`), groups: [group] })), policy);
    expect(directory.browse(null, 0).groups?.map(({ group }) => group))
      .toEqual(["hero", "menu", "testimonials", "aaa-misc", "accordion"]);
  });

  it("hides items whose description shows photos from an image-free build", () => {
    const directory = createUiRecipeDirectory([
      block("a", "Contact details beside a team photo."),
      block("b", "Contact links for phone and email."),
    ], policy);
    expect(ids(directory.browse("contact", 0))).toEqual(["b"]);
  });

  it("orders a group by the planned section's task, media and mobile need, with provider interleaving as tiebreak", () => {
    const hero = (name: string, description: string) => ({ ...block(name, description), groups: ["hero"] });
    const directory = createUiRecipeDirectory([
      ...Array.from({ length: 20 }, (_, i) => hero(`@big/hero${i + 1}`, "A hero with a heading and two buttons.")),
      hero("@big/hero21", "Text-only hero with a phone call button, stacked on mobile."),
      hero("@small/hero-1", "Hero with a large photo."),
    ], { ...policy, hasImages: true });
    expect(ids(directory.browse("hero", 0)).slice(0, 3)).toEqual(["@big/hero1", "@small/hero-1", "@big/hero2"]);
    expect(ids(directory.browse("hero", 0))).not.toContain("@big/hero21");

    const need = { section: "Opening", visitorTask: "Call the plumber", query: "hero phone call", media: "none", mobile: "stack" } as const;
    const fitted = directory.browse("hero", 0, need);
    expect(ids(fitted).slice(0, 4)).toEqual(["@big/hero21", "@big/hero1", "@big/hero2", "@big/hero3"]);
    expect(fitted.items?.[0]).toMatchObject({ media: "none", mobile: "stack" });
    expect(ids(directory.browse("hero", fitted.nextOffset!, need)).at(-1)).toBe("@small/hero-1");
  });

  it("lets the generator browse in the order of a named planned section and records it", async () => {
    _setRecipeCatalogSourcesForTests({
      officialIndex: async () => [opening("opening-1", "Opening beside a large photo."), opening("opening-2", "Text-only opening with a call button.")],
      registryIndex: async () => null,
    });
    const buildSpec = { designPlan: { composition: { sectionNeeds: [
      { section: "Ring Lasse", visitorTask: "Call Lasse", query: "call button", media: "none" },
    ] } } } as BuildSpec;
    const discovery: RecipeDiscoveryTrace = { browsed: [], sources: [] };
    const tools = getCompositionRecipeTools({ buildSpec, uiRecipeDiscovery: { ...policy, hasImages: true } }, { discovery });
    expect(ids(await tools.browseUiRecipes.execute?.({ group: "opening-test", offset: 0, sectionIndex: null }, options)))
      .toEqual(["opening-1", "opening-2"]);
    expect(ids(await tools.browseUiRecipes.execute?.({ group: "opening-test", offset: 0, sectionIndex: 0 }, options)))
      .toEqual(["opening-2", "opening-1"]);
    expect(discovery.browsed.map(({ sectionIndex }) => sectionIndex)).toEqual([null, 0]);
  });

  it("spends no read on an unseen ID, allows a second read after an unreadable one and records the read source", async () => {
    _setRecipeCatalogSourcesForTests({
      officialIndex: async () => ["opening-1", "opening-2", "opening-3"].map((name) => opening(name)),
      registryIndex: async () => null,
    });
    const source = "export default () => <section />";
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).includes("opening-2")
      ? Response.json({ name: "opening-2", files: [{ path: "section.tsx", content: source }] })
      : new Response(null, { status: 404 }));
    const discovery: RecipeDiscoveryTrace = { browsed: [], sources: [] };
    const tools = getCompositionRecipeTools({ uiRecipeDiscovery: { ...policy, hasImages: true } }, { discovery });
    const read = (id: string) => tools.readUiRecipeSource.execute?.({ ...readInput, ids: [id] }, options);
    await tools.browseUiRecipes.execute?.({ group: "opening-test", offset: 0, sectionIndex: null }, options);

    expect(await read("never-seen")).toMatchObject({ recipes: [{ id: "never-seen", status: "unknown-candidate" }] });
    expect(fetch).not.toHaveBeenCalled();
    expect(await read("opening-1")).toMatchObject({ recipes: [{ id: "opening-1", status: "unavailable" }] });
    expect(await read("opening-2")).toMatchObject({ recipes: [{ id: "opening-2", status: "complete" }] });
    expect(await read("opening-3")).toEqual({ status: "limit-reached" });
    expect(discovery.sources.at(-1)).toEqual({
      id: "opening-2", status: "complete", sectionIndex: null, registry: "@shadcn", license: null,
      fileDigests: { "section.tsx": createHash("sha256").update(source).digest("hex") },
    });
  });

  it("ends the budget after two unreadable reads and refuses a parallel read", async () => {
    _setRecipeCatalogSourcesForTests({
      officialIndex: async () => ["opening-1", "opening-2", "opening-3"].map((name) => opening(name)),
      registryIndex: async () => null,
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 404 }));
    const tools = getCompositionRecipeTools({ uiRecipeDiscovery: { ...policy, hasImages: true } });
    const read = (id: string) => tools.readUiRecipeSource.execute?.({ ...readInput, ids: [id] }, options);
    await tools.browseUiRecipes.execute?.({ group: "opening-test", offset: 0, sectionIndex: null }, options);

    const [first, parallel] = await Promise.all([read("opening-1"), read("opening-2")]);
    expect(first).toMatchObject({ recipes: [{ id: "opening-1", status: "unavailable" }] });
    expect(parallel).toEqual({ status: "limit-reached" });
    expect(await read("opening-2")).toMatchObject({ recipes: [{ id: "opening-2", status: "unavailable" }] });
    expect(await read("opening-3")).toEqual({ status: "limit-reached" });
  });
});
