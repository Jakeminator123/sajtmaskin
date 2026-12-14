import { describe, expect, it } from "vitest";
import { getScaffoldById } from "../scaffolds/registry";
import { renderRoutePlanBlock } from "../system-prompt/sections/routing-and-tooling";
import { buildTurnSummaryReceipt } from "../stream/turn-summary";
import { buildPersistedOrchestrationSnapshot } from "../orchestration-snapshot";
import { ALINA_PLAN_KEYS, alinaPlanPageTopics, buildAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { acceptanceFrozen } from "@/lib/builder/preparation/__fixtures__/sketch-acceptance";
import { lockBriefPagesToSketch, planSketchBuild, sketchDossierResolver } from "@/lib/builder/preparation/sketch-build-plan";
import { getAllDossiers } from "../dossiers/registry";
import { buildSuggestedPagesContext } from "@/lib/openclaw/suggested-pages-context";
import { linkSuggestedPagesToAnchors, scopeOnePageDelivery } from "./one-page-delivery";
import { DEFAULT_FIRST_BUILD_PAGE_COUNT, MAX_ROUTES_PER_GENERATION } from "./page-ceiling";
import { scopeBriefToPlannedPages, suggestedPageBuildPrompt } from "./page-suggestions";
import { detectExplicitPageCount } from "./planning-helpers";
import { planRoutesWithShadow } from "./route-interpretation";
import { buildRoutePlan } from "./route-plan-builder";
import { isExplicitOnePagePlan } from "./route-plan-types";
import { isPageTopic } from "./first-build-page-scope";
import { WEBSITE_ROUTE_PATTERNS } from "./route-patterns";

// Ägarbeslut 2026-12-10: a website's first build is one page; the plan's other
// pages become home page sections and saved suggestions.
const ORDER = "Prevento arbetar med brandskydd i Hylte. Företagskunder ska kunna boka service och utbildningar.";
const BRIEF = {
  pages: [
    { name: "Start", path: "/", purpose: "Förklara vad Prevento gör.", sections: [{ type: "hero", heading: "Brandskydd för företag" }] },
    {
      name: "Tjänster och utrustning",
      path: "/tjanster",
      purpose: "Beskriva vad Prevento servar och säljer.",
      sections: [{ type: "features", heading: "Service och kontroll" }, { type: "features", heading: "Brandskyddsutrustning" }],
    },
    { name: "Utbildningar", path: "/utbildningar", purpose: "Skilja utbildningarna åt.", sections: [] },
    { name: "Boka", path: "/boka", purpose: "Låta kunder boka service.", sections: [] },
  ],
};
const BASE = {
  prompt: ORDER,
  originalCustomerPrompt: ORDER,
  buildIntent: "website" as const,
  brief: BRIEF,
  resolvedScaffold: getScaffoldById("landing-page") ?? null,
  generationMode: "init" as const,
};
const paths = (plan: { routes: { path: string }[] }) => plan.routes.map(({ path }) => path);

describe("first build: one page by default", () => {
  it("builds the home page only and saves the other planned pages as suggestions", () => {
    expect(DEFAULT_FIRST_BUILD_PAGE_COUNT).toBe(1);
    const plan = buildRoutePlan(BASE);
    expect(paths(plan)).toEqual(["/"]);
    expect(plan).toMatchObject({ siteType: "one-page", explicitPageCount: 1, pageCountSource: "default" });
    expect(isExplicitOnePagePlan(plan)).toBe(true);
    expect(plan.suggestedPages?.map(({ path, name, anchor }) => ({ path, name, anchor }))).toEqual([
      { path: "/tjanster", name: "Tjänster och utrustning", anchor: "tjanster" },
      { path: "/utbildningar", name: "Utbildningar", anchor: "utbildningar" },
      { path: "/boka", name: "Boka", anchor: "boka" },
    ]);
    const services = plan.suggestedPages![0]!;
    expect(services.summary).toContain("Beskriva vad Prevento servar och säljer.");
    expect(services.summary).toContain("Innehåll: Service och kontroll, Brandskyddsutrustning.");
    expect(services.summary).toContain("följdbygge");
    expect(plan.reason).toContain("First build default");
  });

  it("keeps the shop's product list on top of the one page", () => {
    const plan = buildRoutePlan({
      ...BASE,
      resolvedScaffold: getScaffoldById("ecommerce") ?? null,
      brief: { pages: [{ path: "/", name: "Start" }, { path: "/om-oss", name: "Om oss" }, { path: "/kontakt", name: "Kontakt" }] },
    });
    expect(paths(plan)).toEqual(expect.arrayContaining(["/", "/products"]));
    expect(paths(plan)).not.toContain("/om-oss");
    expect(plan.suggestedPages?.map(({ path }) => path)).toEqual(["/om-oss", "/kontakt"]);
  });

  it("keeps the login page when login was ordered, and nothing optional", () => {
    const plan = buildRoutePlan({ ...BASE, resolvedScaffold: getScaffoldById("auth-pages") ?? null });
    expect(paths(plan)).toEqual(expect.arrayContaining(["/", "/login"]));
    expect(paths(plan)).not.toContain("/signup");
    expect(paths(plan)).not.toContain("/tjanster");
  });

  it("raises to three pages when the value is three", () => {
    const plan = buildRoutePlan({ ...BASE, firstBuildPageCount: 3 });
    expect(paths(plan)).toEqual(["/", "/tjanster", "/utbildningar"]);
    expect(plan.suggestedPages?.map(({ path }) => path)).toEqual(["/boka"]);
  });

  it("lets the customer's own count win over the default", () => {
    const plan = buildRoutePlan({ ...BASE, pageCountHint: 2 });
    expect(paths(plan)).toEqual(["/", "/tjanster"]);
    expect(plan.pageCountSource).toBe("customer");
  });

  it("plans pages the customer named as before", () => {
    const order = "Bygg en webbplats. Sidor: Start, Tjänster, Kontakt.";
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null });
    expect(paths(plan).length).toBeGreaterThan(1);
    expect(plan.pageCountSource).toBeUndefined();
  });

  it("leaves the app path unchanged", () => {
    const app = { ...BASE, buildIntent: "app" as const, resolvedScaffold: getScaffoldById("app-shell") ?? null };
    expect(buildRoutePlan(app)).toEqual(buildRoutePlan({ ...app, firstBuildPageCount: null }));
    expect(buildRoutePlan(app).suggestedPages).toBeUndefined();
  });

  it("builds exactly the suggested page in a follow-up", () => {
    const suggestion = buildRoutePlan(BASE).suggestedPages![0]!;
    const followUp = buildRoutePlan({
      prompt: suggestedPageBuildPrompt(suggestion),
      buildIntent: "website",
      brief: null,
      resolvedScaffold: getScaffoldById("landing-page") ?? null,
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(paths(followUp)).toEqual(["/", "/tjanster"]);
    expect(followUp.suggestedPages).toBeUndefined();
    expect(followUp.pageCountSource).toBeUndefined();
  });

  it("builds only the suggested page even when its description names other topics (F5)", () => {
    const suggestion = {
      path: "/om-oss",
      name: "Om oss",
      summary: "Visa personalen, ett galleri med bilder från verkstaden och hur man bokar tid. Innehåll: Team, Galleri, Kontakt.",
      anchor: "om-oss",
    };
    const order = suggestedPageBuildPrompt(suggestion);
    expect(order).not.toContain("galleri");
    const followUp = buildRoutePlan({
      prompt: order,
      buildIntent: "website",
      brief: null,
      resolvedScaffold: getScaffoldById("landing-page") ?? null,
      generationMode: "followUp",
      existingRoutePaths: ["/"],
    });
    expect(paths(followUp)).toEqual(["/", "/om-oss"]);
  });

  it("builds exactly one page for every part of every mail-link theme, «Boka en tid» included (N5)", () => {
    const extra: string[] = [];
    for (const template of ALINA_PLAN_KEYS) {
      const [theme, variant] = template.split("/");
      const site = { template: theme!, ...(variant ? { variant } : {}) };
      const ids = buildAlinaPlan(site).map(({ id }) => id);
      for (const suggestion of alinaPlanPageTopics(site, [], ids)) {
        const followUp = buildRoutePlan({
          prompt: suggestedPageBuildPrompt(suggestion),
          buildIntent: "website",
          brief: null,
          resolvedScaffold: getScaffoldById("landing-page") ?? null,
          generationMode: "followUp",
          existingRoutePaths: ["/"],
        });
        const built = paths(followUp).filter((path) => path !== "/");
        if (built.length !== 1 || built[0] !== suggestion.path) extra.push(`${template} «${suggestion.name}» → ${built.join(", ")}`);
      }
    }
    expect(extra).toEqual([]);
  });

  it("never sets the default on a neutral follow-up (F10)", () => {
    const neutral = { ...BASE, prompt: "Gör färgerna varmare.", originalCustomerPrompt: "Gör färgerna varmare.", generationMode: "followUp" as const };
    const kept = buildRoutePlan({ ...neutral, existingRoutePaths: ["/", "/om", "/kontakt"] });
    expect(paths(kept)).toEqual(["/", "/om", "/kontakt"]);
    expect(kept.pageCountSource).toBeUndefined();
    expect(kept.explicitPageCount).toBeUndefined();
    // A follow-up without a route list is not a first build either.
    const unknown = buildRoutePlan(neutral);
    expect(unknown.pageCountSource).toBeUndefined();
    expect(unknown.suggestedPages).toBeUndefined();
  });
});

// F1 and F2 on #2165: one rule, two ways. A choice in the customer's own words
// turns the default off and is never dropped; ordinary sentences leave it on.
// The topic test reads only the route plan's `WEBSITE_ROUTE_PATTERNS` (plan
// §4 rad 26); a phrase it misses keeps the default and, with a brief, becomes
// a suggestion. A page count in the text is read exactly as on `preview` (N1).
const TURNS_DEFAULT_OFF = [
  "Vi vill ha en sida för priser och en sida för kontakt.",
  "Vi vill ha en sida om oss och en sida med galleri.",
  // N3: the first frame («sida för vårt bageri») must not swallow the second («sida om oss»).
  "Vi vill ha en sida för vårt bageri och en sida om oss.",
  "Jag vill ha en kontakt sida.",
  "Lägg gärna till en undersida om priser.",
  "Sidan Om oss ska berätta vår historia.",
  "Vi behöver en kontaktsida.",
  "Kontaktsidan ska ha en karta.",
  "Prislistan ska ligga på en egen sida.",
  "Gör separata sidor för tjänster och priser.",
  "Sajten ska ha flera sidor.",
  "En flersidig sajt för vår byrå.",
  "Undersidorna ska ha samma stil.",
  "Lägg till en sida där besökare kan boka tid.",
  "Vi vill ha en bokningssida.",
  "Bygg en hemsida med fyra sidor.",
  "Skapa en ny sida med galleri.",
  "Vi vill ha en separat sida för bokning.",
  "I want a pricing page.",
];
/** Phrases the patterns miss («priserna» is not «priser», «bokning» is not «boka»): with a brief the page becomes a suggestion. */
const FALLS_TO_SUGGESTION: Array<[phrase: string, path: string]> = [
  ["Sidan för priserna ska vara tydlig.", "/priser"],
  ["En sida för bokning ska finnas.", "/boka"],
];
/** The four that fell when the topic test lost its own word list (question B): all fall under `interpretation`. */
const FELL_IN_B: Array<[phrase: string, path: string]> = [
  ["Sidan Om oss ska berätta vår historia.", "/om-oss"],
  ["Om oss-sidan ska ha bilder på personalen.", "/om-oss"],
  ["Vi vill ha en bokningssida.", "/boka"],
  ["Sidan för priserna ska vara tydlig.", "/priser"],
];
/** Granskning 2 (N1): the reviewer's count phrases and the count `preview` reads. */
const COUNT_PHRASES: Array<[phrase: string, count: number]> = [
  ["Gör en hemsida på 3 sidor åt min målerifirma.", 3],
  ["Jag behöver 3 sidor åt min hundfrisering", 3],
  ["Hemsida 4 sidor tack.", 4],
  ["2 sidor typ", 2],
  ["En hemsida med tre sidor, start om oss och kontakt", 3],
  ["fyra sidor räcker", 4],
  ["Bygg 3 sidor: start, tjänster, kontakt", 3],
  ["3 sidor start tjänster kontakt", 3],
  ["Jag vill ha 5 sidor ungefär", 5],
  ["3 sidor bara", 3],
  ["Vi vill ha tre sidor till att börja med", 3],
  ["Hemsidan ska ha 4 sidor/undersidor", 4],
  ["4 sidor (start, om, tjänster, kontakt)", 4],
  ["three pages please", 3],
  ["a site with 3 pages for my bakery", 3],
  ["5 routes", 5],
];
const COUNT_BRIEF = {
  pages: ["/", "/tjanster", "/om-oss", "/kontakt", "/priser", "/galleri"].map((path) => ({
    name: path === "/" ? "Start" : path.slice(1), path, purpose: "Sida.", sections: [],
  })),
};
const BRIEF_WITH_TOPICS = {
  pages: [
    ...BRIEF.pages,
    { name: "Om oss", path: "/om-oss", purpose: "Berätta om företaget.", sections: [] },
    { name: "Priser", path: "/priser", purpose: "Visa priserna.", sections: [] },
  ],
};

/** The page is a suggestion, and the customer's summary and Alina's context name it. */
function expectSuggestionReachesCustomerAndAlina(plan: ReturnType<typeof buildRoutePlan>, path: string) {
  expect(plan.pageCountSource).toBe("default");
  expect(paths(plan)).not.toContain(path);
  const suggestion = plan.suggestedPages?.find((page) => page.path === path);
  expect(suggestion).toBeDefined();
  const receipt = buildTurnSummaryReceipt({
    generationMode: "init",
    files: [{ path: "app/page.tsx", content: "x" }],
    plannedRoutes: plan.routes,
    suggestedPages: plan.suggestedPages,
  });
  expect(receipt.fallbackSummary).toContain(`(${path})`);
  const snapshot = buildPersistedOrchestrationSnapshot({ streamMeta: { suggestedPages: plan.suggestedPages }, versionId: "v1", chatId: "c1" });
  expect(buildSuggestedPagesContext(snapshot, ["/"])).toContain(`Bygg en ny sida på ${path}`);
}
const LEAVES_DEFAULT_ON = [
  "Skapa en sida för Kalles VVS i Borås.",
  "Gör en ny sida för Bageriet Linnea.",
  "Hjälp mig skapa en sida för min frisörsalong.",
  "En snygg sida för vår restaurang i Malmö.",
  "Sidan ska kännas modern och trygg.",
  "Startsidan ska visa våra tjänster och priser.",
  "Vi vill ha en hemsida med bokning och kontaktformulär.",
  "Bygg en webbsida för vårt kafé.",
  "En landningssida för vår nya kampanj.",
  "Logotypen ska synas högst upp på sidan.",
  "Gör en sida åt min firma.",
  "Vi behöver en ny sida för företaget.",
  "Make a page for my bakery.",
];

describe("first build: the customer's own words choose the pages", () => {
  it.each(TURNS_DEFAULT_OFF)("«%s» turns the default off", (phrase) => {
    const order = `${ORDER} ${phrase}`;
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order });
    expect(plan.pageCountSource).not.toBe("default");
    expect(plan.suggestedPages).toBeUndefined();
    expect(paths(plan).length).toBeGreaterThan(1);
  });

  it.each(LEAVES_DEFAULT_ON)("«%s» leaves the default on", (phrase) => {
    const order = `${ORDER} ${phrase}`;
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order });
    expect(plan.pageCountSource).toBe("default");
    expect(paths(plan)).toEqual(["/"]);
  });

  it.each(FALLS_TO_SUGGESTION)("«%s» is not recognised, and its page %s is saved as a suggestion, never dropped", (phrase, path) => {
    const order = `${ORDER} ${phrase}`;
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: BRIEF_WITH_TOPICS });
    expectSuggestionReachesCustomerAndAlina(plan, path);
  });

  it("keeps the pages the customer asked for in plain Swedish, as before the default", () => {
    const order = "Bygg en sajt för Snickeri Berg. Vi vill ha en sida för priser och en sida för kontakt.";
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null });
    const before = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null, firstBuildPageCount: null });
    expect(paths(plan)).toEqual(expect.arrayContaining(["/pricing", "/contact"]));
    expect(paths(plan)).toEqual(paths(before));
  });

  // N1 on #2165 (review 2): the reviewer's count phrases. A count in the text
  // is read exactly as on `preview` and turns the default off, in every mode.
  it.each(COUNT_PHRASES)("«%s» plans %s pages, as on preview", (phrase, count) => {
    expect(detectExplicitPageCount(phrase)).toBe(count);
    for (const mode of ["keyword", "interpretation"] as const) {
      const params = { ...BASE, prompt: phrase, originalCustomerPrompt: phrase, brief: COUNT_BRIEF };
      const plan = planRoutesWithShadow(params, { mode: () => mode }).plan;
      const asOnPreview = planRoutesWithShadow({ ...params, firstBuildPageCount: null }, { mode: () => mode }).plan;
      expect(plan.pageCountSource).not.toBe("default");
      expect(paths(plan)).toHaveLength(Math.min(count, MAX_ROUTES_PER_GENERATION));
      expect(paths(plan)).toEqual(paths(asOnPreview));
    }
  });

  it("reads a counted noun or a document's pages as a count, as on preview (known limitation until PR-6/PR-11)", () => {
    for (const phrase of ["Vi har 5 sidor erfarenhet.", "En meny på två sidor."]) {
      const order = `${ORDER} ${phrase}`;
      const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order });
      expect(plan.pageCountSource).not.toBe("default");
      expect(paths(plan)).toEqual(paths(buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, firstBuildPageCount: null })));
    }
  });
});

