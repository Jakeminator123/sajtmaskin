import { describe, expect, it, vi } from "vitest";
import { deriveCompositionRecipeNeeds, shortlistCompositionRecipes, type CompositionRecipeItem, type RecipeSectionRequest } from "./shadcn-composition-recipes";
import { getCompositionRecipeTools } from "./shadcn-composition-recipe-tools";
import { renderUiRecipeGroups } from "../system-prompt/sections/brief-visual-media";
import type { GenerationSource } from "../generation-input-package";

import type { DesignComposition } from "@/lib/builder/design-plan";
import { debugLog } from "@/lib/utils/debug";
import { inferCapabilities } from "../capability-inference";
import {
  _setRecipeCatalogSourcesForTests,
  readCompositionRecipeSource,
  resolveShadcnUiRecipes,
} from "./shadcn-ui-recipes";

vi.mock("@/lib/utils/debug", { spy: true });

const legacyComposition: DesignComposition = {
  direction: "type-led", sectionOrder: ["Opening", "Main content", "Primary action"],
  opening: "An editorial introduction with room for a long workshop headline",
  primaryAction: "Understand what the workshop offers",
  visualRole: "Let the typography carry the opening",
  mobile: "Single column on mobile",
  rhythm: "Keep supporting information compact",
  signature: null,
};

// Exact section orders from the already captured guided Stjälk run.
const guidedSectionNeeds: RecipeSectionRequest["sectionNeeds"] = [
  {
    "section": "Reportagelista",
    "visitorTask": "Filtrera på status och öppna rätt reportage.",
    "query": "kompakt redaktionell postlista med statusfilter, statusetiketter och synlig öppningsknapp",
    "route": "/",
    "material": "type",
    "media": "none",
    "textSpace": "short",
    "density": "compact",
    "mobile": "single-column",
    "interaction": "Alla, Korrektur och Bildval filtrerar direkt. Öppna reportage visar detaljer utan att nollställa filtret."
  },
  {
    "section": "Reportagedetalj och bildval",
    "visitorTask": "Se vilken bild som är vald, läsa båda bildtexterna och välja den andra bilden.",
    "query": "detaljpanel med tvåbildsväljare, bildtext, positionsindikator och separat valknapp",
    "route": "/",
    "material": "photo",
    "media": "landscape",
    "textSpace": "short",
    "density": "airy",
    "mobile": "stack",
    "interaction": "Förra och Nästa byter förhandsvisning och bildtext. Först Välj den här bilden ändrar den aktuella reportagebilden."
  }
];

const request: RecipeSectionRequest = {
  sectionNeeds: [{
    section: "Project gallery",
    query: "Portrait project gallery, long titles, one column on mobile",
    visitorTask: "Compare projects",
    media: "portrait",
    textSpace: "long",
    density: "airy",
    mobile: "single-column",
  }],
  hasImages: true,
  excluded: new Set(),
};

function gallery(name: string, material: CompositionRecipeItem["material"]): CompositionRecipeItem {
  return {
    name, title: "Project gallery", source: "official", itemType: "block",
    groups: ["gallery"], material,
  };
}

