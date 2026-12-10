import { describe, expect, it } from "vitest";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { getScaffoldById, getScaffoldIds } from "./scaffolds/registry";
import {
  applyScaffoldDefaults,
  collectScaffoldRequiredPaths,
  extractExplicitNamedPages,
  hasExplicitAddRouteIntent,
  neutralizeExplicitPageNameLiterals,
} from "./route-plan/planning-helpers";
import {
  ABSOLUTE_MAX_ROUTES_PER_GENERATION,
  MAX_ROUTES_PER_GENERATION,
} from "./route-plan/route-plan-builder";
import {
  countsTowardPageCeiling,
  extractAppRoutePathsFromFilePaths,
  getRoutePlanDepth,
} from "./route-plan/path-utils";
import {
  buildRoutePlan,
  deduplicateLocaleAlternateRoutes,
  detectExplicitPageCount,
  findSupersededScaffoldRoutes,
  findMissingPlannedRoutes,
  parseRoutePlanFromUnknown,
} from "./route-plan";

describe("buildRoutePlan", () => {
  const websiteBase = {
    buildIntent: "website" as const,
    resolvedScaffold: null,
    brief: undefined as undefined,
  };

  it("uses the customer's one-page website order over expanded routes and a page-count hint", () => {
    const originalCustomerPrompt = "Create a one-page consultant website with hero, services, testimonials, pricing, FAQ, and contact form in Swedish";
    const result = buildRoutePlan({
      ...websiteBase,
      prompt: "Create a consultancy website with pricing, support and contact pages",
      originalCustomerPrompt,
      generationMode: "init",
      pageCountHint: 3,
      brief: { pages: [{ path: "/", name: "Start" }, { path: "/pricing" }, { path: "/contact" }, { path: "/support" }] },
      resolvedScaffold: getScaffoldById("landing-page") ?? null,
    });
    expect(detectExplicitPageCount(originalCustomerPrompt)).toBe(1);
    expect(result).toMatchObject({ siteType: "one-page", explicitPageCount: 1, routes: [{ path: "/", name: "Start", required: true }] });
    expect(result.reason).toContain("in-page anchor navigation");
    expect(parseRoutePlanFromUnknown(result as unknown as Record<string, unknown>)?.explicitPageCount).toBe(1);
    expect(detectExplicitPageCount("Do not create a one-page website. Add a dedicated pricing page.")).toBeNull();
  });

  it("keeps explicitly ordered companion pages and existing followup routes", () => {
    const project = "Create a one-page consultant website plus a separate contact page";
    const initial = buildRoutePlan({
      ...websiteBase, prompt: "Create a consultancy website", originalCustomerPrompt: project, generationMode: "init",
    });
    expect(initial.routes.map(({ path }) => path)).toContain("/contact");
    expect(initial.explicitPageCount).toBeUndefined();

    const explicitRoute = buildRoutePlan({
      ...websiteBase,
      prompt: "Create a consultancy website",
      originalCustomerPrompt: "Create a one-page website and add a legal route at /legal.",
      generationMode: "init",
    });
    expect(explicitRoute.routes.map(({ path }) => path)).toContain("/legal");
    expect(explicitRoute.explicitPageCount).toBeUndefined();
    const extraPath = buildRoutePlan({ ...websiteBase, prompt: "En ensideswebbplats plus /privacy" });
    expect(extraPath.routes.map(({ path }) => path)).toContain("/privacy");
    expect(detectExplicitPageCount("Skapa en ensideswebbplats för konsulter.")).toBe(1);

    const followup = buildRoutePlan({
      ...websiteBase,
      prompt: "Use a one-page layout for the homepage",
      generationMode: "followUp",
      existingRoutePaths: ["/", "/support"],
    });
    expect(followup.routes.map(({ path }) => path)).toEqual(["/", "/support"]);
  });

  it.each([
    ["Add a page about our company", "website", "/about"],
    ["Create a new page about our company story", "website", "/about"],
    ["Lägg till en sida om oss", "website", "/om"],
    ["Add a page about account settings", "app", "/settings"],
    ["Add a page about owls", "website", "/owls"],
    ["Add a page about product photography", "website", "/product-photography"],
    ["Add a Q&A page about billing", "website", "/pricing"],
    ["Polish the header and add a Q&A page about billing", "website", "/pricing"],
    ["Polish the header. Add a Q&A page about billing", "website", "/pricing"],
    ["Add a research & development page about owls", "website", "/owls"],
    ["Add a research and development page about owls", "website", "/owls"],
    ["Add a .NET page about dependency injection", "website", "/dependency-injection"],
    ["Add a U.S. travel page about visas", "website", "/visas"],
    ["Add a Dr. Who page about time travel", "website", "/time-travel"],
    ["Lägg till en sida om björnungar", "website", "/bjornungar"],
  ] as const)("keeps the separate page request %s in a follow-up", (prompt, buildIntent, path) => {
    const plan = buildRoutePlan({
      ...websiteBase, prompt, buildIntent, generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toContain(path);
    expect(plan.routes.map((route) => route.path)).toContain("/");
    if (path !== "/about") expect(plan.routes.map((route) => route.path)).not.toContain("/about");
  });

  it("maps Swedish om oss to /om", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Vi behöver en tydlig sida om oss för byrån.",
    });
    expect(plan.routes.some((r) => r.path === "/om" && r.name === "Om oss")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/about")).toBe(false);
  });

  it("keeps an initial content subject on the root route", () => {
    const plan = buildRoutePlan({ ...websiteBase, prompt: "Create a page about our company", generationMode: "init" });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Add a page about owls and a page about bears",
    "Add a page about owls, and a page about bears",
    "Add a page about owls, a page about bears",
    "Add a page about owls with photos and a page about bears",
    "Add a page about owls with photos, and a page about bears",
  ])("keeps multiple separately requested topic pages as content routes for %s", (prompt) => {
    const plan = buildRoutePlan({
      ...websiteBase, prompt, generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/", "/owls", "/bears"]);
  });

  it.each([
    ["Polish the page about owls and add a page about bears", "/bears"],
    ["Add photos and polish the page about owls and add a page about bears", "/bears"],
    ["Add a page about bears and polish the page about owls", "/bears"],
    ["Add a page about bears, then polish the page about owls", "/bears"],
    ["Add a page about bears with photos, then edit the header and a page about owls", "/bears"],
    ["Putsa en sida om ugglor och lägg till en sida om björnar", "/bjornar"],
  ])("only adds subjects in an addition clause for %s", (prompt, addedPath) => {
    const plan = buildRoutePlan({
      ...websiteBase, prompt, generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/", addedPath]);
  });

  it.each(["and", "then", "plus", "&", "+"])("ends an addition list before %s edit", (connector) => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Add a page about bears with photos ${connector} edit the header and a page about owls`,
      generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/", "/bears"]);
  });

  it.each(["och", "samt", "sedan"])("ends an addition list before %s uppdatera", (connector) => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Lägg till en sida om björnar med foton ${connector} uppdatera sidhuvudet och en sida om ugglor`,
      generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/", "/bjornar"]);
  });

  it("keeps existing routes for a follow-up copy edit about a company page", () => {
    const plan = buildRoutePlan({
      ...websiteBase, prompt: "Polish the page about our company", generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Add photos. Keep the page about owls unchanged",
    "Add photos; Keep the page about owls unchanged",
    "Add photos\nKeep the page about owls unchanged",
    "Add photos etc. Keep the page about owls unchanged",
    "Add photos etc. Leave the page about owls unchanged",
    "Lägg till foton etc. Behåll en sida om ugglor oförändrad",
  ])("does not carry addition intent into another sentence for %s", (prompt) => {
    const plan = buildRoutePlan({
      ...websiteBase, prompt, generationMode: "followUp", existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it("maps English about/company to /about", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Add an about page and our company story.",
    });
    expect(plan.routes.some((r) => r.path === "/about" && r.name === "About")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/om")).toBe(false);
  });

  it("does not add /services for a simple one-page bakery prompt", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "En enkelsidig landningssida för ett bageri i Majorna, Göteborg.",
    });
    expect(plan.routes.some((r) => r.path === "/services")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/team")).toBe(false);
    expect(plan.siteType).toBe("one-page");
  });

  it("adds /services when the prompt explicitly says services page", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg en sajt med en services page där vi listar allt vi erbjuder.",
    });
    expect(plan.routes.some((r) => r.path === "/services")).toBe(true);
  });

  it("does not add /blog for incidental use of 'post' or 'article'", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Vi ska posta information om vårt bageri online.",
    });
    expect(plan.routes.some((r) => r.path === "/blog")).toBe(false);
  });

  it("adds /blog when the prompt explicitly says blog", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Sajten behöver en blogg där vi delar recept.",
    });
    expect(plan.routes.some((r) => r.path === "/blog")).toBe(true);
  });

  it("maps booking intent to /booking instead of /contact", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Skapa en bokningssida för reservationer och tider.",
    });
    expect(plan.routes.some((r) => r.path === "/booking")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(false);
  });

  it("normalizes colon-style dynamic brief paths into App Router segment syntax", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { path: "/produkt/:slug", name: "Produkt", purpose: "Produktdetalj" },
        ],
      },
    });
    expect(plan.routes.some((r) => r.path === "/produkt/[slug]")).toBe(true);
  });

  it("uses brief-based routes when brief has pages", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "En sajt med massa grejer.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
        ],
      },
    });
    expect(plan.provenance.primarySource).toBe("brief");
    expect(plan.provenance.sources).toEqual(["brief"]);
    expect(plan.routes).toHaveLength(1);
    expect(plan.routes[0].path).toBe("/");
  });

  it("infers route paths from brief page names when path is missing", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { name: "Home", purpose: "Start" },
          { name: "About Us", purpose: "Om oss" },
          { name: "Contact", purpose: "Kontakt" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/about-us", "/contact"]);
    expect(plan.provenance.primarySource).toBe("brief");
  });

  it("falls back to root for brief page without path and name", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { purpose: "Hemsida" },
        ],
      },
    });
    expect(plan.routes).toHaveLength(1);
    expect(plan.routes[0]?.path).toBe("/");
  });

  it("marks route plan source as prompt when scaffold defaults do not add routes", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "En enkelsidig landningssida för ett bageri.",
      resolvedScaffold: getScaffoldById("landing-page"),
    });
    expect(plan.provenance.primarySource).toBe("prompt");
    expect(plan.provenance.sources).toEqual(["prompt"]);
  });

  it("marks route plan source as scaffold when scaffold defaults add routes", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "En enkelsidig landningssida för ett bageri.",
      resolvedScaffold: blogScaffold,
    });
    expect(plan.provenance.primarySource).toBe("scaffold");
    expect(plan.provenance.sources).toEqual(["prompt", "scaffold"]);
    expect(plan.routes.some((r) => r.path === "/blog")).toBe(true);
  });

  it("does not plan /cart from ecommerce scaffold defaults at init", () => {
    const ecommerceScaffold = getScaffoldById("ecommerce");
    expect(ecommerceScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg en webbutik med produkter.",
      resolvedScaffold: ecommerceScaffold,
    });
    expect(plan.routes.some((r) => r.path === "/products")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/cart")).toBe(false);
  });

  it("still plans an explicitly requested ecommerce /om page without a baseline stub", () => {
    const ecommerce = getScaffoldById("ecommerce")!;
    const init = buildRoutePlan({
      ...websiteBase, resolvedScaffold: ecommerce,
      prompt: "Skapa en webbshop med en separat sida om oss på /om.",
    });
    expect(init.routes.some((route) => route.path === "/om")).toBe(true);
    const followUp = buildRoutePlan({
      ...websiteBase, resolvedScaffold: ecommerce,
      prompt: "Lägg till en separat sida om oss på /om.",
      generationMode: "followUp", existingRoutePaths: ["/", "/products"],
    });
    expect(followUp.routes.map((route) => route.path)).toEqual(expect.arrayContaining(["/", "/products", "/om"]));
  });

  it("follow-up keeps existing routes and does not add scaffold defaults by default", () => {
    const ecommerceScaffold = getScaffoldById("ecommerce");
    expect(ecommerceScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Byt hero-text och uppdatera färgerna.",
      resolvedScaffold: ecommerceScaffold,
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/om"]);
    expect(plan.routes.some((r) => r.path === "/products")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/cart")).toBe(false);
    expect(plan.reason).toContain("Follow-up mode preserves existing App Router routes");
  });

  it("follow-up does not add routes from incidental keyword matches without explicit add intent", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Ändra contact text i footern och uppdatera färgerna.",
      resolvedScaffold: getScaffoldById("landing-page"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/om"]);
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(false);
  });

  it("follow-up can still add explicitly requested new routes", () => {
    const ecommerceScaffold = getScaffoldById("ecommerce");
    expect(ecommerceScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Lägg till en tydlig contact-sida.",
      resolvedScaffold: ecommerceScaffold,
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om"],
    });
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/products")).toBe(false);
  });

  it("maps Swedish bilder/galleri keywords to /bilder with unicode word boundaries", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Vi behöver en bilder-sida och ett galleri för foton.",
    });
    expect(plan.routes.some((r) => r.path === "/bilder")).toBe(true);
  });

  it("maps English gallery/images keywords to /gallery", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Add a gallery page for product images.",
    });
    expect(plan.routes.some((r) => r.path === "/gallery")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/bilder")).toBe(false);
  });

  it("explicit page name wins over focus-point PORTFOLIO text (no /work)", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: [
        'Skapa en ny sida som ska heta "Bilder".',
        "",
        "Användarens markerade fokuspunkter i preview:",
        "- Punkt 1: x=12.0%, y=8.0%",
        "  - Träff-text: PORTFOLIO",
        "  - href: #portfolio",
      ].join("\n"),
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((r) => r.path === "/bilder")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/work")).toBe(false);
  });

  it('extracts "en ny sida som ska heta Bilder" as /bilder', () => {
    const named = extractExplicitNamedPages('Skapa en ny sida som ska heta "Bilder".');
    expect(named).toEqual([{ name: "Bilder", path: "/bilder" }]);
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: 'en ny sida som ska heta "Bilder"',
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((r) => r.path === "/bilder")).toBe(true);
  });

  it.each([
    ["Lägg till en ny sida som heter Våra hundar och länka den i menyn", "Våra hundar", "/vara-hundar"],
    ['Skapa en sida kallad "Galleri"', "Galleri", "/galleri"],
    ["Gör en ny sida döpt till Recensioner", "Recensioner", "/recensioner"],
    ["Jag vill ha en ny sida som heter Event, tack", "Event", "/event"],
    ["Kan du lägga till en sida som heter Kampanjer", "Kampanjer", "/kampanjer"],
    ["Skulle du kunna bygga en sida kallad Butik", "Butik", "/butik"],
    ["Vill du göra en ny sida döpt till Nyheter", "Nyheter", "/nyheter"],
  ])("extracts the Swedish named-page phrasing %s", (prompt, name, path) => {
    expect(extractExplicitNamedPages(prompt)).toEqual([{ name, path }]);
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt,
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((r) => r.path === path)).toBe(true);
  });

  it("does not plan a route when the phrasing points at an existing page or describes form fields", () => {
    for (const prompt of [
      "Ändra texten på sidan som heter Om oss",
      "Byt bild på sidan kallad Tjänster",
      "Lägg till en sida med namnet och e-post för medlemmar",
      "Skapa en inloggningssida med fält för användarnamn och lösenord",
    ]) {
      expect(extractExplicitNamedPages(prompt)).toEqual([]);
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt,
        generationMode: "followUp",
        existingRoutePaths: ["/"],
      });
      expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    }
  });

  it("does not treat copy-edit ska heta as a new page", () => {
    for (const prompt of [
      'Rubriken ska heta "Välkommen"',
      'Knappen ska heta "Skicka"',
    ]) {
      expect(extractExplicitNamedPages(prompt)).toEqual([]);
      expect(hasExplicitAddRouteIntent(prompt)).toBe(false);
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt,
        generationMode: "followUp",
        existingRoutePaths: ["/"],
      });
      expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
      expect(plan.routes.some((r) => r.path === "/valkommen")).toBe(false);
      expect(plan.routes.some((r) => r.path === "/skicka")).toBe(false);
    }
  });

  it("does not treat incidental English page called phrasing as a new page", () => {
    const prompt = "Fix the login page called from the navbar";
    expect(extractExplicitNamedPages(prompt)).toEqual([]);
    expect(hasExplicitAddRouteIntent(prompt)).toBe(false);
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt,
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes.some((r) => r.path === "/from")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/login")).toBe(false);
  });

  it("extracts English create/new page called|named intents", () => {
    expect(extractExplicitNamedPages('create a page named "Gallery"')).toEqual([
      { name: "Gallery", path: "/gallery" },
    ]);
    expect(extractExplicitNamedPages('new page called "Images"')).toEqual([
      { name: "Images", path: "/images" },
    ]);
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: 'create a page named "Gallery"',
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((r) => r.path === "/gallery")).toBe(true);
  });

  it("neutralizeExplicitPageNameLiterals does not strip short names inside other words", () => {
    const out = neutralizeExplicitPageNameLiterals(
      'Skapa en sida som ska heta "Art". This is part of our contact page.',
      ["Art"],
    );
    expect(out).toContain("part");
    expect(out).toMatch(/contact/i);
    expect(out).not.toMatch(/(?<![\p{L}\p{N}_])Art(?![\p{L}\p{N}_])/u);
  });

  it("explicit short page name Art does not break unrelated keyword routes", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt:
        'Skapa en ny sida som ska heta "Art". Add a contact page as part of the site.',
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((r) => r.path === "/art")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(true);
  });

  it("merges brief routes with prompt-requested additions instead of early returning brief only", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Lägg till en tydlig blog-sida.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
        ],
      },
      resolvedScaffold: getScaffoldById("landing-page"),
    });
    expect(plan.routes.some((r) => r.path === "/om")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/blog")).toBe(true);
    expect(plan.provenance.sources).toEqual(["brief", "prompt"]);
  });

  it("follow-up can remove an existing route when prompt explicitly removes route path", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Ta bort /om route och uppdatera bara startsidan.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om", "/pricing"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/pricing"]);
    expect(plan.reason).toContain("route-removal intent");
  });

  // BUG-SWARM rank 6: the path-mention removal branch ran before the route/page
  // context gate, so "remove <content> on /path" deleted the whole page.
  it("does NOT remove a route when the removal targets content ON that page (Swedish preposition)", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Ta bort den gröna knappen på /priser.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/priser", "/om"],
    });
    expect(plan.routes.some((r) => r.path === "/priser")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/om")).toBe(true);
  });

  it("does NOT remove a route for English 'remove X from /path' content edits", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Remove the hero image from /about and tighten the spacing.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/about", "/pricing"],
    });
    expect(plan.routes.some((r) => r.path === "/about")).toBe(true);
  });

  it("still removes a route for a terse verb-adjacent path removal (no page word needed)", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Ta bort /om.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om", "/pricing"],
    });
    expect(plan.routes.some((r) => r.path === "/om")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/pricing")).toBe(true);
  });

  it("follow-up can remove an existing route when prompt explicitly removes page by name", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Ta bort kontaktsidan och behåll resten oförändrat.",
      resolvedScaffold: getScaffoldById("landing-page"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/contact", "/om"],
    });
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/om")).toBe(true);
  });

  it("does not treat generic 'utan' phrasing as route removal intent", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Gor startsidan utan bokningskansla men behall kontaktsidan.",
      resolvedScaffold: getScaffoldById("landing-page"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/contact", "/om"],
    });
    expect(plan.routes.some((r) => r.path === "/contact")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/om")).toBe(true);
  });

  it("dedupes /blog↔/blogg when brief has /blogg and blog scaffold adds /blog (sv default)", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "En personlig blogg om kaffe och böcker.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/blogg", name: "Blogg", purpose: "Inlägg om vardagsro" },
        ],
      },
      resolvedScaffold: blogScaffold,
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toContain("/blogg");
    expect(paths).not.toContain("/blog");
  });

  it("dedupes /blog↔/blogg when prompt-pattern-added /blog meets brief /blogg", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Vi behöver en blog-sida för nyheter.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/blogg", name: "Blogg", purpose: "Nyheter" },
        ],
      },
      resolvedScaffold: null,
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toContain("/blogg");
    expect(paths).not.toContain("/blog");
  });

  it("keeps /blog when locale is explicitly en even with /blogg present", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "We need a blog page.",
      brief: {
        pages: [
          { path: "/", name: "Home", purpose: "Landing" },
          { path: "/blogg", name: "Blogg", purpose: "Posts" },
        ],
      },
      resolvedScaffold: null,
      locale: "en",
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toContain("/blog");
    expect(paths).not.toContain("/blogg");
  });

  it("preserves required=true from dropped variant onto kept locale alternate", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Personlig blogg.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/blogg", name: "Blogg", purpose: "Inlägg" },
        ],
      },
      resolvedScaffold: blogScaffold,
    });
    const bloggRoute = plan.routes.find((r) => r.path === "/blogg");
    expect(bloggRoute?.required).toBe(true);
  });

  describe("init-only scaffold equivalent authoritative paths", () => {
    it("canonicalizes the sole /artiklar brief route to blog /blog and preserves brief semantics", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Bygg enligt briefen.",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Kuraterade teknikartiklar" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/blog")).toEqual({
        path: "/blog",
        name: "Artiklar",
        intent: "Route purpose: Kuraterade teknikartiklar",
        required: true,
      });
    });

    it("canonicalizes the English /articles equivalent", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Build from the brief.",
        resolvedScaffold: getScaffoldById("blog"),
        locale: "en",
        brief: {
          pages: [
            { path: "/", name: "Home", purpose: "Entry" },
            { path: "/articles", name: "Articles", purpose: "Editorial archive" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/blog")?.intent).toBe(
        "Route purpose: Editorial archive",
      );
    });

    it("canonicalizes a sole prompt-named /artiklar route before blog defaults", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Sidor: Hem, Artiklar",
        resolvedScaffold: getScaffoldById("blog"),
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/blog")).toEqual({
        path: "/blog",
        name: "Artiklar",
        intent: "Implement the explicitly requested Artiklar page.",
        required: true,
      });
      expect(plan.provenance).toEqual({ primarySource: "prompt", sources: ["prompt"] });
    });

    it("canonicalizes the same sole alias across prompt and brief while preserving brief metadata", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Sidor: Hem, Artiklar",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Kunskapsbank", purpose: "Fördjupande guider" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/blog")).toEqual({
        path: "/blog",
        name: "Kunskapsbank",
        intent: "Route purpose: Fördjupande guider",
        required: true,
      });
      expect(plan.provenance).toEqual({
        primarySource: "brief",
        sources: ["brief", "prompt"],
      });
    });

    it("preserves canonical and alias coexistence when they come from prompt and brief", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Sidor: Hem, Blog",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Kunskapsbank" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/artiklar", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/artiklar")?.intent).toBe(
        "Route purpose: Kunskapsbank",
      );
      expect(plan.routes.find((route) => route.path === "/blog")?.intent).toBe(
        "Implement the explicitly requested Blog page.",
      );
    });

    it("preserves two distinct aliases when prompt and brief request one each", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Pages: Home, Articles",
        locale: "en",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Home", purpose: "Entry" },
            { path: "/artiklar", name: "Artiklar", purpose: "Swedish archive" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual([
        "/",
        "/artiklar",
        "/articles",
        "/blog",
      ]);
    });

    it("treats repeated normalization-equivalent aliases as one requested family path", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Bygg enligt briefen.",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Kunskapsbank" },
            { path: "/artiklar/", name: "Artiklar igen", purpose: "Dubblett" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
      expect(plan.routes.find((route) => route.path === "/blog")?.intent).toBe(
        "Route purpose: Kunskapsbank",
      );
    });

    it.each([null, getScaffoldById("landing-page")])(
      "does not rewrite /artiklar without the owning blog scaffold",
      (resolvedScaffold) => {
        const plan = buildRoutePlan({
          ...websiteBase,
          prompt: "Bygg enligt briefen.",
          resolvedScaffold,
          brief: {
            pages: [
              { path: "/", name: "Hem", purpose: "Startsida" },
              { path: "/artiklar", name: "Artiklar", purpose: "Arkiv" },
            ],
          },
        });

        expect(plan.routes.map((route) => route.path)).toContain("/artiklar");
        expect(plan.routes.map((route) => route.path)).not.toContain("/blog");
      },
    );

    it("does not rewrite frozen follow-up routes or add the scaffold canonical route", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Förfina artikelarkivet utan att ändra sidor.",
        resolvedScaffold: getScaffoldById("blog"),
        generationMode: "followUp",
        existingRoutePaths: ["/", "/artiklar"],
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Arkiv" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/artiklar"]);
    });

    it("preserves explicit canonical-and-alias coexistence from the same authoritative brief", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Bygg båda de uttryckligen listade arkiven.",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/blog", name: "Blogg", purpose: "Nyhetsarkiv" },
            { path: "/artiklar", name: "Artiklar", purpose: "Kunskapsbank" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog", "/artiklar"]);
      expect(plan.routes.find((route) => route.path === "/blog")?.intent).toBe(
        "Route purpose: Nyhetsarkiv",
      );
      expect(plan.routes.find((route) => route.path === "/artiklar")?.intent).toBe(
        "Route purpose: Kunskapsbank",
      );
    });

    it("preserves two distinct equivalent aliases as explicit coexistence", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Bygg båda de uttryckligen listade arkiven.",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Svenskt arkiv" },
            { path: "/articles", name: "Articles", purpose: "English archive" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual([
        "/",
        "/artiklar",
        "/articles",
        "/blog",
      ]);
    });

    it("keeps the explicit page cap unchanged after canonicalization", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Två sidor.",
        pageCountHint: 2,
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/artiklar", name: "Artiklar", purpose: "Arkiv" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blog"]);
    });

    it("leaves the existing /blog↔/blogg locale behavior unchanged", () => {
      const plan = buildRoutePlan({
        ...websiteBase,
        prompt: "Bygg enligt briefen.",
        resolvedScaffold: getScaffoldById("blog"),
        brief: {
          pages: [
            { path: "/", name: "Hem", purpose: "Startsida" },
            { path: "/blogg", name: "Blogg", purpose: "Svenskt arkiv" },
          ],
        },
      });

      expect(plan.routes.map((route) => route.path)).toEqual(["/", "/blogg"]);
    });
  });

  it("parseRoutePlanFromUnknown accepts legacy JSON with source only", () => {
    const parsed = parseRoutePlanFromUnknown({
      source: "brief",
      siteType: "one-page",
      reason: "legacy",
      routes: [{ path: "/", name: "Hem", intent: "Home", required: true }],
    });
    expect(parsed?.provenance.primarySource).toBe("brief");
    expect(parsed?.provenance.sources).toEqual(["brief"]);
  });

  it("parseRoutePlanFromUnknown keeps legacy routes even when intent is missing", () => {
    const parsed = parseRoutePlanFromUnknown({
      source: "prompt",
      siteType: "brochure",
      reason: "legacy-missing-intent",
      routes: [{ path: "/contact", name: "Contact", required: true }],
    });
    expect(parsed?.routes).toEqual([
      {
        path: "/contact",
        name: "Contact",
        intent: "Implement the Contact route as planned.",
        required: true,
      },
    ]);
  });
});