describe("first build: the page words follow `matching.routePlan` (plan §4 rad 26)", () => {
  const withMode = (mode: "keyword" | "shadow" | "interpretation", log?: (message: string, payload: unknown) => void) =>
    ({ mode: () => mode, log: log ?? (() => {}) });
  const ASKED = `${ORDER} Vi vill ha en sida för priser och en sida för kontakt.`;
  const asked = { ...BASE, prompt: ASKED, originalCustomerPrompt: ASKED, brief: BRIEF_WITH_TOPICS };

  it("keyword: the customer's words turn the default off", () => {
    const { plan } = planRoutesWithShadow(asked, withMode("keyword"));
    expect(plan.pageCountSource).not.toBe("default");
    expect(paths(plan).length).toBeGreaterThan(1);
  });

  it("interpretation: the words are not read; the brief decides, the default holds and the pages are suggestions", () => {
    const { plan } = planRoutesWithShadow(asked, withMode("interpretation"));
    expect(paths(plan)).toEqual(["/"]);
    expect(plan.pageCountSource).toBe("default");
    expect(plan.suggestedPages?.map(({ path }) => path)).toEqual(expect.arrayContaining(["/priser", "/om-oss", "/tjanster"]));
    // Byggval's count and a literal path still decide there.
    const counted = planRoutesWithShadow({ ...asked, pageCountHint: 3 }, withMode("interpretation")).plan;
    expect(counted.pageCountSource).not.toBe("default");
    expect(paths(counted)).toHaveLength(3);
    const literal = `${ORDER} Lägg till en sida på /priser.`;
    expect(paths(planRoutesWithShadow({ ...asked, prompt: literal, originalCustomerPrompt: literal }, withMode("interpretation")).plan))
      .toContain("/priser");
  });

  it.each(FELL_IN_B)("interpretation: «%s» keeps the default, and %s is a suggestion for the customer and Alina", (phrase, path) => {
    const order = `${ORDER} ${phrase}`;
    const { plan } = planRoutesWithShadow(
      { ...BASE, prompt: order, originalCustomerPrompt: order, brief: BRIEF_WITH_TOPICS },
      withMode("interpretation"),
    );
    expectSuggestionReachesCustomerAndAlina(plan, path);
  });

  it("shadow: today's plan decides, and the difference is logged without steering", () => {
    const logged: unknown[] = [];
    const { plan, shadowPlan } = planRoutesWithShadow(asked, withMode("shadow", (_message, payload) => logged.push(payload)));
    expect(plan).toEqual(planRoutesWithShadow(asked, withMode("keyword")).plan);
    expect(paths(shadowPlan!)).toEqual(["/"]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ point: "routePlan", agreed: ["route:/"], interpretationOnly: [], same: false });
    expect((logged[0] as { keywordOnly: string[] }).keywordOnly.length).toBeGreaterThan(0);
  });
});

