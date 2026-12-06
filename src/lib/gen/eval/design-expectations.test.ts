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
      const decision = decideVariantTemplateReference(variant, {
        selectionContext: { prompt: evalPrompt.prompt },
      });

      expect(variant?.id).toBe(design.variantCandidate);
      expect(
        checkDesignExpectations(design, {
          domainProfile: inferDomain(evalPrompt.prompt),
          candidateIds: candidates.map(({ id }) => id),
          templateDecision: decision.reference?.templateId ?? decision.status,
        }),
      ).toMatchObject({ passed: true });
    },
  );

  it("fails on the wrong profile, a missing candidate or a template outside the allowed set", () => {
    expect(
      checkDesignExpectations(
        { domainProfile: "trades", variantCandidate: "warm-local", templateDecisions: ["abstained"] },
        { domainProfile: "restaurant", candidateIds: ["evening-venue"], templateDecision: "GN3Z2rw5BZz" },
      ),
    ).toMatchObject({ name: "design-expectations", passed: false, score: 0 });
  });
});