describe("buildRoutePlan app auth mappings", () => {
  const appBase = {
    buildIntent: "app" as const,
    resolvedScaffold: null,
    brief: undefined as undefined,
  };

  it("adds /signup for signup/register prompts", () => {
    const plan = buildRoutePlan({
      ...appBase,
      prompt: "Lägg till signup och registrering i appen.",
    });
    expect(plan.routes.some((r) => r.path === "/signup")).toBe(true);
  });

  it("adds /forgot-password for password reset prompts", () => {
    const plan = buildRoutePlan({
      ...appBase,
      prompt: "Vi behöver forgot password och återställ lösenord.",
    });
    expect(plan.routes.some((r) => r.path === "/forgot-password")).toBe(true);
  });
});

describe("findMissingPlannedRoutes", () => {
  it("does not warn when a dynamic route covers the planned static parent path", () => {
    const routePlan = {
      provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
      siteType: "brochure" as const,
      reason: "test",
      routes: [
        { path: "/blog", name: "Blog", intent: "Blog archive", required: true },
      ],
    };

    const missing = findMissingPlannedRoutes(routePlan, ["/blog/[slug]"]);
    expect(missing).toEqual([]);
  });

  it("keeps warning when planned route is truly missing", () => {
    const routePlan = {
      provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
      siteType: "brochure" as const,
      reason: "test",
      routes: [
        { path: "/pricing", name: "Pricing", intent: "Pricing details", required: true },
      ],
    };

    const missing = findMissingPlannedRoutes(routePlan, ["/blog/[slug]"]);
    expect(missing.map((route) => route.path)).toEqual(["/pricing"]);
  });
});

