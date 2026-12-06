import { describe, expect, it } from "vitest";

import { inferDomain } from "@/lib/builder/domain-inference";
import { matchScaffold } from "../scaffolds";
import { shortlistDesignVariants } from "../scaffold-variants/matcher";
import { getVariantById } from "../scaffold-variants/registry";
import { decideVariantTemplateReference } from "../scaffold-variants/template-inspiration";
import { checkDesignExpectations } from "./checks";
import { EVAL_PROMPTS } from "./prompts";

/**
 * H08: the trades and publishing prompts only checked file counts and
 * compilation, so the wrong profile, variant or template stayed green. These
 * assertions run the deterministic part of the expectation without a model.
 */
describe("eval design expectations (H08)", () => {
  const designed = EVAL_PROMPTS.filter((evalPrompt) => evalPrompt.expected.design);

  it("covers the trades and publishing prompts", () => {
    expect(designed.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["plumber-local-trade", "news-magazine"]),
    );
  });

  it.each(designed.map((evalPrompt) => [evalPrompt.id, evalPrompt] as const))(
    "holds for %s before any model call",
    (_id, evalPrompt) => {
      const design = evalPrompt.expected.design!;
      const scaffold = matchScaffold(evalPrompt.prompt, evalPrompt.intent);
      const candidates = shortlistDesignVariants({ prompt: evalPrompt.prompt, scaffoldId: scaffold?.id ?? null });
      const variant = getVariantById(scaffold?.id, design.variantCandidate);
      // Customer builds search the catalog too (finalize-prompts).
      const decision = decideVariantTemplateReference(variant, {
        searchCatalog: true,
        selectionContext: { prompt: evalPrompt.prompt },
      });

      expect(variant?.id).toBe(design.variantCandidate);
      expect(
        checkDesignExpectations(design, {
          domainProfile: inferDomain(evalPrompt.prompt),
          candidateIds: candidates.map(({ id }) => id),
          variantId: variant?.id ?? null,
          templateDecision: decision.reference?.templateId ?? decision.status,
        }),
      ).toMatchObject({ passed: true });
    },
  );

  it("fails on the wrong profile, a missing candidate or a template outside the allowed set", () => {
    expect(
      checkDesignExpectations(
        { domainProfile: "trades", variantCandidate: "warm-local", templateDecisions: ["abstained"] },
        {
          domainProfile: "restaurant",
          candidateIds: ["evening-venue"],
          variantId: "warm-local",
          templateDecision: "GN3Z2rw5BZz",
        },
      ),
    ).toMatchObject({ name: "design-expectations", passed: false, score: 0 });
  });

  // H08 review: the allowed templates are the expected variant's. When the
  // brief picks another candidate, its own template is not a critical failure.
  it("judges the template decision only for the expected variant", () => {
    const plumber = EVAL_PROMPTS.find(({ id }) => id === "plumber-local-trade")!.expected.design!;
    const observed = { domainProfile: "trades", candidateIds: ["warm-local", "evening-venue", "corporate-grid"] };

    expect(
      checkDesignExpectations(plumber, { ...observed, variantId: "evening-venue", templateDecision: "lJXGkoM1koN" }),
    ).toMatchObject({ passed: true, score: 1 });
    expect(
      checkDesignExpectations(plumber, { ...observed, variantId: "warm-local", templateDecision: "GN3Z2rw5BZz" }),
    ).toMatchObject({ passed: false, message: expect.stringContaining("GN3Z2rw5BZz for warm-local") });
  });

  it("accepts each of editorial-serif's own sources for the news magazine, not a catalog template", () => {
    const news = EVAL_PROMPTS.find(({ id }) => id === "news-magazine")!.expected.design!;
    const editorialSerif = getVariantById("blog", "editorial-serif");
    const observed = { domainProfile: "publishing", candidateIds: ["editorial-serif"], variantId: "editorial-serif" };

    for (const templateId of editorialSerif?.sourceTemplateIds ?? []) {
      expect(checkDesignExpectations(news, { ...observed, templateDecision: templateId })).toMatchObject({ passed: true });
    }
    expect(editorialSerif?.sourceTemplateIds).toContain("XOMN4texeRO");
    expect(checkDesignExpectations(news, { ...observed, templateDecision: "GN3Z2rw5BZz" })).toMatchObject({
      passed: false,
    });
  });
});
