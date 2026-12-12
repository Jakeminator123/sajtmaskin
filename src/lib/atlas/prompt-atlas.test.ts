import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_LOOK_IDS } from "@/lib/builder/design-looks";
import { getVariantsForScaffold } from "@/lib/gen/scaffold-variants";
import { getAllScaffolds } from "@/lib/gen/scaffolds/registry";
import { getStaticCoreFromWorkspace } from "@/lib/gen/static-core-loader";
import { resolveTemplateForGeneration } from "@/lib/gen/orchestrate/finalize-prompts";
import type { BuildSpec } from "@/lib/gen/build-spec";
import { buildCapabilityHints, inferCapabilities } from "@/lib/gen/capability-inference";
import { inferPreGenerationContracts } from "@/lib/gen/contract/pre-generation-contracts";
import { selectDossiersForRequest } from "@/lib/gen/dossiers/select";
import { buildDynamicContext, type Brief } from "@/lib/gen/system-prompt";
import { splitContextIntoBudgetBlocks } from "@/lib/gen/system-prompt/budget";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import { buildPromptAtlasPreview, NO_LOOK, resolvePromptAtlasSelection } from "./prompt-atlas";
import {
  CORE_READERS,
  DECISION_CHAINS,
  DYNAMIC_SECTIONS,
  PRE_BLOCKS,
  PROMPT_ATLAS_EXAMPLES,
  findDynamicSection,
  type SourceRef,
} from "./prompt-atlas-registry";

const ROOT = process.cwd();

function preview(scaffoldId: string, variantId: string, lookId: string, exampleId: string) {
  return buildPromptAtlasPreview({ scaffoldId, variantId, lookId, exampleId });
}

const FACTS: BusinessFactsPersisted = {
  hours: { mode: "always_open", week: null },
  contact: { phone: "070-111 22 33", email: "hej@example.se", orgNumber: null, address: null },
  lastSetAt: "2026-12-10T04:00:00.000Z",
};

/**
 * Inputs the preview cannot have (customer data, chosen dossiers, follow-up,
 * F3, imported repo), rendered with the real builder for the sync guard.
 */
function extraScenarioTitles(): string[] {
  const example = PROMPT_ATLAS_EXAMPLES[0]!;
  const prompt = "Lägg till betalning med Stripe, inloggning och en karta";
  const capabilities = inferCapabilities(prompt);
  const contracts = inferPreGenerationContracts({ prompt, buildIntent: "website", brief: example.brief, capabilities });
  const buildSpec: BuildSpec = {
    buildIntent: "website", generationMode: "followUp", changeScope: "redesign",
    contextPolicy: "normal", verificationPolicy: "standard", stage: "integrations",
    qualityTarget: "premium", scaffoldId: "landing-page", routePlanSummary: "2 routes",
    stylePack: "editorial", referenceCategories: [], forbiddenPatterns: [],
    tokenBudgets: { scaffoldChars: 3_000, refsChars: 1_500, systemContextChars: 240_000, systemContextTokens: 60_000 },
  };
  const common = {
    intent: "website" as const,
    userPrompt: prompt,
    brief: example.brief as Brief,
    customInstructions: "Skriv kort och sakligt.",
    businessFacts: FACTS,
    mediaCatalog: [{ alias: "logga", url: "https://example.com/logga.png", alt: "Logga" }],
    designReferences: [{ kind: "image" as const, label: "Referens", url: "https://example.com/ref.png" }],
    dossierSelection: selectDossiersForRequest({ requestedCapabilities: ["contact-form", "map-display", "ai-chat"] }),
    capabilityModifyHint: { capabilityIds: ["map-display"], references: ["kartan"] },
    preGenerationContracts: contracts,
  };
  const followUp = buildDynamicContext({
    ...common,
    generationMode: "followUp",
    previousFilePaths: ["app/page.tsx", "app/kontakt/page.tsx"],
    variantChangeRequested: true,
    canBrowseUiRecipes: true,
    buildSpec: { ...buildSpec },
  });
  const init = buildDynamicContext({ ...common, generationMode: "init", buildSpec: { ...buildSpec, generationMode: "init", stage: "design" } });
  const imported = buildDynamicContext({ ...common, generationMode: "init", importedRepoMode: true });
  return [followUp, init, imported].flatMap(({ context }) => splitContextIntoBudgetBlocks(context).map(({ title }) => title));
}