describe("buildRoutePlan — dashboard scaffold with app intent", () => {
  it("respects the destinations in a workspace brief and keeps explicitly requested reporting", () => {
    const input = {
      buildIntent: "app" as const, resolvedScaffold: getScaffoldById("dashboard"),
      brief: { pages: [{ path: "/", name: "Arbetsyta" }, { path: "/utgavor", name: "Utgåvor" }] },
    };
    const plan = buildRoutePlan({ ...input, prompt: "Bygg redaktionens arbetsyta för utgåvor." });
    expect(plan.routes.map(r => r.path)).toEqual(["/", "/utgavor"]);
    const reports = buildRoutePlan({ ...input, prompt: "Bygg redaktionens arbetsyta med analytics." });
    expect(reports.routes.map(r => r.path)).toContain("/analytics");
  });
  it("produces app-shell siteType and Dashboard root for dashboard scaffold + app intent", () => {
    const dashboardScaffold = getScaffoldById("dashboard");
    expect(dashboardScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "En dashboard för att granska grafer och aktier med logga in och mörkt tema",
      buildIntent: "app",
      resolvedScaffold: dashboardScaffold,
    });
    expect(plan.siteType).toBe("app-shell");
    expect(plan.routes[0]?.name).toBe("Dashboard");
    expect(plan.routes.some((r) => r.path === "/login")).toBe(true);
  });

  it("does not produce website-style brochure routes for dashboard scaffold + app intent", () => {
    const dashboardScaffold = getScaffoldById("dashboard");
    expect(dashboardScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Bygg en säkerhets-dashboard med grafer",
      buildIntent: "app",
      resolvedScaffold: dashboardScaffold,
    });
    expect(plan.routes.every((r) => r.name !== "Home")).toBe(true);
    const websiteOnlyPaths = ["/about", "/om", "/services", "/testimonials", "/contact"];
    for (const path of websiteOnlyPaths) {
      expect(plan.routes.some((r) => r.path === path)).toBe(false);
    }
  });

  it("adds /settings scaffold default for dashboard + app intent", () => {
    const dashboardScaffold = getScaffoldById("dashboard");
    expect(dashboardScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Instrumentpanel med statistik",
      buildIntent: "app",
      resolvedScaffold: dashboardScaffold,
    });
    expect(plan.routes.some((r) => r.path === "/settings")).toBe(true);
  });

  it("adds /analytics scaffold default for dashboard + app intent", () => {
    const dashboardScaffold = getScaffoldById("dashboard");
    expect(dashboardScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Dashboard-app för besöksdata",
      buildIntent: "app",
      resolvedScaffold: dashboardScaffold,
    });
    expect(plan.routes.some((r) => r.path === "/analytics")).toBe(true);
  });

  it("maps analytics keyword to /analytics instead of /reports for app intent", () => {
    const plan = buildRoutePlan({
      prompt: "App med analytics och statistik",
      buildIntent: "app",
      resolvedScaffold: null,
    });
    expect(plan.routes.some((r) => r.path === "/analytics")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/reports")).toBe(false);
  });
});

