import previewIndex from "../../../public/demo/scaffold-previews/index.json";
import { inferVerificationPolicy } from "../gen/build-spec/policy-inference";
import { SHADCN_COMPONENTS } from "../gen/data/shadcn-components";
import { loadDescribeCommunityRegistries } from "../shadcn/registry-search";
import { getF2MutedIntegrationCapabilities } from "../gen/dossiers/f2-mute";
import { getAllDossiers } from "../gen/dossiers/registry";
import { dossierRequiresF3 } from "../gen/dossiers/types";
import { resolveScaffoldSerializeMode } from "../gen/scaffolds/serialize";
import { buildComponentPaletteProbe } from "./component-palette";
import { buildPackageInventory } from "./package-inventory";
import { buildInitCatalog } from "./init-catalog";
import {
  getBudgetExample,
  getPortfolioPromptExample,
  getTemplateDecisionExamples,
} from "./init-decision-examples";

export function buildInitSheet() {
  const { scaffolds } = buildInitCatalog();
  const mutedInDesign = getF2MutedIntegrationCapabilities();
  const modules = new Map<string, string[]>();
  for (const [name, path] of Object.entries(SHADCN_COMPONENTS)) {
    const names = modules.get(path) ?? [];
    names.push(name);
    modules.set(path, names);
  }

  return {
    scaffolds: scaffolds.map((scaffold) => ({
      ...scaffold,
      preview: previewIndex.previews.find((item) => item.id === scaffold.id) ?? null,
    })),
    packages: buildPackageInventory(),
    templateExamples: getTemplateDecisionExamples(),
    budgetExample: getBudgetExample(),
    portfolioPromptExample: getPortfolioPromptExample(),
    defaultComponentPalette: buildComponentPaletteProbe(),
    componentModules: Array.from(modules, ([path, names]) => ({ path, names })).sort((a, b) =>
      a.path.localeCompare(b.path, "en"),
    ),
    communityRegistries: loadDescribeCommunityRegistries().map(
      ({ namespace, description, itemNames }) => ({ namespace, description, itemNames }),
    ),
    dossiers: getAllDossiers().map((entry) => ({
      id: entry.id,
      label: entry.label,
      summary: entry.summarySv ?? entry.summary,
      capability: entry.capability,
      kind: entry.class,
      fidelity: entry.codeFidelity,
      requiresF3: dossierRequiresF3(entry),
      mutedInDesign: mutedInDesign.has(entry.capability),
      dependencies: entry.dependencies ?? [],
      files: (entry.files ?? []).map((file) => ({
        path: file.path,
        mode: file.injectionMode ?? entry.codeFidelity,
      })),
      exposes: (entry.exposes ?? []).map(({ name, type }) => ({ name, type })),
    })),
    policies: {
      auto: resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "auto",
      }),
      heavyWebsite: resolveScaffoldSerializeMode({
        generationMode: "init",
        scaffoldMode: "auto",
        contextPolicy: "heavy",
        buildIntent: "website",
        siteKind: "marketing",
      }),
      heavyApp: resolveScaffoldSerializeMode({
        generationMode: "init",
        scaffoldMode: "auto",
        contextPolicy: "heavy",
        buildIntent: "app",
        siteKind: "app",
      }),
      followUp: resolveScaffoldSerializeMode({
        generationMode: "followUp",
        contextPolicy: "normal",
      }),
      verification: (["fidelity2", "fidelity3"] as const).map((previewPolicy) => ({
        previewPolicy,
        policy: inferVerificationPolicy({
          generationMode: "init",
          changeScope: "redesign",
          capabilityHeavy: false,
          previewPolicy,
        }),
      })),
    },
  };
}

export type InitSheet = ReturnType<typeof buildInitSheet>;