// The topic test has no topic list of its own (the frames have frame words): it is exactly the route plan's
// `WEBSITE_ROUTE_PATTERNS` (M07). The corpus is the word list round 1 had.
const TOPIC_CORPUS = [
  "kontakt", "pris", "priser", "boka", "bokning", "galleri", "bild", "bilder", "tjänst", "tjänster", "meny",
  "team", "personal", "medarbetare", "faq", "frågor", "nyhet", "nyheter", "blogg", "jobb", "karriär", "event",
  "evenemang", "kurs", "kurser", "utbildning", "referens", "referenser", "produkt", "produkter", "sortiment",
  "recension", "omdöme", "portfolio", "öppettid", "öppettider", "hitta hit", "offert", "statistik", "inloggning",
  "medlem", "oss", "om oss", "historik", "historia", "erbjudande", "behandling", "behandlingar", "nyhetsbrev",
  "villkor", "integritet", "kategori", "anmälan", "lediga", "arbetssätt", "erfarenhet", "bra", "ljus", "pricing",
  "about", "contact", "services", "gallery", "booking", "menu", "careers",
];

describe("first build: the topic test is the route plan's patterns (M07)", () => {
  it.each(TOPIC_CORPUS)("%s", (word) => {
    expect(isPageTopic(word)).toBe(WEBSITE_ROUTE_PATTERNS.some(({ match }) => match.test(word)));
  });
});