describe("deduplicateLocaleAlternateRoutes", () => {
  it("route-plan deduplicates /contact + /kontakt", () => {
    expect(
      deduplicateLocaleAlternateRoutes(["/", "/contact", "/kontakt", "/meny"], "sv"),
    ).toEqual(["/", "/kontakt", "/meny"]);
  });

  it("keeps the English variant when locale is en", () => {
    expect(
      deduplicateLocaleAlternateRoutes(["/", "/contact", "/kontakt", "/meny"], "en"),
    ).toEqual(["/", "/contact", "/meny"]);
  });

  it("dedupes /about ↔ /om and /services ↔ /tjanster pairs", () => {
    expect(
      deduplicateLocaleAlternateRoutes(
        ["/", "/about", "/om", "/services", "/tjanster"],
        "sv",
      ),
    ).toEqual(["/", "/om", "/tjanster"]);
  });

  it("dedupes /blog ↔ /blogg", () => {
    expect(
      deduplicateLocaleAlternateRoutes(["/", "/blog", "/blogg"], "sv"),
    ).toEqual(["/", "/blogg"]);
    expect(
      deduplicateLocaleAlternateRoutes(["/", "/blog", "/blogg"], "en"),
    ).toEqual(["/", "/blog"]);
  });

  it("leaves routes alone when only one variant is present", () => {
    expect(deduplicateLocaleAlternateRoutes(["/", "/kontakt"], "sv")).toEqual([
      "/",
      "/kontakt",
    ]);
    expect(deduplicateLocaleAlternateRoutes(["/", "/about"], "en")).toEqual([
      "/",
      "/about",
    ]);
  });

  it("normalizes input paths and removes duplicates", () => {
    expect(
      deduplicateLocaleAlternateRoutes(["/", "/contact/", "/kontakt"], "sv"),
    ).toEqual(["/", "/kontakt"]);
  });
});

// Regression: the blog scaffold ships `/blog`, the Swedish plan settles on
// `/blogg`, and the model emits `app/blogg/**`. Both used to survive into the
// finished project, leaving `/blog` and `/blog/[slug]` with nothing linking to
// them (2026-07-31 — the user saw six pages, three unreachable).
describe("findSupersededScaffoldRoutes", () => {
  it("supersedes the scaffold's /blog when the model emitted /blogg", () => {
    expect(
      findSupersededScaffoldRoutes(["/", "/blogg", "/blogg/[slug]"], ["/", "/blog"]),
    ).toEqual(["/blog"]);
  });

  it("supersedes every alternate the model replaced, not just the first", () => {
    expect(
      findSupersededScaffoldRoutes(["/", "/om", "/blogg"], ["/", "/about", "/blog"]),
    ).toEqual(["/about", "/blog"]);
  });

  it("supersedes nothing when the model kept the scaffold's own route", () => {
    expect(
      findSupersededScaffoldRoutes(["/", "/blog", "/blog/[slug]"], ["/", "/blog"]),
    ).toEqual([]);
  });

  it("never supersedes when the model deliberately emitted both variants", () => {
    expect(findSupersededScaffoldRoutes(["/", "/blog", "/blogg"], ["/", "/blog"])).toEqual(
      [],
    );
  });

  // The mirror case. A locale-parameterised version defaulting to `sv` reported
  // nothing here, so an English build silently kept the orphaned Swedish page.
  it("supersedes a Swedish scaffold route when the model emitted the English one", () => {
    expect(findSupersededScaffoldRoutes(["/", "/contact"], ["/", "/kontakt"])).toEqual([
      "/kontakt",
    ]);
  });

  it("supersedes nothing when the scaffold does not ship the alternate", () => {
    expect(findSupersededScaffoldRoutes(["/", "/blogg"], ["/", "/meny"])).toEqual([]);
  });

  it("returns nothing for a project with no locale-alternate routes", () => {
    expect(findSupersededScaffoldRoutes(["/", "/meny", "/galleri"], ["/", "/meny"])).toEqual(
      [],
    );
  });
});

describe("detectExplicitPageCount", () => {
  const TVSPEL_BLOG_ONE_PAGE_PROMPT =
    "En hemsida om tvspel. Jag vill ha en sajt som är en blogg. Bloggen ska bara finnas på den enda sida som faktist min sajt ska bestå av";

  it("detects Swedish page count", () => {
    expect(detectExplicitPageCount("Jag vill ha 3 sidor")).toBe(3);
    expect(detectExplicitPageCount("5 sidor med bra design")).toBe(5);
    expect(detectExplicitPageCount("en sida om kakor")).toBeNull();
  });

  it("detects English page count", () => {
    expect(detectExplicitPageCount("I want 4 pages")).toBe(4);
    expect(detectExplicitPageCount("create a 2 page site")).toBe(2);
  });

  it("rejects unreasonable counts", () => {
    expect(detectExplicitPageCount("jag vill ha 0 sidor")).toBeNull();
    expect(detectExplicitPageCount("50 pages of nonsense")).toBeNull();
  });

  it.each([
    ["2 sidor", 2],
    ["5 pages", 5],
  ] as const)("still detects digit counts: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it.each([
    ["två sidor", 2],
    ["tre sidor", 3],
    ["fyra sidor", 4],
    ["fem sidor", 5],
    ["sex sidor", 6],
    ["sju sidor", 7],
    ["åtta sidor", 8],
    ["nio sidor", 9],
    ["tio sidor", 10],
    ["two pages", 2],
    ["three pages", 3],
    ["four pages", 4],
    ["five pages", 5],
    ["six pages", 6],
    ["seven pages", 7],
    ["eight pages", 8],
    ["nine pages", 9],
    ["ten pages", 10],
    ["two routes", 2],
    ["tre vyer", 3],
  ] as const)("detects plural number words: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it.each([
    ["bara en sida", 1],
    ["endast en sida", 1],
    ["en enda sida", 1],
    ["skapa en enda sida", 1],
    ["den enda sida som sajten består av", 1],
    ["enbart en sida", 1],
    ["en (1) sida", 1],
    ["max en sida", 1],
    ["högst en sida", 1],
    ["bara på en sida", 1],
    ["allt på en sida", 1],
    ["en sida totalt", 1],
    ["only one page", 1],
    ["just one page", 1],
    ["a single page", 1],
    ["single-page", 1],
    ["one page only", 1],
    ["just on one page", 1],
    ["all on one page", 1],
    ["only on one page", 1],
    ["Put everything only on one page", 1],
    ["Lägg allt bara på en sida", 1],
  ] as const)("detects restrictive one-page phrasing: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it("detects the production tvspel-blog prompt as a one-page cap", () => {
    expect(detectExplicitPageCount(TVSPEL_BLOG_ONE_PAGE_PROMPT)).toBe(1);
  });

  it("plans exactly the root route for the production tvspel-blog prompt", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: TVSPEL_BLOG_ONE_PAGE_PROMPT,
      buildIntent: "website",
      resolvedScaffold: blogScaffold,
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes).toHaveLength(1);
    expect(detectExplicitPageCount(TVSPEL_BLOG_ONE_PAGE_PROMPT)).toBe(1);
  });

  // Prod-körningen hade en brief (brief_influenced_selection = true).
  // buildRoutesFromBrief sätter required:true på brief.pages[], så utan brief
  // i testet täcks inte den konfiguration som faktiskt levererade tre sidor.
  it("plans only the root route for the tvspel-blog prompt even when the brief lists a blog page", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: TVSPEL_BLOG_ONE_PAGE_PROMPT,
      buildIntent: "website",
      resolvedScaffold: blogScaffold,
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Startsida med bloggflöde" },
          { path: "/blog", name: "Blogg", purpose: "Inläggslista" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes).toHaveLength(1);
  });

  it.each([
    ["Only one page; the one page should have a footer", 1],
    ["Bara en sida; den enda sidan ska ha en footer", 1],
    ["Only one page, a landing page for the product", 1],
    ["Only one page; it should be a landing page", 1],
    ["Only one page; it should serve as a landing page", 1],
    ["Only one page; it must serve as a landing page", 1],
    ["Only one page; it needs to be a landing page", 1],
    ["Only one page; make it a landing page", 1],
    ["Only one page; turn it into a landing page", 1],
    ["Only one page; it is meant to be a landing page", 1],
    ["Only one page, and on the one page include pricing", 1],
    ["Bara en sida, och på den enda sidan ska priser finnas", 1],
  ] as const)("keeps the one-page cap across anaphora/apposition: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it("plans only the root route when the same page is restated anaphorically", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Only one page; the one page should have a footer",
      buildIntent: "website",
      resolvedScaffold: blogScaffold,
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes).toHaveLength(1);
  });

  it("plans only the root route when a comma names the same page in apposition", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Only one page, a landing page for the product",
      buildIntent: "website",
      resolvedScaffold: blogScaffold,
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes).toHaveLength(1);
  });

  it("plans only the root route when a semicolon restates the page copularly", () => {
    const blogScaffold = getScaffoldById("blog");
    expect(blogScaffold).not.toBeNull();
    const plan = buildRoutePlan({
      prompt: "Only one page; it should be a landing page",
      buildIntent: "website",
      resolvedScaffold: blogScaffold,
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes).toHaveLength(1);
  });

  it.each([
    "Put the contact form only on one page.",
    "Have the contact form only on one page.",
    "The contact form appears only on one page.",
    "Contact form appears only on one page.",
    "Ha kontaktformuläret bara på en sida.",
    "Kontaktformuläret finns endast på en sida.",
    "Formuläret ska visas bara på en sida.",
    "Also, put the contact form only on one page.",
    "Add pricing and put the contact form only on one page.",
    "Add pricing and put the contact form on 1 page.",
    "Lägg till priser och placera kontaktformuläret på 1 sida.",
  ])("does not turn locative content placement into a site-wide cap: %s", (instruction) => {
    const prompt = `Pages: Home, Pricing, About. ${instruction}`;
    expect(detectExplicitPageCount(prompt)).toBeNull();
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: null,
      locale: "en",
    });
    expect(plan.routes.map((route) => route.path)).toEqual(
      expect.arrayContaining(["/", "/pricing", "/about"]),
    );
    expect(plan.routes.length).toBeGreaterThan(1);
  });

  it.each([
    "Put all content on one page",
    "Put all the content on one page",
    "Put the whole site on one page",
    "Put all content on 1 page",
    "Lägg allt innehåll på 1 sida",
    "Put all content only on one page",
    "Put all the content only on one page",
    "Put the whole site only on one page",
  ])("keeps global content/site scope as a one-page cap: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBe(1);
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("blog"),
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Don't put all content on one page",
    "Don't put all content on 1 page",
    "Not everything should be on one page",
    "All content should not be on one page",
    "I don't want a 1 page website",
    "The site should not be 1 page",
    "Jag vill inte ha 1 sida",
  ])("never treats negated one-page scope as a cap: %s", (instruction) => {
    const prompt = `Pages: Home, Pricing, About. ${instruction}`;
    expect(detectExplicitPageCount(prompt)).toBeNull();
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: null,
      locale: "en",
    });
    expect(plan.routes.map((route) => route.path)).toEqual(
      expect.arrayContaining(["/", "/pricing", "/about"]),
    );
  });

  it.each([
    "Do not hide the header, and put all content on one page",
    "Dölj inte headern, och lägg allt innehåll på en sida",
    "Do not hide the header but put all content on one page",
    "Dölj inte headern men lägg allt innehåll på en sida",
  ])("does not bind unrelated negation across a later global action: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBe(1);
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("blog"),
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Have the contact form only on one page. Only one page total.",
    "Contact form appears only on one page. Everything should be on one page.",
    "Ha kontaktformuläret bara på en sida. Allt ska vara på en sida.",
    "Kontaktformuläret finns endast på en sida. Bara en sida totalt.",
  ])("lets a later explicit global cap win over an earlier locative clause: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBe(1);
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("blog"),
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Skapa 1 sida och lägg till kontaktformulär",
    "Skapa 1 sida och lägg till en hero på sida 1",
    "Create 1 page and add a footer on page 1",
    "Create 1 page and add a page title to the header",
    "Create 1 page and add page transitions",
    "Create 1 page and do not add another page",
  ])("keeps a one-page count when add intent targets content: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBe(1);
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it.each([
    "Create 1 page and add another page",
    "Create 1 page and add a page for pricing",
    "Skapa 1 sida och lägg till en ny sida",
    "Create 1 page and add one more page",
    "Skapa 1 sida och lägg till ytterligare en sida",
    "Skapa 1 sida och lägg till en sida till",
  ])("lets positive add-page intent veto an earlier one-page count: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBeNull();
  });

  it.each([
    ["1 page. Actually 3 pages.", 3],
    ["3 pages. Actually only one page.", 1],
    ["1 sida. Egentligen 3 sidor.", 3],
    ["3 sidor. Egentligen bara en sida.", 1],
    ["Add another page. Actually, only one page.", 1],
    ["Lägg till en sida. Egentligen bara en sida.", 1],
  ] as const)("uses the final explicit page-count correction: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it.each([
    "Only one page. Add another page.",
    "Bara en sida. Lägg till en sida.",
  ])("lets a later add-page follow-up veto an earlier one-page cap: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBeNull();
  });

  it.each([
    "Only one page. One page for prices and one page for contact.",
    "Bara en sida. En sida med priser och en sida med kontakt.",
  ])("lets a later two-page list veto an earlier one-page cap: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBeNull();
  });

  it.each([
    ["Create 1 page, actually create 3 pages", 3],
    ["Create 3 pages, actually create 2 pages", 2],
    ["Skapa 1 sida, skapa egentligen 3 sidor", 3],
    ["Skapa 3 sidor, skapa egentligen 2 sidor", 2],
  ] as const)("processes every page-count event within one clause: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it.each([
    ["Create 3 pages. Do not create 2 pages", 3],
    ["Skapa 3 sidor. Skapa inte 2 sidor", 3],
    ["Create 3 pages. Actually create 2 pages", 2],
    ["Skapa 3 sidor. Skapa istället 2 sidor", 2],
  ] as const)("only applies non-negated later page-count events: %s", (prompt, expected) => {
    expect(detectExplicitPageCount(prompt)).toBe(expected);
  });

  it.each([
    "Only one page. Don't add a landing page.",
    "Only one page. Do not create an about page.",
  ])("ignores negated named-page additions: %s", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBe(1);
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("blog"),
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/"]);
  });

  it("lets a later negated correction clear an earlier one-page cap", () => {
    const prompt =
      "Pages: Home, Pricing, About. Only one page. Actually, do not put everything on one page.";
    expect(detectExplicitPageCount(prompt)).toBeNull();
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: null,
      locale: "en",
    });
    expect(plan.routes.map((route) => route.path)).toEqual(
      expect.arrayContaining(["/", "/pricing", "/about"]),
    );
  });

  it.each([
    "En hemsida om tvspel",
    "Jag vill ha en sida med priser och en sida med kontakt",
    "en sida i taget",
    "lägg till en sida",
    "gör en snygg sida",
    "one of the pages should be about us",
    "every single page should have a footer",
    "on one page",
    "put the contact form on one page and prices on another",
    "lägg till bara en sida",
    "add just one page",
    "single-page landing plus an about page",
    "only one page and an about page",
    "Only one page, a landing page and a contact page",
    "only one page for prices and one page for contact",
    "only one page for prices and the one page for contact",
    "only one page for prices and also the one page for contact",
    "only one page for prices and then the one page for contact",
    "contact only on one page and pricing on another",
    "Only one page; add a landing page",
    "Only one page; create a landing page",
    "Only one page; it should include a landing page",
    "Only one page; it must add a landing page",
    "Only one page; it needs a landing page",
    "lägg till en ny sida",
    "add another page",
    "endast en sida till",
    "bara en sida till",
    "lägg till 1 sida",
    "add 1 page",
  ])("does not treat %s as a page-count cap", (prompt) => {
    expect(detectExplicitPageCount(prompt)).toBeNull();
  });

  it("does not read an add-page follow-up as a one-page cap", () => {
    const prompt = "lägg till en sida";
    expect(hasExplicitAddRouteIntent(prompt)).toBe(true);
    expect(detectExplicitPageCount(prompt)).toBeNull();
    const plan = buildRoutePlan({
      prompt,
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("landing-page"),
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/om"]);
  });
});