describe("composition recipe shortlist", () => {
  it("shortlists relevant local tools for the saved guided section needs and reads actual code", async () => {
    // The local shadcn toolkit remains available when the registry index is offline.
    _setRecipeCatalogSourcesForTests({ officialIndex: async () => null, registryIndex: async () => null });
    const mockFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    try {
      const recipes = await resolveShadcnUiRecipes({
        capabilities: inferCapabilities("Filtrera en lista och bläddra mellan två bilder"),
        prompt: "Du väljer uttryck och teknik.",
        composition: { sectionNeeds: guidedSectionNeeds, hasImages: false, excluded: new Set() },
      });
      expect(recipes.map(({ name, selection }) => [name, selection?.section])).toEqual([
        ["toggle-group", "Reportagelista"],
        ["carousel", "Reportagedetalj och bildval"],
        ["table", "Reportagelista"],
      ]);
      const visible = renderUiRecipeGroups(recipes).flat().join("\n");
      expect(visible).toContain("@/components/ui/toggle-group");
      expect(visible).toContain("caller-supplied content");
      expect(visible).not.toContain("saas-hero");

      const tools = getCompositionRecipeTools({
        uiRecipes: recipes,
        sources: recipes.map(({ name }): GenerationSource => ({
          kind: "ui-recipe", id: name, origin: "shadcn-official",
          reason: "Composition shortlist", authority: "mönster", reachedPrompt: true,
        })),
      });
      const result = await tools.readUiRecipeSource.execute?.({
        ids: ["toggle-group", "carousel"],
      }, { toolCallId: "guided-regression", messages: [] });
      expect(result).toMatchObject({
        recipes: [
          { id: "toggle-group", status: "complete", files: expect.arrayContaining([
            expect.objectContaining({ path: "components/ui/toggle-group.tsx", content: expect.stringContaining("ToggleGroupPrimitive.Root"), type: "registry:ui" }),
            expect.objectContaining({ path: "components/ui/toggle.tsx", content: expect.stringContaining("toggleVariants"), type: "registry:ui" }),
          ]) },
          { id: "carousel", status: "complete", dependencies: expect.arrayContaining(["embla-carousel-react"]), files: expect.arrayContaining([
            expect.objectContaining({ path: "components/ui/carousel.tsx", content: expect.stringContaining("scrollNext"), type: "registry:ui" }),
            expect.objectContaining({ path: "components/ui/button.tsx", content: expect.stringContaining("buttonVariants"), type: "registry:ui" }),
          ]) },
        ],
      });
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      _setRecipeCatalogSourcesForTests(null);
      mockFetch.mockRestore();
    }
  });

  it("finds range and disclosure tools for a different order and abstains on an unsupported need", async () => {
    try {
      const prompt = "Make a railway announcement listening guide.";
      const capabilities = inferCapabilities(prompt);
      const recipes = await resolveShadcnUiRecipes({
        capabilities, prompt,
        composition: {
          hasImages: false, excluded: new Set(),
          sectionNeeds: [
            { section: "Listening controls", query: "Compact volume control", visitorTask: "Adjust the volume" },
            { section: "Transcript segments", query: "Expandable transcript segments", visitorTask: "Reveal the text of one segment" },
            { section: "Audio comparisons", query: "Side by side waveform alignment with time markers", visitorTask: "Compare waveform timings" },
          ],
        },
      });
      expect(recipes.map(({ name, selection }) => [name, selection?.section])).toEqual([
        ["slider", "Listening controls"], ["accordion", "Transcript segments"],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shortlists a real image-free opening for a guided build with an older composition", async () => {
    const prompt = "Build a website for a ceramics workshop";
    const capabilities = inferCapabilities(prompt);
    const sectionNeeds = deriveCompositionRecipeNeeds({
      composition: legacyComposition, routes: [], capabilities, prompt, hasImages: false,
    });
    expect(sectionNeeds).toEqual([expect.objectContaining({
      section: "Opening", query: expect.stringContaining("workshop headline"),
      mobile: "single-column", media: "none",
    })]);
    const recipes = await resolveShadcnUiRecipes({
      capabilities, prompt, composition: { sectionNeeds, hasImages: false, excluded: new Set() },
    });
    expect(recipes).toEqual(expect.arrayContaining([expect.objectContaining({
      name: "@sajtmaskin/saas-hero", files: [], selection: expect.objectContaining({ section: "Opening" }),
    })]));
    expect(await readCompositionRecipeSource(recipes.find(({ name }) => name === "@sajtmaskin/saas-hero")!, new Set()))
      .toMatchObject({ status: "complete", files: [{ content: expect.stringContaining("export") }] });
  });

  it("uses actual routes and capability intent when a composition gives no named sections", () => {
    const input = {
      composition: { ...legacyComposition, sectionOrder: ["Main content"] },
      routes: [{ path: "/pricing", name: "Pricing", intent: "Compare support packages" }],
      capabilities: { ...inferCapabilities("Website"), needsDataUI: true },
      prompt: "Build a website with a customer directory",
      hasImages: false,
    };
    expect(deriveCompositionRecipeNeeds(input)).toEqual([
      expect.objectContaining({ section: "Pricing", route: "/pricing", visitorTask: "Compare support packages" }),
      expect.objectContaining({ section: "data table" }),
    ]);
  });

  it.each([
    ["Rörmokare med serviceområde, jourtelefon och ett offertformulär", ["form", "contact"]],
    ["Nyhetsmagasin med senaste nytt och nyhetsbrev", ["blog", "newsletter"]],
  ] as const)("derives trade and publication section needs from %s", (prompt, expected) => {
    const sectionNeeds = deriveCompositionRecipeNeeds({
      composition: { ...legacyComposition, sectionOrder: ["Main content"] },
      routes: [], capabilities: inferCapabilities(prompt), prompt, hasImages: false,
    });
    expect(sectionNeeds.map(({ section }) => section)).toEqual(expect.arrayContaining([...expected]));
  });

  describe("an image-free section whose name states no section group (plumber Lasse, 2026-12-06)", () => {
    // The brief of a real one-page order: a type-led opening and one contact
    // card. Neither heading holds a whole-word section term, and both needs
    // are image-free. The shortlist used to be empty for the whole build.
    const lassePages = [{
      name: "Start", path: "/",
      sections: [
        { type: "hero", heading: "Lasse – rörmokare" },
        { type: "contact", heading: "Kontakta Lasse" },
      ],
    }];
    const lasseComposition: DesignComposition = {
      direction: "type-led", sectionOrder: ["Lasse – rörmokare", "Kontakta Lasse"],
      opening: "Första vyn låter namnet Lasse dominera i stor Inter",
      primaryAction: "Textlänken Kontakta Lasse hoppar till det separata blocket längre ned på samma sida",
      visualRole: "Namnet bär öppningen utan bild",
      mobile: "Behåll namn, yrke och länk i direkt följd",
      rhythm: "Luftig öppning följd av ett mindre, koncentrerat block",
      signature: null,
      sectionNeeds: [{
        section: "Kontakta Lasse", route: "/",
        visitorTask: "Ringa eller mejla Lasse direkt från mobilen",
        query: "krämfärgat kort med separata länkrader för telefon och e-post",
        material: "type", media: "none", textSpace: "short", density: "compact", mobile: "single-column",
      }],
    };
    const prompt = "Lasse är rörmokare";
    const derive = (pages?: typeof lassePages) => deriveCompositionRecipeNeeds({
      composition: lasseComposition, routes: [], capabilities: inferCapabilities(prompt), prompt,
      hasImages: false, ...(pages ? { pages } : {}),
    });

    it("takes the section role from the brief's typed page section", () => {
      expect(derive(lassePages)).toEqual([expect.objectContaining({ section: "Kontakta Lasse", role: "contact" })]);
      // The role comes from the brief, not from guessing at the heading.
      expect(derive()).toEqual([expect.not.objectContaining({ role: expect.anything() })]);
      expect(derive([{ ...lassePages[0]!, sections: [{ type: "custom", heading: "Kontakta Lasse" }] }]))
        .toEqual([expect.not.objectContaining({ role: expect.anything() })]);
    });

    it("does not hand the opening's role to a section that only repeats the brand name", () => {
      const pages = [{
        name: "Start", path: "/",
        sections: [{ type: "hero", heading: "Lasse" }, { type: "contact", heading: "Kontakta Lasse" }],
      }];
      const roleOf = (section: string) => deriveCompositionRecipeNeeds({
        composition: { ...lasseComposition, sectionNeeds: [{ ...lasseComposition.sectionNeeds![0]!, section }] },
        routes: [], capabilities: inferCapabilities(prompt), prompt, hasImages: false, pages,
      })[0]?.role;
      expect(roleOf("Kontakta Lasse direkt")).toBe("contact");
      expect(roleOf("Ring Lasse")).toBeUndefined();
      expect(roleOf("Lasse")).toBe("hero");
    });

    it("lets a role-only section wait behind sections, routes and capabilities the order names", () => {
      const needs = deriveCompositionRecipeNeeds({
        composition: { ...lasseComposition, sectionNeeds: [], sectionOrder: ["Kontakta Lasse", "Priser", "Vanliga frågor", "Omdömen"] },
        routes: [], capabilities: inferCapabilities("Lasse är rörmokare. Lägg in ett kontaktformulär."),
        prompt: "Lasse är rörmokare. Lägg in ett kontaktformulär.", hasImages: false, pages: lassePages,
      });
      expect(needs).toHaveLength(4);
      expect(needs.map(({ role }) => role)).toEqual([undefined, undefined, undefined, undefined]);
      expect(needs.map(({ section }) => section)).toEqual(expect.arrayContaining(["Priser", "Vanliga frågor", "Omdömen", "form"]));
    });

    it("gives the build model contact candidates from the real catalog instead of none", async () => {
      vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
      try {
        const sectionNeeds = derive(lassePages);
        const recipes = await resolveShadcnUiRecipes({
          capabilities: inferCapabilities(prompt), prompt,
          composition: { sectionNeeds, hasImages: false, excluded: new Set() },
        });
        expect(recipes.length).toBeGreaterThan(0);
        expect(recipes.map(({ name }) => name)).toEqual(expect.arrayContaining([
          "@shadcnblocks/contact1", "@tailark-oss/mist-contact-1",
        ]));
        for (const { selection } of recipes) {
          expect(selection).toMatchObject({ section: "Kontakta Lasse", avoidImages: true });
        }
        expect(renderUiRecipeGroups(recipes).flat().join("\n")).toContain("Use an image-free section for this request.");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("keeps form blocks away from an order that says call or email, no form and no images", async () => {
      vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
      try {
        const order = "Lasse är rörmokare. Kunderna ska ringa eller mejla. Inget kontaktformulär och inga bilder.";
        const request = (excluded: ReadonlySet<string>) => resolveShadcnUiRecipes({
          capabilities: inferCapabilities(prompt), prompt: order,
          composition: { sectionNeeds: derive(lassePages), hasImages: false, excluded },
        });
        // Without the exclusion the fixture's contact block is a form block.
        expect((await request(new Set())).map(({ name }) => name)).toContain("@shadcnblocks/contact1");
        const recipes = await request(new Set(["contact-form"]));
        expect(recipes.map(({ name }) => name)).toContain("@tailark-oss/mist-contact-1");
        for (const { name, description, selection } of recipes) {
          expect(`${name} ${description ?? ""}`).not.toMatch(/\bforms?\b|formulär/i);
          expect(selection).toMatchObject({ section: "Kontakta Lasse", avoidImages: true });
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("still offers the free registries without the shadcnblocks key", async () => {
      vi.stubEnv("SHADCNBLOCKS_API_KEY", "");
      try {
        const recipes = await resolveShadcnUiRecipes({
          capabilities: inferCapabilities(prompt), prompt,
          composition: { sectionNeeds: derive(lassePages), hasImages: false, excluded: new Set() },
        });
        expect(recipes.map(({ name }) => name)).toContain("@tailark-oss/mist-contact-1");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("ranks a verified image-free block before one with unknown media and drops known image media", () => {
      const block = (name: string, material?: CompositionRecipeItem["material"]): CompositionRecipeItem => ({
        name, title: "Contact", source: "community", itemType: "block", groups: ["contact"],
        ...(material ? { material } : {}),
      });
      const names = shortlistCompositionRecipes(
        [block("unknown-media"), block("with-photo", { media: "landscape" }), block("verified-text", { media: "none" })],
        { sectionNeeds: derive(lassePages), hasImages: false, excluded: new Set() }, prompt, 5,
      ).map(({ name }) => name);
      expect(names).toEqual(["verified-text", "unknown-media"]);
    });
  });

  it("keeps a modal recipe when an older composition has no concrete needs", async () => {
    const prompt = "Add a modal";
    const capabilities = inferCapabilities("Static site");
    const sectionNeeds = deriveCompositionRecipeNeeds({
      composition: { ...legacyComposition, sectionOrder: ["Main content"] },
      routes: [], capabilities, prompt, hasImages: false,
    });
    expect(sectionNeeds).toEqual([expect.objectContaining({ section: "dialog" })]);
    const recipes = await resolveShadcnUiRecipes({
      capabilities, prompt, composition: { sectionNeeds, hasImages: false, excluded: new Set() },
    });
    expect(recipes[0]).toMatchObject({ name: "dialog", selection: expect.objectContaining({ toolkit: true }) });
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

  it("uses media, long-title room, density and mobile fit before the hash", () => {
    const wide = gallery("landscape-gallery", {
      media: "landscape", textSpace: "short", density: "compact", mobile: "horizontal-scroll",
    });
    const portrait = gallery("portrait-gallery", {
      media: "portrait", textSpace: "long", density: "airy", mobile: "single-column",
    });
    for (const prompt of ["A florist", "An architect", "An art studio"]) {
      expect(shortlistCompositionRecipes([wide, portrait], request, prompt, 1)
        .map(({ name }) => name)).toEqual(["portrait-gallery"]);
    }
  });

  it("removes review embellishments and does not recommend an image gallery without assets", () => {
    const comparison = gallery("portfolio-gallery", { media: "portrait" });
    const reviews = {
      ...comparison, name: "reviews-gallery", description: "Photo gallery with star ratings and review totals",
    };
    expect(shortlistCompositionRecipes([reviews, comparison], {
      ...request, excluded: new Set(["testimonials-section"]),
    }, "Gallery", 2).map(({ name }) => name)).toEqual(["portfolio-gallery"]);
    expect(shortlistCompositionRecipes([comparison], { ...request, hasImages: false }, "Gallery", 2))
      .toEqual([]);
  });

  it("gives the model compact evidence and lets it abstain", () => {
    const candidates = shortlistCompositionRecipes([gallery("a-gallery", {
      media: "portrait", textSpace: "long", density: "airy", mobile: "single-column",
      previewUrl: "https://ui.shadcn.com/known-preview.png",
    })], request, "Gallery", 2);
    const prompt = renderUiRecipeGroups(candidates).flat().join("\n");
    expect(prompt).toContain("readUiRecipeSource");
    expect(prompt).toContain("Otherwise build the section directly");
    expect(prompt).toContain("Media: portrait");
    expect(prompt).toContain("mobile: single-column");
    expect(prompt).toContain("preview: https://ui.shadcn.com/known-preview.png");
    expect(prompt).not.toContain("```");
  });

  it("opens only candidate IDs that reached the prompt, once per build", async () => {
    const candidates = shortlistCompositionRecipes([
      {
        name: "@sajtmaskin/restaurant-menu-list", source: "community", itemType: "block",
        groups: ["menu"], material: { media: "none", mobile: "single-column" },
      },
      {
        name: "@sajtmaskin/restaurant-menu-tabs", source: "community", itemType: "block",
        groups: ["menu"], material: { media: "none" },
      },
    ], {
      sectionNeeds: [{ section: "Restaurant menu", visitorTask: "Find dishes", query: "Read a menu of dishes", media: "none" }],
      hasImages: false, excluded: new Set(),
    }, "Restaurant menu", 2);
    const source: GenerationSource = {
      id: "@sajtmaskin/restaurant-menu-list", kind: "ui-recipe", origin: "sajtmaskin",
      reason: "Composition shortlist", authority: "mönster", reachedPrompt: true,
    };
    const tools = getCompositionRecipeTools({ uiRecipes: candidates, sources: [source] }, { evalId: "menu-reference" });
    const options = { toolCallId: "test", messages: [] };
    const ids = ["@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs"];
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const result = await tools.readUiRecipeSource?.execute?.({ ids }, options);
      expect(result).toMatchObject({
        recipes: [
          { id: ids[0], status: "complete", files: [{ content: expect.stringContaining("export") }] },
          { id: ids[1], status: "unknown-candidate" },
        ],
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(debugLog).toHaveBeenCalledWith("engine", "Composition recipe source requested", {
        evalId: "menu-reference", recipes: [{ id: ids[0], status: "complete" }], unknownCandidateCount: 1,
      });
      expect(await tools.readUiRecipeSource?.execute?.({ ids }, options)).toEqual({ status: "limit-reached" });
      expect(getCompositionRecipeTools({ uiRecipes: candidates, sources: [] })).toEqual({});
    } finally {
      fetch.mockRestore();
    }
  });
});