describe("first build: shop pages", () => {
  const SHOP_BRIEF = {
    pages: [
      { name: "Start", path: "/", sections: [{ type: "hero", heading: "Välkommen" }] },
      { name: "Produkter", path: "/produkter", purpose: "Visa sortimentet.", sections: [{ type: "products", heading: "Alla produkter" }] },
      { name: "Kategorier", path: "/categories", purpose: "Bläddra per kategori.", sections: [{ type: "grid", heading: "Kategorier" }] },
      { name: "Om oss", path: "/om-oss", purpose: "Berätta om butiken.", sections: [] },
    ],
  };
  const shop = { ...BASE, resolvedScaffold: getScaffoldById("ecommerce") ?? null, brief: SHOP_BRIEF };

  it("keeps the Swedish brief's product page in the brief the code generation reads (F3)", () => {
    const plan = buildRoutePlan(shop);
    expect(paths(plan)).toEqual(expect.arrayContaining(["/", "/products"]));
    const scoped = scopeBriefToPlannedPages(SHOP_BRIEF, plan) as typeof SHOP_BRIEF;
    const products = scoped.pages.find((page) => page.path === "/produkter");
    expect(products?.purpose).toBe("Visa sortimentet.");
    expect(products?.sections.map(({ heading }) => heading)).toEqual(["Alla produkter"]);
  });

  it("saves a brief page the shop scaffold declares as a suggestion, and never the cart drawer (F4)", () => {
    const plan = buildRoutePlan(shop);
    expect(paths(plan)).not.toContain("/categories");
    const suggested = plan.suggestedPages?.map(({ path }) => path) ?? [];
    expect(suggested).toEqual(expect.arrayContaining(["/categories", "/om-oss"]));
    expect(suggested).not.toContain("/cart");
    const scoped = scopeBriefToPlannedPages(SHOP_BRIEF, plan) as typeof SHOP_BRIEF;
    expect(JSON.stringify(scoped.pages[0]!.sections)).toContain('id=\\"categories\\"');
  });
});