describe("buildRoutePlan — structured pageCountHint (Byggval)", () => {
  it("applies the hint without any page-count text in the prompt", () => {
    const plan = buildRoutePlan({
      prompt: "En hemsida om en arkad.",
      buildIntent: "website",
      resolvedScaffold: null,
      pageCountHint: 3,
    });
    expect(plan.siteType).not.toBe("one-page");
    expect(plan.explicitPageCount).toBe(3);
  });

  it("prefers the structured hint over prompt-text detection", () => {
    const plan = buildRoutePlan({
      prompt: "En hemsida om en arkad. 5 sidor.",
      buildIntent: "website",
      resolvedScaffold: null,
      pageCountHint: 2,
    });
    expect(plan.explicitPageCount).toBe(2);
  });

  it("trims optional routes down to the hinted count", () => {
    const plan = buildRoutePlan({
      prompt: "Snickerifirma med kontakt, tjänster, blogg och priser.",
      buildIntent: "website",
      resolvedScaffold: null,
      pageCountHint: 2,
    });
    expect(plan.routes.length).toBe(2);
    expect(plan.routes.some((r) => r.path === "/")).toBe(true);
    expect(plan.reason).toMatch(/trimmed/i);
  });

  it("ignores out-of-range hints and falls back to prompt detection", () => {
    const plan = buildRoutePlan({
      prompt: "En hemsida om en arkad. 3 sidor.",
      buildIntent: "website",
      resolvedScaffold: null,
      pageCountHint: 50,
    });
    expect(plan.explicitPageCount).toBe(3);
  });
});

describe("buildRoutePlan — explicit page count", () => {
  it("elevates siteType from one-page when user says '3 sidor'", () => {
    const plan = buildRoutePlan({
      prompt: "En hemsida om en arkad. 3 sidor.",
      buildIntent: "website",
      resolvedScaffold: null,
    });
    expect(plan.siteType).not.toBe("one-page");
    expect(plan.explicitPageCount).toBe(3);
    expect(plan.reason).toContain("3 pages");
  });

  it("does not override siteType when routes already exceed count", () => {
    const plan = buildRoutePlan({
      prompt: "3 sidor med kontakt och blogg och priser",
      buildIntent: "website",
      resolvedScaffold: null,
    });
    expect(plan.routes.length).toBeGreaterThanOrEqual(3);
  });

  it("trims optional routes when explicit page count is below planned routes", () => {
    const plan = buildRoutePlan({
      prompt: "Snickerifirma med kontakt, tjänster, blogg och priser. 2 sidor.",
      buildIntent: "website",
      resolvedScaffold: null,
    });
    expect(plan.routes.length).toBe(2);
    expect(plan.routes.some((r) => r.path === "/")).toBe(true);
    expect(plan.explicitPageCount).toBe(2);
    expect(plan.reason).toMatch(/trimmed/i);
  });

  it("never trims the root route during cap enforcement", () => {
    const plan = buildRoutePlan({
      prompt: "Bygg en sajt med kontakt, blogg och priser. 1 sida.",
      buildIntent: "website",
      resolvedScaffold: null,
    });
    expect(plan.routes.some((r) => r.path === "/")).toBe(true);
    expect(plan.routes.length).toBeLessThanOrEqual(2);
  });

  it("skips ecommerce scaffold defaults when explicit page count cap is already reached", () => {
    const ecommerce = getScaffoldById("ecommerce");
    const plan = buildRoutePlan({
      prompt: "En liten butik. 1 sida.",
      buildIntent: "website",
      resolvedScaffold: ecommerce ?? null,
    });
    expect(plan.routes.some((r) => r.path === "/products")).toBe(false);
    expect(plan.routes.some((r) => r.path === "/cart")).toBe(false);
    expect(plan.routes.length).toBeLessThanOrEqual(1);
  });
});