describe("prompt atlas", () => {
  it("shows the same static core the code model receives, fragment by fragment", () => {
    const result = preview("landing-page", "", NO_LOOK, "frisor");
    expect(result.staticFragments.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["config/prompt-core/00-core-contract.md", "config/prompt-core/04-coding-direction.md"]),
    );
    expect(result.staticChars).toBe(getStaticCoreFromWorkspace().length);
  });

  it("changes the instructions with the chosen variant and look", () => {
    const [first, second] = getVariantsForScaffold("landing-page");
    const a = preview("landing-page", first!.id, NO_LOOK, "frisor");
    const b = preview("landing-page", second!.id, NO_LOOK, "frisor");
    const variantText = (p: typeof a) => p.blocks.find(({ entry }) => entry?.id === "variant")?.text;
    expect(a.variantId).toBe(first!.id);
    expect(b.variantId).toBe(second!.id);
    expect(variantText(a)).not.toBe(variantText(b));

    const withLook = preview("landing-page", first!.id, DESIGN_LOOK_IDS[0]!, "frisor");
    expect(a.blocks.some(({ entry }) => entry?.id === "locked-look")).toBe(false);
    expect(withLook.blocks.find(({ entry }) => entry?.id === "locked-look")?.kept).toBe(true);
  });

  // Review fix 2026-12-10: production sends the variant's template (finalize-prompts resolveTemplateForGeneration).
  // Since #2194 a photo subject alone («frisörsalong interiör») picks no template; a design word does.
  it("sends the variant template inspiration like production does", () => {
    const variant = getVariantsForScaffold("landing-page").find(({ id }) => id === "editorial-lux")!;
    const production = (exampleId: string) => {
      const example = PROMPT_ATLAS_EXAMPLES.find(({ id }) => id === exampleId)!;
      return resolveTemplateForGeneration(
        { resolvedMode: "init", scaffoldId: "landing-page", searchCatalog: true },
        variant,
        { prompt: example.prompt, brief: example.brief as Brief },
      ).inspiration;
    };
    const templateBlock = (exampleId: string) =>
      preview("landing-page", "editorial-lux", NO_LOOK, exampleId).blocks.find(({ entry }) => entry?.id === "variant-template");

    const chosen = production("frisor");
    expect(chosen).not.toBeNull();
    expect(templateBlock("frisor")?.kept).toBe(true);
    expect(templateBlock("frisor")?.text).toContain(`\`${chosen!.templateId}\``);

    expect(production("konsult")).toBeNull();
    expect(templateBlock("konsult")).toBeUndefined();
  });

  // Follow-up to the #2123 review: production passes the design-stage capability
  // hints and lets a website's first build browse UI recipes.
  it("passes the capability hints and UI recipe browsing like production does", () => {
    const result = preview("landing-page", "", NO_LOOK, "frisor");
    const hints = buildCapabilityHints(inferCapabilities(PROMPT_ATLAS_EXAMPLES[0]!.prompt), { lifecycleStage: "design" });
    const firstHint = hints?.split("\n").find((line) => line.startsWith("- "));
    expect(firstHint).toBeTruthy();
    expect(result.blocks.find(({ entry }) => entry?.id === "toolkit")?.text).toContain(firstHint!.trim());
    expect(result.blocks.find(({ entry }) => entry?.id === "ui-recipes")?.kept).toBe(true);
  });

  it("falls back to valid choices for unknown query values", () => {
    const selection = resolvePromptAtlasSelection({ scaffold: "finns-inte", variant: "x", look: "y", exempel: "z" });
    expect(selection.scaffoldId).toBe("landing-page");
    expect(getVariantsForScaffold("landing-page").map(({ id }) => id)).toContain(selection.variantId);
    expect(selection.lookId).toBe(NO_LOOK);
    expect(selection.exampleId).toBe(PROMPT_ATLAS_EXAMPLES[0]!.id);
  });

  // Sync guard: a new or renamed `## …` section must get a row in the registry.
  it("has a registry row for every section the real builder renders", () => {
    const unknown = new Set<string>();
    const collect = (p: ReturnType<typeof preview>, label: string) => {
      for (const block of p.blocks) if (!block.entry) unknown.add(`${block.title} (${label})`);
    };
    for (const scaffold of getAllScaffolds()) {
      for (const variant of [{ id: "" }, ...getVariantsForScaffold(scaffold.id)]) {
        for (const example of PROMPT_ATLAS_EXAMPLES) {
          collect(preview(scaffold.id, variant.id, NO_LOOK, example.id), `${scaffold.id}/${variant.id}/${example.id}`);
        }
      }
    }
    for (const look of DESIGN_LOOK_IDS) collect(preview("landing-page", "", look, "frisor"), `look ${look}`);
    expect([...unknown]).toEqual([]);
  });

  // Rows no scenario reaches must say so on the page (`untested`), and only those.
  it("marks exactly the registry rows that no scenario renders as untested", () => {
    const matched = new Set<string>();
    for (const scaffold of getAllScaffolds()) {
      for (const variant of [{ id: "" }, ...getVariantsForScaffold(scaffold.id)]) {
        for (const example of PROMPT_ATLAS_EXAMPLES) {
          for (const block of preview(scaffold.id, variant.id, NO_LOOK, example.id).blocks) {
            if (block.entry) matched.add(block.entry.id);
          }
        }
      }
    }
    for (const look of DESIGN_LOOK_IDS) {
      for (const block of preview("landing-page", "", look, "frisor").blocks) if (block.entry) matched.add(block.entry.id);
    }
    for (const title of extraScenarioTitles()) {
      const entry = findDynamicSection(title);
      expect(entry, title).not.toBeNull();
      matched.add(entry!.id);
    }
    const untested = DYNAMIC_SECTIONS.filter(({ untested }) => untested).map(({ id }) => id);
    const neverRendered = DYNAMIC_SECTIONS.filter(({ id }) => !matched.has(id)).map(({ id }) => id);
    expect(neverRendered).toEqual(untested);
  });

  it("points every registry row at a file that still contains its symbol", () => {
    const sources: SourceRef[] = [
      ...DYNAMIC_SECTIONS.map(({ source }) => source),
      ...PRE_BLOCKS.map(({ source }) => source),
      ...CORE_READERS.map(({ source }) => source),
      ...DECISION_CHAINS.flatMap(({ steps }) => steps.map(({ source }) => source)),
    ];
    const stale = sources.filter(({ file, symbol }) => {
      try {
        return !readFileSync(join(ROOT, file), "utf8").includes(symbol);
      } catch {
        return true;
      }
    });
    expect(stale).toEqual([]);
  });

  it("keeps the static-core readers honest: only the code model composes the core", () => {
    const composer = readFileSync(join(ROOT, "src/lib/gen/orchestrate/finalize-prompts.ts"), "utf8");
    expect(composer).toContain("composeEngineSystemPrompt(dynamicContext)");
    const readers = CORE_READERS.filter(({ core }) => core).map(({ step }) => step);
    expect(readers).toEqual(["Kodmodell, första bygget", "Kodmodell, uppföljning", "Eval-körning"]);
  });
});
