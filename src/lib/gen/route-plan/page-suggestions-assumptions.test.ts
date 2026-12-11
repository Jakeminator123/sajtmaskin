import { describe, expect, it } from "vitest";
import {
  buildDeepBriefVisibility,
  formatBriefAssumptions,
  readBriefAssumptionLines,
} from "@/lib/builder/deep-brief-visibility";
import { alinaPlanPageTopics } from "@/lib/kostnadsfri/alina-plan";
import { getScaffoldById } from "../scaffolds/registry";
import { renderBriefBlocks } from "../system-prompt/sections/brief-visual-media";
import { describePlannedPagesForCustomer, scopeBriefToPlannedPages } from "./page-suggestions";
import { buildRoutePlan } from "./route-plan-builder";

// G1 (GRANSKNING-G, BYGGBEVIS V1): the card «Så tolkade vi din korta
// beskrivning» showed the brief model's «en startsida och tre undersidor» while
// the first build made the start page only. The plan's own line replaces the
// brief's `pages` assumptions on a first build with suggestions.
const ORDER = "Prevento arbetar med brandskydd i Hylte. Företagskunder ska kunna boka service och utbildningar.";
const PAGES_LINE = "Vi utgår från en startsida och tre undersidor: Tjänster, Utbildningar och Boka.";
const SECTIONS_LINE = "Vi lägger tre tydliga ingångar på startsidan.";
const SECOND_PAGES_LINE = "Boka får en egen sida med formulär.";
const TONE_LINE = "Tonen är saklig och trygg.";
const PAGES = [
  { name: "Start", path: "/", purpose: "Förklara vad Prevento gör.", sections: [{ type: "hero", heading: "Brandskydd för företag" }] },
  { name: "Tjänster och utrustning", path: "/tjanster", purpose: "Beskriva vad Prevento servar.", sections: [{ type: "features", heading: "Service" }] },
  { name: "Utbildningar", path: "/utbildningar", purpose: "Skilja utbildningarna åt.", sections: [{ type: "features", heading: "Kurser" }] },
  { name: "Boka", path: "/boka", purpose: "Låta kunder boka service.", sections: [{ type: "contact", heading: "Boka" }] },
];
function briefWith(assumptions: Array<{ area: string; text: string }>, applied = true) {
  return { oneSentencePitch: "Prevento gör brandskydd.", pages: PAGES, expansion: { applied, assumptions } };
}
const BRIEF = briefWith([
  { area: "pages", text: PAGES_LINE },
  { area: "sections", text: SECTIONS_LINE },
  { area: "pages", text: SECOND_PAGES_LINE },
  { area: "tone", text: TONE_LINE },
]);
const BASE = {
  prompt: ORDER,
  originalCustomerPrompt: ORDER,
  buildIntent: "website" as const,
  brief: BRIEF,
  resolvedScaffold: getScaffoldById("landing-page") ?? null,
  generationMode: "init" as const,
};
const PLANNED_LINE =
  "Vi bygger startsidan nu. Tjänster och utrustning, Utbildningar samt Boka blir avsnitt på startsidan och kan bli egna sidor efteråt.";
const assumedLines = (brief: Record<string, unknown> | null) =>
  renderBriefBlocks(brief as never).filter((line) => line.startsWith("- Assumed: "));