// Ägarbeslut 2026-12-10: ett strikt sidantal räknar kundens egna sidor. En sida
// som scaffoldens funktion kräver (inloggning, produktlista) läggs ovanpå.
describe("buildRoutePlan — strict page count keeps the scaffold's required pages", () => {
  const fourPageBrief = {
    pages: [
      { path: "/", name: "Hem", purpose: "Start" },
      { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
      { path: "/om-oss", name: "Om oss", purpose: "Företaget" },
      { path: "/kontakt", name: "Kontakt", purpose: "Kontakt" },
    ],
  };
  const plan = (scaffoldId: string, pageCountHint: number | null) =>
    buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: fourPageBrief,
      resolvedScaffold: getScaffoldById(scaffoldId) ?? null,
      pageCountHint,
    });

  it("strict 1 + ecommerce plans / and /products", () => {
    const result = plan("ecommerce", 1);
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/products"]);
    expect(result.explicitPageCount).toBe(1);
    expect(result.routes[1]!.intent).toMatch(/site's function requires it/);
    expect(result.reason).toMatch(/Kept 1 route\(s\) on top of the chosen 1 page/);
  });

  it("strict 1 + auth-pages plans / and /login", () => {
    expect(plan("auth-pages", 1).routes.map((r) => r.path)).toEqual(["/", "/login"]);
  });

  it("strict 1 + landing-page plans only /", () => {
    const result = plan("landing-page", 1);
    expect(result.routes.map((r) => r.path)).toEqual(["/"]);
    expect(result.siteType).toBe("one-page");
  });

  it("strict 3 keeps a required page on top of three brief pages", () => {
    expect(plan("auth-pages", 3).routes.map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss", "/login"]);
  });

  it("strict 1 keeps /products when the brief planned no other page", () => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: { pages: [{ path: "/", name: "Hem", purpose: "Start" }] },
      resolvedScaffold: getScaffoldById("ecommerce") ?? null,
      pageCountHint: 1,
    });
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/products"]);
    expect(result.explicitPageCount).toBe(1);
  });

  it("still cuts named pages and brief extras under a strict count", () => {
    const result = buildRoutePlan({
      prompt: "2 sidor. Sidor: galleri, kontakt",
      buildIntent: "website",
      resolvedScaffold: getScaffoldById("auth-pages") ?? null,
    });
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/galleri", "/login"]);
  });

  it("leaves Auto unchanged", () => {
    expect(plan("auth-pages", null).routes.map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss", "/kontakt", "/login"]);
    expect(plan("ecommerce", null).routes.map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss", "/kontakt", "/products"]);
    expect(plan("landing-page", null).routes.map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss", "/kontakt"]);
  });

  it("drops a required page the customer excluded as a feature", () => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: fourPageBrief,
      resolvedScaffold: getScaffoldById("auth-pages") ?? null,
      pageCountHint: 1,
      excludedFeatureRoutePaths: new Set(["/login"]),
    });
    expect(result.routes.map((r) => r.path)).toEqual(["/"]);
  });

  // Granskningen av #2108, F1: /blogg är bloggens krävda sida under sitt svenska namn.
  it("keeps the brief's /blogg as the blog scaffold's required page under a strict count", () => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: { pages: [{ path: "/", name: "Hem", purpose: "Start" }, { path: "/blogg", name: "Blogg", purpose: "Inlägg" }] },
      resolvedScaffold: getScaffoldById("blog") ?? null,
      pageCountHint: 1,
    });
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/blogg"]);
    expect(result.routes[1]!.intent).toMatch(/site's function requires it/);
  });

  // F3: briefens katalog under ett svenskt namn är ecommerce-scaffoldens /products.
  it.each(["/produkter", "/sortiment"])("plans one product list when the brief calls it %s", (alias) => {
    const brief = {
      pages: [
        { path: "/", name: "Hem", purpose: "Start" },
        { path: alias, name: "Produkter", purpose: "Katalog" },
        { path: "/kontakt", name: "Kontakt", purpose: "Kontakt" },
      ],
    };
    for (const pageCountHint of [3, null]) {
      const result = buildRoutePlan({
        prompt: "Bygg enligt briefen.",
        buildIntent: "website",
        brief,
        resolvedScaffold: getScaffoldById("ecommerce") ?? null,
        pageCountHint,
      });
      expect(result.routes.map((r) => r.path)).toEqual(["/", "/products", "/kontakt"]);
    }
  });

  // Granskningen av #2111, G1 (koordinatorns beslut): /butik kan vara den
  // fysiska butiken. En dubbel katalog är samma läge som före #2111, men en
  // tappad butikssida är en förlust för kunden, så /butik är inget alias.
  it("keeps the brief's /butik with its own purpose beside /products", () => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Start" },
          { path: "/butik", name: "Butik", purpose: "Adress, öppettider och vägbeskrivning till vår fysiska butik" },
          { path: "/kontakt", name: "Kontakt", purpose: "Kontakt" },
        ],
      },
      resolvedScaffold: getScaffoldById("ecommerce") ?? null,
    });
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/butik", "/kontakt", "/products"]);
    expect(result.routes[1]!.intent).toMatch(/öppettider/);
  });

  // G5: antal 4 («4 sidor» i prompten). Medvetet utan /signup: antalet räknar
  // kundens egna sidor, /login läggs ovanpå, och en valfri scaffoldsida får
  // bara plats om antalet räcker även med de krävda sidorna inräknade, samma
  // regel som vid antal 1–3. /signup hade varit en femte sida som kunden inte bett om.
  it("leaves out the optional /signup at count 4 when /login already fills the fourth place", () => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen. 4 sidor.",
      buildIntent: "website",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Start" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/om-oss", name: "Om oss", purpose: "Företaget" },
        ],
      },
      resolvedScaffold: getScaffoldById("auth-pages") ?? null,
    });
    expect(result.explicitPageCount).toBe(4);
    expect(result.routes.map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss", "/login"]);
  });

  // F4: en valfri scaffoldsida tar inte platsen som den krävda sidan frigör.
  it.each([
    [2, [], ["/", "/login"]],
    [3, [], ["/", "/login", "/signup"]],
    [2, ["/tjanster"], ["/", "/tjanster", "/login"]],
    [3, ["/tjanster"], ["/", "/tjanster", "/login"]],
  ] as const)("count %i with a short brief %j gives %j", (pageCountHint, extra, expected) => {
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: { pages: [{ path: "/", name: "Hem", purpose: "Start" }, ...extra.map((path) => ({ path, name: path, purpose: "Sida" }))] },
      resolvedScaffold: getScaffoldById("auth-pages") ?? null,
      pageCountHint,
    });
    expect(result.routes.map((r) => r.path)).toEqual(expected);
  });

  // F2: bromsen på 8 gäller också krävda sidor ovanpå ett strikt antal.
  it("cuts required pages at the absolute brake under a strict count", () => {
    const auth = getScaffoldById("auth-pages")!;
    const requiredRoutes = Array.from({ length: 9 }, (_, i) => ({
      path: `/kravd-${i + 1}`,
      name: `Krävd ${i + 1}`,
      planIntent: "Funktion",
    }));
    const result = buildRoutePlan({
      prompt: "Bygg enligt briefen.",
      buildIntent: "website",
      brief: fourPageBrief,
      resolvedScaffold: { ...auth, routeContract: { ...auth.routeContract!, requiredRoutes, optionalRoutes: [] } },
      pageCountHint: 3,
    });
    expect(result.routes).toHaveLength(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
    expect(result.routes.slice(0, 3).map((r) => r.path)).toEqual(["/", "/tjanster", "/om-oss"]);
  });
});