describe("first build: the mail link's chosen parts are the suggestions (F6)", () => {
  const site = { template: "it" };
  const chosen = ["start", "tjanster", "kunder", "arbetssatt", "om-oss", "kontakt"];
  const order = "Bygg vår sajt. Sajten ska ha: Startsida, Tjänster, Kunder och uppdrag, Så arbetar vi, Om oss och Kontakt.";

  it("saves every chosen part except the start page, in Swedish, in place of the plan's guesses", () => {
    const topics = alinaPlanPageTopics(site, [], chosen);
    expect(topics.map(({ path, name }) => `${name} ${path}`)).toEqual([
      "Tjänster /tjanster", "Kunder och uppdrag /kunder", "Så arbetar vi /arbetssatt", "Om oss /om-oss", "Kontakt /kontakt",
    ]);
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null, pageTopics: topics });
    expect(paths(plan)).toEqual(["/"]);
    expect(plan.suggestedPages).toEqual(topics);
    expect(plan.suggestedPages!.every(({ summary }) => summary.includes("följdbygge"))).toBe(true);
    // Without the parts the plan falls back to its own guesses, in English names.
    const guessed = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null });
    expect(guessed.suggestedPages?.length ?? 0).toBeLessThan(topics.length);
  });

  it("saves them also when the company ticked one page, and never on a follow-up", () => {
    const topics = alinaPlanPageTopics(site, [], chosen);
    const ticked = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null, pageTopics: topics, pageCountHint: 1 });
    expect(ticked.suggestedPages?.map(({ path }) => path)).toEqual(topics.map(({ path }) => path));
    const followUp = buildRoutePlan({ ...BASE, prompt: "Gör rubrikerna större.", generationMode: "followUp", existingRoutePaths: ["/"], pageTopics: topics });
    expect(followUp.suggestedPages).toBeUndefined();
  });

  it("makes the chosen parts full sections: no short-section line and no duplicate teaser sections (N2)", () => {
    const topics = alinaPlanPageTopics(site, [], chosen);
    const render = (plan: ReturnType<typeof buildRoutePlan>) => renderRoutePlanBlock({
      routePlan: plan, buildSpec: null, isFollowUp: false, chatId: null, userPrompt: order, resolvedScaffold: null,
    }).join("\n");
    // The mail link: the parts get their ids and the link rule, nothing that shortens them.
    const parts = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, pageTopics: topics });
    expect(parts.suggestedPagesSource).toBe("customer-parts");
    const partsBlock = render(parts);
    expect(partsBlock).toContain("### The chosen parts are sections on `/` now (pages later)");
    expect(partsBlock).toContain('id="kontakt"');
    expect(partsBlock).toContain("Never link to `/kontakt`");
    expect(partsBlock).not.toContain("Keep each of these sections short");
    expect(partsBlock).not.toContain("Topics left for later pages");
    // Everything the mail link gets from the route plan says full sections, never
    // short ones (R3-1): the Why line, the heading and the line per part.
    expect(parts.reason).toContain("become full sections on /");
    expect(partsBlock).toContain(parts.reason);
    expect(partsBlock).not.toMatch(/\bshort\b/i);
    const scopedParts = scopeBriefToPlannedPages(BRIEF, parts) as typeof BRIEF;
    expect(scopedParts.pages[0]!.sections).toEqual(BRIEF.pages[0]!.sections);
    // Every other path keeps the short teaser sections and the line.
    const guessed = buildRoutePlan(BASE);
    expect(guessed.suggestedPagesSource).toBeUndefined();
    const guessedBlock = render(guessed);
    expect(guessedBlock).toContain("Keep each of these sections short");
    // The builder's own first build keeps the teaser design, in its exact words.
    expect(guessed.reason).toContain("become short sections on / with in-page anchors; they are suggestions for later rounds, not pages now.");
    expect(guessedBlock).toContain(guessed.reason);
    expect(guessedBlock).toContain("### Topics left for later pages (sections on `/` now)");
    const scopedGuessed = scopeBriefToPlannedPages(BRIEF, guessed) as typeof BRIEF;
    expect(scopedGuessed.pages[0]!.sections.length).toBeGreaterThan(BRIEF.pages[0]!.sections.length);
  });

  it("never gives the campaign's first build the short teaser line, also without chosen parts (F5)", () => {
    const render = (plan: ReturnType<typeof buildRoutePlan>) => renderRoutePlanBlock({
      routePlan: plan, buildSpec: null, isFollowUp: false, chatId: null, userPrompt: ORDER, resolvedScaffold: null,
    }).join("\n");
    // A campaign build without a plan: the left-out pages are still saved, with their ids and the link rule.
    const campaign = buildRoutePlan({ ...BASE, campaignFirstBuild: true });
    expect(campaign.suggestedPagesSource).toBe("campaign");
    expect(campaign.suggestedPages?.map(({ path }) => path)).toEqual(buildRoutePlan(BASE).suggestedPages?.map(({ path }) => path));
    expect(campaign.reason).toContain("become sections on / with in-page anchors, built like the start page's other sections");
    const block = render(campaign);
    expect(block).toContain(campaign.reason);
    expect(block).toContain('id="tjanster"');
    expect(block).toContain("Never link to `/tjanster`");
    expect(block).toContain("the draft's own section on this topic when it has one");
    expect(block).not.toMatch(/\bshort\b|two or three sentences/i);
    // The brief the code generation reads: a section per left-out page, never the short form.
    const scoped = scopeBriefToPlannedPages(BRIEF, campaign) as typeof BRIEF;
    const added = JSON.stringify(scoped.pages[0]!.sections.slice(BRIEF.pages[0]!.sections.length));
    expect(added).toContain('id=\\"tjanster\\"');
    expect(added).toContain("built like the start page's other sections");
    expect(added).not.toMatch(/\bshort\b|two or three sentences/i);
    // With chosen parts the campaign build keeps the parts' own form.
    const topics = alinaPlanPageTopics({ template: "it" }, [], ["start", "tjanster", "om-oss", "kontakt"]);
    expect(buildRoutePlan({ ...BASE, campaignFirstBuild: true, pageTopics: topics }).suggestedPagesSource).toBe("customer-parts");
    // A follow-up has no suggestions, campaign or not.
    const followUp = buildRoutePlan({ ...BASE, campaignFirstBuild: true, generationMode: "followUp", existingRoutePaths: ["/"] });
    expect(followUp.suggestedPagesSource).toBeUndefined();
  });
});

