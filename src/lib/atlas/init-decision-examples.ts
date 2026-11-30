import { getVariantById } from "../gen/scaffold-variants/registry";
import { decideVariantTemplateReference } from "../gen/scaffold-variants/template-inspiration";
import { buildBudgetedSystemPrompt } from "../gen/tokens";
import type { ScaffoldVariant } from "../gen/scaffold-variants";
import type { DynamicContextOptions } from "../gen/system-prompt/types";
import { projectInitVariant } from "../gen/system-prompt/init-variant";
import { renderScaffoldVariantBlock } from "../gen/system-prompt/sections/scaffold-stack";

export function getVariantPromptPreview(variant: ScaffoldVariant, options: DynamicContextOptions) {
  return renderScaffoldVariantBlock(projectInitVariant(variant, options)).join("\n");
}

export function getPortfolioPromptExample() {
  const prompt =
    "Visa ett stort fotografi och tre namngivna projekt. Använd varmvit bakgrund, kolsvart text och roströd accent. Skriv inga påhittade priser, omdömen eller kundsiffror.";
  const variant = getVariantById("portfolio", "showcase-bold");
  return (
    variant && {
      prompt,
      variant: variant.id,
      block: getVariantPromptPreview(variant, { intent: "website", userPrompt: prompt }),
    }
  );
}

/** Re-run the same three inputs every time the canvas or portable atlas is built. */
export function getTemplateDecisionExamples() {
  const cases = [
    { scaffold: "landing-page", variant: "bold-startup", prompt: "YoYo - AI Version Control" },
    { scaffold: "app-shell", variant: "clean-utility", prompt: "Undvik Task Manager." },
    {
      scaffold: "landing-page",
      variant: "bold-startup",
      prompt: "Marsvinsskötsel för dvärguppfödare",
    },
  ] as const;
  return cases.map(({ scaffold, variant, prompt }) => {
    const decision = decideVariantTemplateReference(getVariantById(scaffold, variant), {
      selectionContext: { prompt },
    });
    return {
      scaffold,
      variant,
      prompt,
      title: decision.reference?.title ?? null,
      reason: decision.reason,
    };
  });
}

/** A deliberately small example budget, independent of a real model request. */
export function getBudgetExample() {
  const packed = buildBudgetedSystemPrompt({
    staticCore: "",
    dynamicBudgetTokens: 48,
    dynamicBlocks: [
      { key: "intent", text: "Bygg en portfolio.", priority: 100, required: true },
      {
        key: "brief",
        text: "Visa ett namngivet fotografiskt projekt. ".repeat(12),
        priority: 95,
        required: true,
      },
      { key: "inspiration", text: "Låna rytmen från referensens startsida.", priority: 84 },
    ],
  });
  return {
    budget: packed.budgetTokens,
    full: packed.keptKeys.filter((key) => !packed.truncatedKeys.includes(key)),
    truncated: packed.truncatedKeys,
    dropped: packed.droppedKeys,
  };
}