// Per-round ceiling (ägarbeslut 2026-08-11, djupmedvetet 2026-08-14).
// Byggval's slider still stops at three; the route-plan cap is four level-1/2
// pages. A brief, prompt text and scaffold defaults could each exceed it
// independently — so the ceiling is enforced after every source has merged.
describe("buildRoutePlan — per-round page ceiling", () => {
  const websiteBase = {
    buildIntent: "website" as const,
    resolvedScaffold: null,
    brief: undefined as undefined,
  };

  it("exposes the ceiling as a constant", () => {
    expect(MAX_ROUTES_PER_GENERATION).toBe(4);
    expect(ABSOLUTE_MAX_ROUTES_PER_GENERATION).toBe(8);
  });

  it("trims a brief with more pages than the ceiling", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
          { path: "/kontakt", name: "Kontakt", purpose: "Kontaktuppgifter" },
        ],
      },
    });
    expect(plan.routes).toHaveLength(MAX_ROUTES_PER_GENERATION);
    expect(plan.routes.some((r) => r.path === "/")).toBe(true);
    expect(plan.reason).toMatch(/ceiling/i);
  });

  it("keeps the earliest brief pages and drops the trailing ones", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/om", "/tjanster", "/priser"]);
  });

  it("clamps an explicit page count above the ceiling instead of promising more", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg en sajt med kontakt, blogg, priser och om oss. 6 sidor.",
    });
    expect(plan.routes.length).toBeLessThanOrEqual(MAX_ROUTES_PER_GENERATION);
    expect(plan.explicitPageCount).toBe(MAX_ROUTES_PER_GENERATION);
    expect(plan.reason).not.toMatch(/6 pages/);
  });

  // The explicit-count trim exempts brief routes, so a five-page brief against
  // "2 sidor" reaches the ceiling pass with five routes. Applying only the
  // ceiling would settle on three and quietly ignore the stricter choice.
  it("honors a page hint that is STRICTER than the ceiling, even for brief pages", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      pageCountHint: 2,
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
          { path: "/kontakt", name: "Kontakt", purpose: "Kontaktuppgifter" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual(["/", "/om"]);
    expect(plan.reason).toMatch(/ceiling of 2/i);
  });

  it("still applies the ceiling when the page hint is looser than it", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen. 6 sidor.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
          { path: "/kontakt", name: "Kontakt", purpose: "Kontaktuppgifter" },
        ],
      },
    });
    expect(plan.routes).toHaveLength(MAX_ROUTES_PER_GENERATION);
  });

  it("caps scaffold defaults stacked on top of prompt patterns", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Webbutik med kontaktsida, blogg, prissida och om oss.",
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    expect(plan.routes.some((r) => r.path === "/products")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/cart")).toBe(false);
    expect(plan.routes.length).toBeGreaterThan(MAX_ROUTES_PER_GENERATION);
    expect(plan.routes.length).toBeLessThanOrEqual(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
  });

  it("never trims frozen existing routes on a follow-up, even above the ceiling", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Putsa typografin lite.",
      generationMode: "followUp",
      existingRoutePaths: ["/", "/om", "/tjanster", "/priser", "/kontakt"],
    });
    expect(plan.routes.map((r) => r.path)).toEqual([
      "/",
      "/om",
      "/tjanster",
      "/priser",
      "/kontakt",
    ]);
  });

  it("caps how many NEW routes one follow-up round may add", () => {
    const existing = ["/", "/tjanster"];
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Lägg till en ny sida för kontakt, en blogg, priser, om oss och vårt team.",
      generationMode: "followUp",
      existingRoutePaths: existing,
    });
    const added = plan.routes.filter((r) => !existing.includes(r.path));
    expect(added.length).toBe(MAX_ROUTES_PER_GENERATION);
    for (const path of existing) {
      expect(plan.routes.some((r) => r.path === path)).toBe(true);
    }
  });

  // Live 2026-08-13: Atelier Nord listed four pages in the prompt; the ceiling
  // dropped /kontakt and the model faked it as a dialog. Named pages must stay.
  it("keeps every page the user named even when that exceeds the soft ceiling", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Atelier Nord. Sidor: start, projekt, om oss, kontakt",
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toHaveLength(4);
    expect(paths).toContain("/");
    expect(paths.some((path) => path === "/projekt" || path === "/work")).toBe(true);
    expect(paths.some((path) => path === "/om" || path === "/om-oss")).toBe(true);
    expect(paths.some((path) => path === "/kontakt" || path === "/contact")).toBe(true);
  });

  it("keeps a required scaffold companion on top of a three-page brief", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
        ],
      },
    });
    expect(plan.routes.some((r) => r.path === "/products")).toBe(true);
    expect(plan.routes.some((r) => r.path === "/cart")).toBe(false);
    expect(plan.routes).toHaveLength(4);
  });

  // pr-ai-review: required-klassningen tittade bara på rutter som
  // applyScaffoldDefaults själv la till. /products från briefen blev "brief"
  // och trimmas vid mjuka taket — samma path måste räknas required oavsett källa.
  it("keeps brief /products as required when the ecommerce scaffold already demands it", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      resolvedScaffold: getScaffoldById("ecommerce"),
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/products", name: "Produkter", purpose: "Katalog" },
        ],
      },
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toContain("/products");
    expect(paths).not.toContain("/cart");
    expect(plan.routes).toHaveLength(4);
  });

  it("caps a fourteen-name list at the absolute brake and keeps named pages", () => {
    const names = [
      "alfa",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
      "eta",
      "theta",
      "iota",
      "kappa",
      "lambda",
      "my",
      "ny",
      "xi",
    ];
    const namedPaths = new Set(names.map((name) => `/${name}`));
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Sidor: ${names.join(", ")}`,
    });
    expect(plan.routes).toHaveLength(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
    expect(plan.routes.some((r) => r.path === "/")).toBe(true);
    for (const route of plan.routes) {
      if (route.path === "/") continue;
      expect(namedPaths.has(route.path)).toBe(true);
    }
    expect(plan.reason).toMatch(/ceiling of 8/i);
  });

  // Scaffoldens egna filer länkar hårdkodat till sina required-rutter (ecommerce
  // länkar /products från header, footer och hero), så en kapad required-rutt ger
  // döda länkar. Vid nödbromsen får en namngiven sida vika i stället — den syns
  // för användaren och kan begäras igen i nästa runda.
  it("keeps the required scaffold route and cuts a named page at the absolute brake", () => {
    const names = [
      "start",
      "projekt",
      "om oss",
      "kontakt",
      "priser",
      "team",
      "blogg",
      "villkor",
    ];
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Webbutik. Sidor: ${names.join(", ")}`,
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    const paths = plan.routes.map((r) => r.path);
    expect(plan.routes).toHaveLength(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
    expect(paths).toContain("/products");
    expect(
      paths.filter((path) => path !== "/" && path !== "/products").length,
    ).toBeLessThan(names.length);
  });

  // Regression: när användaren själv namnger /products blir rutten både named
  // och required. Klassningen måste välja den mest skyddade klassen i den
  // aktiva trimordningen — annars kapas /products som named före taket 8 medan
  // scaffolden fortfarande länkar dit.
  it("keeps named+required /products at the absolute brake when the user listed it", () => {
    const names = [
      "alfa",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
      "eta",
      "theta",
      "products",
    ];
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Webbutik. Sidor: ${names.join(", ")}`,
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    const paths = plan.routes.map((r) => r.path);
    expect(plan.routes).toHaveLength(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
    expect(paths).toContain("/products");
  });

  // Ägarbeslut 2026-12-10: en named+required-rutt är required och ligger ovanpå
  // ett explicit sidantal, så den tar inte platsen från kundens namngivna sida.
  it("keeps named+required /products on top of an explicit page count", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "2 sidor. Webbutik. Sidor: products, kontakt",
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths).toEqual(["/", "/products", "/kontakt"]);
  });

  // Ren required vs ren named vid nödbromsen: named viker först — utan att
  // blanda in dubbelklassningen ovan.
  it("cuts a pure named page before a pure required scaffold route at the absolute brake", () => {
    const names = [
      "alfa",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
      "eta",
      "theta",
      "iota",
    ];
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: `Webbutik. Sidor: ${names.join(", ")}`,
      resolvedScaffold: getScaffoldById("ecommerce"),
    });
    const paths = plan.routes.map((r) => r.path);
    expect(plan.routes).toHaveLength(ABSOLUTE_MAX_ROUTES_PER_GENERATION);
    expect(paths).toContain("/products");
    expect(paths).not.toContain("/iota");
  });

  it("lets an explicit lower page count win over four named pages", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "2 sidor. Sidor: start, projekt, om oss, kontakt",
    });
    expect(plan.routes).toHaveLength(2);
  });

  it("does not count level-3 routes against the soft ceiling", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
          { path: "/blog/[slug]", name: "Artikel", purpose: "Mall" },
          { path: "/product/[id]", name: "Produkt", purpose: "Mall" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual([
      "/",
      "/om",
      "/tjanster",
      "/priser",
      "/blog/[slug]",
      "/product/[id]",
    ]);
  });

  it("trims a fifth level-1/2 page but keeps the level-3 template", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Bygg enligt briefen.",
      brief: {
        pages: [
          { path: "/", name: "Hem", purpose: "Landningssida" },
          { path: "/om", name: "Om oss", purpose: "Företaget" },
          { path: "/tjanster", name: "Tjänster", purpose: "Utbud" },
          { path: "/priser", name: "Priser", purpose: "Prislista" },
          { path: "/kontakt", name: "Kontakt", purpose: "Kontaktuppgifter" },
          { path: "/blog/[slug]", name: "Artikel", purpose: "Mall" },
        ],
      },
    });
    expect(plan.routes.map((r) => r.path)).toEqual([
      "/",
      "/om",
      "/tjanster",
      "/priser",
      "/blog/[slug]",
    ]);
  });

  it("keeps five named level-1/2 pages above the soft ceiling", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Sidor: start, projekt, om oss, kontakt, priser",
    });
    const paths = plan.routes.map((r) => r.path);
    expect(paths.length).toBeGreaterThan(MAX_ROUTES_PER_GENERATION);
    expect(paths).toContain("/");
    expect(paths.some((path) => path === "/projekt" || path === "/work")).toBe(true);
    expect(paths.some((path) => path === "/om" || path === "/om-oss")).toBe(true);
    expect(paths.some((path) => path === "/kontakt" || path === "/contact")).toBe(true);
    expect(paths.some((path) => path === "/priser" || path === "/pricing")).toBe(true);
    expect(plan.reason).toMatch(/ceiling/i);
    expect(plan.reason).toMatch(/named|required|explicit/i);
  });
});

describe("route-plan depth — level 1/2 count against the ceiling", () => {
  it("classifies root, one segment, deeper and dynamic paths", () => {
    expect(getRoutePlanDepth("/")).toBe(1);
    expect(getRoutePlanDepth("/om-oss")).toBe(2);
    expect(getRoutePlanDepth("/kontakt")).toBe(2);
    expect(getRoutePlanDepth("/projekt")).toBe(2);
    expect(getRoutePlanDepth("/blog/[slug]")).toBe(3);
    expect(getRoutePlanDepth("/product/[id]")).toBe(3);
    expect(getRoutePlanDepth("/category/[slug]")).toBe(3);
    expect(getRoutePlanDepth("/blog/arkiv")).toBe(3);
    expect(getRoutePlanDepth("/[slug]")).toBe(3);
    expect(countsTowardPageCeiling("/")).toBe(true);
    expect(countsTowardPageCeiling("/om-oss")).toBe(true);
    expect(countsTowardPageCeiling("/blog/[slug]")).toBe(false);
  });
});

describe("scaffold page files fit the depth-aware ceiling", () => {
  const LEVEL3_TEMPLATES = ["/blog/[slug]", "/product/[id]", "/category/[slug]"] as const;

  it("counts only level-1/2 files against the ceiling of 4 for all ten scaffolds", () => {
    const ids = getScaffoldIds();
    expect(ids).toHaveLength(10);

    const level12ById: Record<string, number> = {};
    const seenLevel3 = new Set<string>();

    for (const id of ids) {
      const scaffold = getScaffoldById(id);
      expect(scaffold, id).not.toBeNull();
      const paths = extractAppRoutePathsFromFilePaths(
        scaffold!.files.map((file) => file.path),
      );
      const level12 = paths.filter((path) => countsTowardPageCeiling(path));
      const level3 = paths.filter((path) => !countsTowardPageCeiling(path));
      level12ById[id] = level12.length;
      expect(level12.length, `${id} level-1/2 count`).toBeLessThanOrEqual(
        MAX_ROUTES_PER_GENERATION,
      );
      for (const path of level3) {
        expect(LEVEL3_TEMPLATES, `${id} unexpected level-3 ${path}`).toContain(path);
        expect(
          scaffold!.routeContract?.dynamicRoutePatterns.includes(path),
          `${id} ${path} missing from routeContract.dynamicRoutePatterns`,
        ).toBe(true);
        seenLevel3.add(path);
      }
    }

    expect(level12ById).toEqual({
      "app-shell": 4,
      "auth-pages": 4,
      "base-nextjs": 1,
      blog: 2,
      dashboard: 4,
      ecommerce: 4,
      "landing-page": 1,
      portfolio: 1,
      "projekt-bas-app": 1,
      "saas-landing": 1,
    });
    expect([...seenLevel3].sort()).toEqual([...LEVEL3_TEMPLATES].sort());
  });
});

// Regression: en fri instruktion har varken komma eller punkt mellan titeln och
// resten av meningen, så den girige svansen slukade hela satsen och skapade
// `/bilder-och-lanka-den-i-headern`. Obundna namn kapas nu vid första
// konjunktionen/prepositionen; citerade namn lämnas hela.
describe("extractExplicitNamedPages — obundna namn kapas vid satsgräns", () => {
  const websiteBase = {
    buildIntent: "website" as const,
    resolvedScaffold: null,
    brief: undefined as undefined,
  };

  it("stannar vid svenskt 'och' i stället för att sluka hela instruktionen", () => {
    expect(
      extractExplicitNamedPages("Skapa en sida som ska heta Bilder och länka den i headern"),
    ).toEqual([{ name: "Bilder", path: "/bilder" }]);
  });

  it("stannar vid engelskt 'and'", () => {
    expect(
      extractExplicitNamedPages("create a page called Gallery and link it in the header"),
    ).toEqual([{ name: "Gallery", path: "/gallery" }]);
  });

  it.each([
    ["samt", "Skapa en ny sida som ska heta Priser samt visa den i menyn", "/priser"],
    ["eller", "Skapa en sida som ska heta Kontakt eller Support", "/kontakt"],
    ["med", "Skapa en sida som ska heta Tjänster med tre sektioner", "/tjanster"],
    ["på", "Skapa en sida som ska heta Om på svenska", "/om"],
    ["som", "Skapa en sida som ska heta Blogg som listar inlägg", "/blogg"],
  ])("kapar vid svensk konjunktion/preposition '%s'", (_word, prompt, expected) => {
    expect(extractExplicitNamedPages(prompt).map((page) => page.path)).toEqual([expected]);
  });

  it.each([
    ["with", "create a page called Pricing with three tiers", "/pricing"],
    ["that", "create a page called Blog that lists posts", "/blog"],
    ["in", "create a page called About in the footer", "/about"],
    ["then", "create a page called Team then style it", "/team"],
  ])("kapar vid engelsk konjunktion/preposition '%s'", (_word, prompt, expected) => {
    expect(extractExplicitNamedPages(prompt).map((page) => page.path)).toEqual([expected]);
  });

  it("behåller ett citerat flerordsnamn i sin helhet", () => {
    expect(
      extractExplicitNamedPages('Skapa en sida som ska heta "Bilder och video" och länka den'),
    ).toEqual([{ name: "Bilder och video", path: "/bilder-och-video" }]);
  });

  it("behåller ett citerat engelskt flerordsnamn", () => {
    expect(
      extractExplicitNamedPages('create a page called "Our Work and Cases" and link it'),
    ).toEqual([{ name: "Our Work and Cases", path: "/our-work-and-cases" }]);
  });

  it("behåller en inledande artikel — den är en del av titeln, inte en satsgräns", () => {
    expect(extractExplicitNamedPages("create a page called The Team")).toEqual([
      { name: "The Team", path: "/the-team" },
    ]);
  });

  it("bundar ett obundet namn till några få ord", () => {
    const [page] = extractExplicitNamedPages(
      "Skapa en sida som ska heta Alfa Beta Gamma Delta Epsilon Zeta",
    );
    expect(page?.name.split(" ")).toHaveLength(4);
  });

  it("parsar en kolonlista 'Sidor: start, projekt, om oss, kontakt'", () => {
    expect(
      extractExplicitNamedPages("Sidor: start, projekt, om oss, kontakt").map((page) => page.path),
    ).toEqual(["/projekt", "/om-oss", "/kontakt"]);
  });

  // pr-ai-review: kolonlistan slukade efterföljande instruktioner på samma rad
  // ("Contact. Style: minimal" → skräproute med namngivet undantag).
  it("kapar kolonlistan vid meningsgräns så efterföljande instruktion inte blir en sida", () => {
    expect(
      extractExplicitNamedPages("Pages: Home, About, Contact. Style: minimal").map(
        (page) => page.path,
      ),
    ).toEqual(["/about", "/contact"]);
    expect(
      extractExplicitNamedPages("Sidor: start, kontakt. Stil: mörk").map((page) => page.path),
    ).toEqual(["/kontakt"]);
  });

  it("planerar inte en style-skräproute från kolonlista + efterföljande instruktion", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Pages: Home, About, Contact. Style: minimal",
      locale: "en",
    });
    const paths = plan.routes.map((route) => route.path);
    expect(paths).toEqual(["/", "/about", "/contact"]);
    expect(paths.some((path) => path.includes("style"))).toBe(false);
  });

  // pr-ai-review: Oxford-komma lämnade "and Contact" / "och kontakt" som item.
  it("stripar ledande och/and efter Oxford-komma i kolonlistan", () => {
    expect(
      extractExplicitNamedPages("Pages: Home, About, and Contact").map((page) => page.path),
    ).toEqual(["/about", "/contact"]);
    expect(
      extractExplicitNamedPages("Sidor: start, om oss, och kontakt").map((page) => page.path),
    ).toEqual(["/om-oss", "/kontakt"]);
  });

  // bugbot HIGH: och/and-split matade instruktionssvansen via parseExplicitPageName
  // (utan trimBarePageName) → `/lanka-den-i-footern`, `/gor-knapparna-grona`.
  // Oxford-listor utan instruktionssvans måste fortfarande ge tre sidor.
  it("avvisar instruktionssvans efter och/and i kolonlista men behåller Oxford-sidor", () => {
    expect(
      extractExplicitNamedPages(
        "Sidor: start, projekt, kontakt och länka den i footern",
      ).map((page) => page.path),
    ).toEqual(["/projekt", "/kontakt"]);
    expect(
      extractExplicitNamedPages("Sidor: start, projekt och kontakt").map(
        (page) => page.path,
      ),
    ).toEqual(["/projekt", "/kontakt"]);
    expect(
      extractExplicitNamedPages("Sidor: Home, About and Contact").map(
        (page) => page.path,
      ),
    ).toEqual(["/about", "/contact"]);
    expect(
      extractExplicitNamedPages(
        "Sidor: start, projekt, kontakt och gör knapparna gröna",
      ).map((page) => page.path),
    ).toEqual(["/projekt", "/kontakt"]);
    expect(
      extractExplicitNamedPages("Bygg en portfolio och länka den i headern"),
    ).toEqual([]);
  });

  // Granskningsfynd: en kolonträff med EN post är oftast prosa, inte en
  // sidlista — utan spärren blev "routes: se nedan" en riktig skräpsida.
  it("avvisar kolonlistor med färre än två giltiga poster", () => {
    expect(extractExplicitNamedPages("Se våra routes: se nedan")).toEqual([]);
    expect(extractExplicitNamedPages("Sidor: kontakt")).toEqual([]);
  });

  // SM-040: known titles that contain and/och stay one page. Unknown
  // conjunctions still split — dropping a requested page is worse than a
  // nonsense route. "Om och Kontakt" must remain two pages.
  it("håller kända konjunktionstitlar som en sida i kolonlistan", () => {
    expect(
      extractExplicitNamedPages("Sidor: Hem, Terms and Conditions").map((page) => page.path),
    ).toEqual(["/terms-and-conditions"]);
    expect(
      extractExplicitNamedPages("Sidor: Hem, frågor och svar").map((page) => page.path),
    ).toEqual(["/fragor-och-svar"]);
    expect(
      extractExplicitNamedPages("Sidor: Home, Privacy and Cookies").map((page) => page.path),
    ).toEqual(["/privacy-and-cookies"]);
    expect(
      extractExplicitNamedPages("Sidor: Hem, Terms and Conditions och Kontakt").map(
        (page) => page.path,
      ),
    ).toEqual(["/terms-and-conditions", "/kontakt"]);
    for (const punctuation of [".", "!", "?"]) {
      expect(
        extractExplicitNamedPages(`Sidor: Hem, Terms and Conditions${punctuation}`).map(
          (page) => page.path,
        ),
      ).toEqual(["/terms-and-conditions"]);
    }
  });

  it("splittrar okända och/and i kolonlistan — slår inte ihop Om och Kontakt", () => {
    expect(
      extractExplicitNamedPages("Sidor: Hem, Om och Kontakt").map((page) => page.path),
    ).toEqual(["/om", "/kontakt"]);
    expect(
      extractExplicitNamedPages("Sidor: Home, About and Contact").map((page) => page.path),
    ).toEqual(["/about", "/contact"]);
  });

  it("behåller en tillåten treordstitel efter listans och/and", () => {
    expect(
      extractExplicitNamedPages("Sidor: Hem, Om och Data Protection Policy").map(
        (page) => page.path,
      ),
    ).toEqual(["/om", "/data-protection-policy"]);
    for (const punctuation of [".", ";", ":", "!", "?"]) {
      expect(
        extractExplicitNamedPages(
          `Sidor: Hem, Om och Data Protection Policy${punctuation}`,
        ).map((page) => page.path),
      ).toEqual(["/om", "/data-protection-policy"]);
    }
    for (const title of [
      '"Data Protection Policy"',
      '"Data Protection Policy."',
      '“Data Protection Policy”.',
    ]) {
      expect(
        extractExplicitNamedPages(`Sidor: Hem, Om och ${title}`).map(
          (page) => page.path,
        ),
      ).toEqual(["/om", "/data-protection-policy"]);
    }
    expect(
      extractExplicitNamedPages('Sidor: Hem, Om och "Cookie Preferences Center"').map(
        (page) => page.path,
      ),
    ).toEqual(["/om"]);
    expect(
      extractExplicitNamedPages("Sidor: Hem, Om och Cookie Preferences Center.").map(
        (page) => page.path,
      ),
    ).toEqual(["/om"]);
    expect(
      extractExplicitNamedPages("Sidor: Hem, Om och gör knapparna gröna.").map(
        (page) => page.path,
      ),
    ).toEqual(["/om"]);
    expect(
      extractExplicitNamedPages(
        "Sidor: Hem, Om och Data Protection Policy. Gör knapparna gröna",
      ).map((page) => page.path),
    ).toEqual(["/om", "/data-protection-policy"]);
  });

  it("planerar /bilder — inte den slukade varianten — för hela instruktionen", () => {
    const plan = buildRoutePlan({
      ...websiteBase,
      prompt: "Skapa en sida som ska heta Bilder och länka den i headern",
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(plan.routes.some((route) => route.path === "/bilder")).toBe(true);
    expect(plan.routes.some((route) => route.path.startsWith("/bilder-och"))).toBe(false);
  });
});

describe("scaffold default routes — manifest routeContract parity with the removed switch", () => {
  type FrozenRoute = { path: string; name: string; intent: string; required: boolean };

  const ALL_BUILD_INTENTS: BuildIntent[] = ["website", "app", "template"];

  /**
   * FROZEN literal output of the old hardcoded `switch (resolvedScaffold?.id)`
   * in `planning-helpers.ts → getScaffoldDefaultRoutes` (removed in
   * feat/scaffold-route-contract), per scaffold × build intent. Moving the
   * route truth into `ScaffoldManifest.routeContract` must not change the
   * observable plan contribution for ANY scaffold. Do not regenerate these
   * literals from runtime — they are the "before" side of the parity proof.
   */
  const FROZEN_SWITCH_OUTPUT: Record<string, Record<BuildIntent, FrozenRoute[]>> = (() => {
    const none: Record<BuildIntent, FrozenRoute[]> = { website: [], app: [], template: [] };
    const blogRoute = (required: boolean): FrozenRoute => ({
      path: "/blog",
      name: "Blog",
      intent: "Keep an editorial route for articles and archives.",
      required,
    });
    const productsRoute: FrozenRoute = {
      path: "/products",
      name: "Products",
      intent: "Keep a storefront route for the product catalog.",
      required: true,
    };
    const authRoutes: FrozenRoute[] = [
      {
        path: "/login",
        name: "Login",
        intent: "Keep a dedicated authentication entry route.",
        required: true,
      },
      {
        path: "/signup",
        name: "Signup",
        intent: "Keep a dedicated registration route when auth is in scope.",
        required: false,
      },
    ];
    const settingsRoute: FrozenRoute = {
      path: "/settings",
      name: "Settings",
      intent: "App shells should usually expose at least one management/settings route.",
      required: false,
    };
    const analyticsRoute: FrozenRoute = {
      path: "/analytics",
      name: "Analytics",
      intent: "Dashboard apps benefit from an analytics or metrics route.",
      required: false,
    };
    return {
      "base-nextjs": none,
      "landing-page": none,
      "saas-landing": none,
      portfolio: none,
      "projekt-bas-app": none,
      blog: {
        website: [blogRoute(true)],
        app: [blogRoute(false)],
        template: [blogRoute(true)],
      },
      ecommerce: {
        website: [productsRoute],
        app: [productsRoute],
        template: [productsRoute],
      },
      "auth-pages": {
        website: authRoutes,
        app: authRoutes,
        template: authRoutes,
      },
      dashboard: {
        website: [],
        app: [analyticsRoute, settingsRoute],
        template: [],
      },
      "app-shell": {
        website: [],
        app: [settingsRoute],
        template: [],
      },
    };
  })();

  it("covers every registered scaffold in the frozen table", () => {
    expect(new Set(getScaffoldIds())).toEqual(new Set(Object.keys(FROZEN_SWITCH_OUTPUT)));
  });

  for (const [scaffoldId, byIntent] of Object.entries(FROZEN_SWITCH_OUTPUT)) {
    it(`derives identical default routes for ${scaffoldId} across all build intents`, () => {
      const scaffold = getScaffoldById(scaffoldId);
      expect(scaffold).not.toBeNull();
      for (const buildIntent of ALL_BUILD_INTENTS) {
        const routes: FrozenRoute[] = [];
        applyScaffoldDefaults(buildIntent, scaffold, routes);
        expect(routes, `${scaffoldId} × ${buildIntent}`).toEqual(byIntent[buildIntent]);
        expect(
          collectScaffoldRequiredPaths(buildIntent, scaffold),
          `${scaffoldId} × ${buildIntent} required paths`,
        ).toEqual(
          new Set(
            byIntent[buildIntent]
              .filter((route) => route.required)
              .map((route) => route.path),
          ),
        );
      }
    });
  }

  it("contributes nothing when no scaffold is resolved", () => {
    for (const buildIntent of ALL_BUILD_INTENTS) {
      const routes: FrozenRoute[] = [];
      applyScaffoldDefaults(buildIntent, null, routes);
      expect(routes).toEqual([]);
      expect(collectScaffoldRequiredPaths(buildIntent, null)).toEqual(new Set());
    }
  });
});