// L4 PR D, prov 2: the sketch build sends the confirmed order, the plan's
// `routeLine` and `pageCount`, and its `pageTopics`. The route plan must keep
// exactly the sketch's kept routes and save the rest as suggestions, whatever
// the brief or the order's own words plan.
describe("first build: the locked sketch's pages (L4 PR D)", () => {
  const plan = planSketchBuild(acceptanceFrozen(), { dossierFor: sketchDossierResolver(getAllDossiers()) })!;
  const kept = plan.keptRoutes.map(({ path }) => path);
  const sketchParams = (order: string, brief: Record<string, unknown> | null) => {
    const message = [order, plan.routeLine].join("\n\n");
    return {
      ...BASE, prompt: message, originalCustomerPrompt: message, brief: brief && lockBriefPagesToSketch(brief, plan),
      pageCountHint: plan.choices.pageCount, pageTopics: plan.pageTopics,
    };
  };

  it.each([
    ["without a brief", ORDER, null],
    ["with a brief that plans other pages", ORDER, BRIEF_WITH_TOPICS],
    ["when the order names other pages", `${ORDER} Vi vill ha en sida för priser och en sida för kontakt.`, BRIEF],
  ])("keeps exactly the kept routes %s, in both page readings", (_label, order, brief) => {
    expect(kept).toEqual(["/", "/meny", "/kontakt"]);
    for (const mode of ["keyword", "interpretation"] as const) {
      const routePlan = planRoutesWithShadow(sketchParams(order, brief), { mode: () => mode }).plan;
      expect(paths(routePlan), mode).toEqual(kept);
      expect(routePlan.suggestedPages, mode).toEqual(plan.pageTopics);
      expect(routePlan.suggestedPagesSource, mode).toBe("customer-parts");
    }
  });

  it("needs the brief locked to the sketch: an unlocked brief's pages win the page count", () => {
    const unlocked = buildRoutePlan({ ...sketchParams(ORDER, null), brief: BRIEF_WITH_TOPICS });
    expect(paths(unlocked)).not.toEqual(kept);
    expect(lockBriefPagesToSketch(BRIEF_WITH_TOPICS, plan).pages).toEqual([
      BRIEF.pages[0],
      { name: "Meny", path: "/meny", sections: [] },
      { name: "Kontakt", path: "/kontakt", sections: [] },
    ]);
  });

  it("refuses an address with å, ä or ö: the route plan would drop it, so the plan never sends it (S3)", () => {
    const sketch = acceptanceFrozen().basis.sketch!;
    const renamed = {
      ...sketch,
      routes: sketch.routes.map((route) => route.path === "/meny" ? { ...route, path: "/måltider" } : route),
      parts: sketch.parts.map((part) => part.route === "/meny" ? { ...part, route: "/måltider" } : part),
    };
    const refused = planSketchBuild(acceptanceFrozen({ sketch: renamed }), { dossierFor: sketchDossierResolver(getAllDossiers()) })!;
    expect(refused.report.find((item) => item.key === "routeLine")).toMatchObject({ outcome: "rejected", ids: ["/måltider"] });
    // Why it is refused, not reduced: the route plan cannot read the path from the line.
    const message = [ORDER, refused.routeLine].join("\n\n");
    const routePlan = buildRoutePlan({ ...BASE, prompt: message, originalCustomerPrompt: message, brief: null, pageCountHint: 3, pageTopics: refused.pageTopics });
    expect(paths(routePlan)).not.toContain("/måltider");
  });

  it("names the page over the limit as a section on / with its anchor, never as a link", () => {
    const routePlan = buildRoutePlan(sketchParams(ORDER, null));
    const block = renderRoutePlanBlock({
      routePlan, buildSpec: null, isFollowUp: false, chatId: null, userPrompt: ORDER, resolvedScaffold: null,
    }).join("\n");
    expect(block).toContain('id="om-oss"');
    expect(block).toContain("Never link to `/om-oss`");
  });
});