describe("the interpretation card says what the first build makes (G1)", () => {
  it("replaces the brief's page assumptions with the plan's own line when pages were left out", () => {
    const plan = buildRoutePlan(BASE);
    expect(plan.routes.map(({ path }) => path)).toEqual(["/"]);
    expect(plan.suggestedPages?.length).toBe(3);
    const scoped = scopeBriefToPlannedPages(BRIEF, plan);
    // The card (H09) and the admin log read the same lines.
    expect(readBriefAssumptionLines(scoped)).toEqual([PLANNED_LINE, SECTIONS_LINE, TONE_LINE]);
    const card = formatBriefAssumptions(scoped)!;
    expect(card).not.toContain("undersidor");
    expect(card).not.toContain(SECOND_PAGES_LINE);
    expect(buildDeepBriefVisibility(scoped).blueprint).toContain(`• ${PLANNED_LINE}`);
    // The code generation reads the same sentences as «Assumed».
    expect(assumedLines(scoped)).toEqual([
      `- Assumed: ${PLANNED_LINE}`,
      `- Assumed: ${SECTIONS_LINE}`,
      `- Assumed: ${TONE_LINE}`,
    ]);
    // The brief model's own entries are untouched (the cache and the client keep them).
    expect(BRIEF.expansion.assumptions[0]!.text).toBe(PAGES_LINE);
  });

  it("changes nothing when the plan builds every page of the brief («3 sidor»)", () => {
    const brief = { ...BRIEF, pages: PAGES.slice(0, 3) };
    const order = `${ORDER} 3 sidor.`;
    const plan = buildRoutePlan({ ...BASE, prompt: order, originalCustomerPrompt: order, brief, pageCountHint: 3 });
    expect(plan.routes.map(({ path }) => path)).toEqual(["/", "/tjanster", "/utbildningar"]);
    expect(plan.suggestedPages ?? []).toEqual([]);
    expect(scopeBriefToPlannedPages(brief, plan)).toBe(brief);
    expect(readBriefAssumptionLines(scopeBriefToPlannedPages(brief, plan))).toEqual([
      PAGES_LINE, SECTIONS_LINE, SECOND_PAGES_LINE, TONE_LINE,
    ]);
    expect(describePlannedPagesForCustomer(plan, brief)).toBeNull();
    expect(describePlannedPagesForCustomer(null)).toBeNull();
  });

  it("says the same on the mail link's campaign build, with and without the chosen parts", () => {
    const campaign = buildRoutePlan({ ...BASE, campaignFirstBuild: true });
    expect(campaign.suggestedPagesSource).toBe("campaign");
    expect(readBriefAssumptionLines(scopeBriefToPlannedPages(BRIEF, campaign))[0]).toBe(PLANNED_LINE);
    const topics = alinaPlanPageTopics({ template: "it" }, [], ["start", "tjanster", "om-oss", "kontakt"]);
    const parts = buildRoutePlan({ ...BASE, campaignFirstBuild: true, pageTopics: topics });
    expect(parts.suggestedPagesSource).toBe("customer-parts");
    const scoped = scopeBriefToPlannedPages(BRIEF, parts)!;
    expect(readBriefAssumptionLines(scoped)).toEqual([
      "Vi bygger startsidan nu. Tjänster, Om oss och Kontakt blir avsnitt på startsidan och kan bli egna sidor efteråt.",
      SECTIONS_LINE,
      TONE_LINE,
    ]);
    // The chosen parts keep their full sections: no teaser is added to the start page.
    expect((scoped.pages as typeof PAGES)[0]!.sections).toEqual(PAGES[0]!.sections);
  });

  it("puts the plan's line first when the brief assumed no pages", () => {
    const brief = briefWith([{ area: "sections", text: SECTIONS_LINE }, { area: "tone", text: TONE_LINE }]);
    const plan = buildRoutePlan({ ...BASE, brief });
    expect(readBriefAssumptionLines(scopeBriefToPlannedPages(brief, plan))).toEqual([PLANNED_LINE, SECTIONS_LINE, TONE_LINE]);
  });

  it("keeps the schema's eight lines when the line is added first", () => {
    const eight = Array.from({ length: 8 }, (_, index) => ({ area: "copy", text: `Text ${index + 1}.` }));
    const brief = briefWith(eight);
    const scoped = scopeBriefToPlannedPages(brief, buildRoutePlan({ ...BASE, brief }))!;
    // The brief itself stays within `briefExpansionSchema`, not only what the card reads.
    expect((scoped.expansion as { assumptions: unknown[] }).assumptions).toHaveLength(8);
    const lines = readBriefAssumptionLines(scoped);
    expect(lines[0]).toBe(PLANNED_LINE);
    expect(lines.at(-1)).toBe("Text 7.");
  });

  it("adds nothing to an empty list or to an expansion that was not applied", () => {
    const plan = buildRoutePlan(BASE);
    const empty = briefWith([]);
    expect(readBriefAssumptionLines(scopeBriefToPlannedPages(empty, plan))).toEqual([]);
    expect(formatBriefAssumptions(scopeBriefToPlannedPages(empty, plan))).toBeNull();
    const notApplied = briefWith([{ area: "pages", text: PAGES_LINE }], false);
    const scoped = scopeBriefToPlannedPages(notApplied, plan)!;
    expect(readBriefAssumptionLines(scoped)).toEqual([]);
    expect(scoped.expansion).toBe(notApplied.expansion);
    expect(assumedLines(scoped)).toEqual([]);
    const noExpansion = { pages: PAGES };
    expect("expansion" in scopeBriefToPlannedPages(noExpansion, plan)!).toBe(false);
  });

  it("also scopes a brief without pages, where the plan's suggestions came from the order", () => {
    const brief = { expansion: { applied: true, assumptions: [{ area: "pages", text: PAGES_LINE }] } };
    const plan = buildRoutePlan({ ...BASE, brief: null });
    expect(plan.suggestedPages?.length).toBeGreaterThan(0);
    const [line] = readBriefAssumptionLines(scopeBriefToPlannedPages(brief, plan));
    expect(line).toMatch(/^Vi bygger startsidan nu\. /);
    expect(line).not.toContain("undersidor");
  });

  it("names the pages a shop needs among the pages it builds, and one topic in the singular", () => {
    const shopBrief = {
      ...BRIEF,
      pages: [
        { name: "Start", path: "/", sections: [{ type: "hero", heading: "Välkommen" }] },
        { name: "Produkter", path: "/produkter", purpose: "Visa sortimentet.", sections: [{ type: "products", heading: "Alla" }] },
        { name: "Om oss", path: "/om-oss", purpose: "Berätta om butiken.", sections: [] },
      ],
    };
    const plan = buildRoutePlan({ ...BASE, resolvedScaffold: getScaffoldById("ecommerce") ?? null, brief: shopBrief });
    const built = plan.routes.map(({ path }) => path);
    expect(built).toEqual(expect.arrayContaining(["/", "/products"]));
    const line = describePlannedPagesForCustomer(plan, shopBrief)!;
    expect(line).toMatch(/^Vi bygger startsidan(, | och )/);
    expect(line).toContain("Produkter");
    expect(line).not.toContain("Products");
    const one = { ...plan, suggestedPages: plan.suggestedPages!.filter(({ path }) => path === "/om-oss") };
    expect(describePlannedPagesForCustomer(one, shopBrief)).toMatch(
      /Om oss blir ett avsnitt på startsidan och kan bli en egen sida efteråt\.$/,
    );
  });
});
