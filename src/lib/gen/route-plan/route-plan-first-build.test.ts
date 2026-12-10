import { describe, expect, it } from "vitest";
import { getScaffoldById } from "../scaffolds/registry";
import { renderRoutePlanBlock } from "../system-prompt/sections/routing-and-tooling";
import { buildTurnSummaryReceipt } from "../stream/turn-summary";
import { buildPersistedOrchestrationSnapshot } from "../orchestration-snapshot";
import { buildSuggestedPagesContext } from "@/lib/openclaw/suggested-pages-context";
import { linkSuggestedPagesToAnchors } from "./one-page-delivery";
import { DEFAULT_FIRST_BUILD_PAGE_COUNT } from "./page-ceiling";
import { scopeBriefToPlannedPages, suggestedPageBuildPrompt } from "./page-suggestions";
import { buildRoutePlan } from "./route-plan-builder";
import { isExplicitOnePagePlan } from "./route-plan-types";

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
    expect(context).toContain("Bygg en ny sida på /utbildningar för «Utbildningar».");
    // A page the site already has is not offered again.
    expect(context).not.toContain('"path":"/boka"');
    expect(buildSuggestedPagesContext({}, ["/"])).toBeNull();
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