describe("first build: no dead menu links", () => {
  it("tells the model to link the left-out topics to home page anchors only", () => {
    const plan = buildRoutePlan(BASE);
    const block = renderRoutePlanBlock({
      routePlan: plan, buildSpec: null, isFollowUp: false, chatId: null, userPrompt: ORDER, resolvedScaffold: null,
    }).join("\n");
    expect(block).toContain("One-page order");
    expect(block).toContain('id="tjanster"');
    expect(block).toContain("Never link to `/tjanster`");
    const canonical = block.split("### Canonical route paths")[1]!.split("Hard rules")[0]!;
    expect(canonical).not.toContain("/tjanster");
  });

  it("turns the brief's left-out pages into short home page sections with those ids", () => {
    const plan = buildRoutePlan(BASE);
    const scoped = scopeBriefToPlannedPages(BRIEF, plan) as typeof BRIEF;
    expect(scoped.pages.map(({ path }) => path)).toEqual(["/"]);
    const headings = scoped.pages[0]!.sections.map(({ heading }) => heading);
    expect(headings).toEqual(["Brandskydd för företag", "Tjänster och utrustning", "Utbildningar", "Boka"]);
    expect(JSON.stringify(scoped.pages[0]!.sections.at(-1))).toContain('id=\\"boka\\"');
  });

  it("points a literal menu link to a page that was not built at its section", () => {
    const plan = buildRoutePlan(BASE);
    const header = {
      path: "components/site-header.tsx", language: "tsx",
      content: 'const nav = [{ label: "Tjänster", href: "/tjanster" }, { label: "Kontakt", href: "#kontakt" }];\nexport function SiteHeader() { return <a href="/boka">Boka</a>; }\n',
    };
    const [rewritten] = linkSuggestedPagesToAnchors([header, { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main />; }" }], plan);
    expect(rewritten!.content).toContain('href: "/#tjanster"');
    expect(rewritten!.content).toContain('href="/#boka"');
    expect(rewritten!.content).toContain('href: "#kontakt"');
    // A page the model made anyway keeps its link.
    const kept = linkSuggestedPagesToAnchors([header, { path: "app/tjanster/page.tsx", language: "tsx", content: "export default function P() { return null; }" }], plan);
    expect(kept[0]!.content).toContain('href: "/tjanster"');
  });

  it("points a link to the suggestion's locale twin at the same section (N7)", () => {
    const topics = alinaPlanPageTopics({ template: "it" }, [], ["start", "tjanster", "kontakt"]);
    const plan = buildRoutePlan({ ...BASE, brief: null, pageTopics: topics });
    expect(plan.suggestedPages?.map(({ path }) => path)).toEqual(["/tjanster", "/kontakt"]);
    const header = {
      path: "components/site-header.tsx", language: "tsx",
      content: 'const nav = [{ label: "Contact", href: "/contact" }, { label: "Services", href: "/services" }];\n',
    };
    const home = { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main />; }" };
    const [rewritten] = linkSuggestedPagesToAnchors([header, home], plan);
    expect(rewritten!.content).toContain('href: "/#kontakt"');
    expect(rewritten!.content).toContain('href: "/#tjanster"');
    // A page the model made under the twin's path keeps its link.
    const twinPage = { path: "app/contact/page.tsx", language: "tsx", content: "export default function P() { return null; }" };
    expect(linkSuggestedPagesToAnchors([header, twinPage], plan)[0]!.content).toContain('href: "/contact"');
  });

  it("rewrites the links in the delivery step finalize runs (F10)", () => {
    const plan = buildRoutePlan(BASE);
    const header = { path: "components/site-header.tsx", language: "tsx", content: 'export function H() { return <a href="/utbildningar">Utbildningar</a>; }\n' };
    const home = { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main />; }" };
    const delivered = scopeOnePageDelivery([header, home], plan);
    expect(delivered.find(({ path }) => path === header.path)!.content).toContain('href="/#utbildningar"');
  });

  it("keeps the visitor counter's /statistik page and its links on a one-page first build", () => {
    // The `visitor-counter` block installs app/statistik/page.tsx itself. Planned
    // in the brief, /statistik is a suggestion, but the block's page is kept and
    // so are links to it, and the customer is not offered a page that exists.
    const brief = { pages: [...BRIEF.pages, { name: "Statistik", path: "/statistik", purpose: "Besöken per dag." }] };
    const plan = buildRoutePlan({ ...BASE, brief, firstBuildPageCount: 1 });
    expect(paths(plan)).toEqual(["/"]);
    const stats = {
      path: "app/statistik/page.tsx", language: "tsx",
      content: 'import { VisitorStats } from "@/components/visitor-stats";\nexport default function StatistikPage() { return <VisitorStats />; }\n',
    };
    const footer = { path: "components/site-footer.tsx", language: "tsx", content: 'export function F() { return <a href="/statistik">Statistik</a>; }\n' };
    const home = { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main />; }" };
    const delivered = scopeOnePageDelivery([home, stats, footer], plan);
    expect(delivered.map(({ path }) => path)).toContain("app/statistik/page.tsx");
    expect(delivered.find(({ path }) => path === footer.path)!.content).toContain('href="/statistik"');
    const receipt = buildTurnSummaryReceipt({
      generationMode: "init",
      files: delivered.map(({ path, content }) => ({ path, content })),
      plannedRoutes: plan.routes,
      suggestedPages: plan.suggestedPages,
    });
    expect(receipt.fallbackSummary).not.toContain("(/statistik)");
  });
});

describe("first build: the suggestions reach the customer and Alina", () => {
  it("survives the snapshot's key budget and reaches Alina's context", () => {
    const plan = buildRoutePlan(BASE);
    const filler = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [`k${index}`, index]));
    const snapshot = buildPersistedOrchestrationSnapshot({
      streamMeta: { ...filler, suggestedPages: plan.suggestedPages },
      versionId: "v1",
      chatId: "c1",
    });
    expect(snapshot.suggestedPages).toEqual(plan.suggestedPages);
    const context = buildSuggestedPagesContext(snapshot, ["/", "/boka"])!;
    expect(context).toContain("start_build");
    expect(context).toContain("Tjänster och utrustning");
    expect(context).toContain("Bygg en ny sida på /utbildningar. Flytta innehållet från avsnittet #utbildningar");
    // A page the site already has is not offered again.
    expect(context).not.toContain('"path":"/boka"');
    expect(buildSuggestedPagesContext({}, ["/"])).toBeNull();
  });

  it("gives Alina Swedish names, also for an English name saved earlier (F7)", () => {
    const order = "Bygg vår sajt. Besökarna ska kunna boka och kontakta oss.";
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief: null });
    expect(plan.suggestedPages?.map(({ name }) => name)).not.toContain("Booking");
    const saved = { suggestedPages: [{ path: "/booking", name: "Booking", summary: "En egen sida för booking.", anchor: "booking" }] };
    const context = buildSuggestedPagesContext(saved, ["/"])!;
    expect(context).toContain('"name":"Bokning"');
    expect(context).not.toContain('"name":"Booking"');
  });

  it("names the suggestions in the first build's summary, also after the model's prose", () => {
    const plan = buildRoutePlan(BASE);
    const receipt = buildTurnSummaryReceipt({
      generationMode: "init",
      files: [{ path: "app/page.tsx", content: "x" }],
      plannedRoutes: plan.routes,
      suggestedPages: plan.suggestedPages,
    });
    expect(receipt.fallbackSummary).toContain("Förslag på fler sidor: Tjänster och utrustning (/tjanster), Utbildningar (/utbildningar) och Boka (/boka).");
    expect(receipt.outcomeSummary).toContain("«Bygg en ny sida på /tjanster»");
    expect(receipt.outcomeSummary).toContain("Sidförslag: Tjänster och utrustning (/tjanster): Beskriva");
  });

  it("names a keyword-guessed suggestion in Swedish for the customer", () => {
    // Measured 2026-12-10 on the mail link's path: no brief pages, so the
    // suggestions were the route plan's guessed "Booking" and "Contact".
    const receipt = buildTurnSummaryReceipt({
      generationMode: "init",
      files: [{ path: "app/page.tsx", content: "x" }],
      plannedRoutes: [{ path: "/", name: "Home" }] as never,
      suggestedPages: [
        { path: "/booking", name: "Booking", summary: "", anchor: "booking" },
        { path: "/contact", name: "Contact", summary: "", anchor: "contact" },
      ],
    });
    expect(receipt.fallbackSummary).toContain("Förslag på fler sidor: Bokning (/booking) och Kontakt (/contact).");
  });
});
