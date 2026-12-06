import type { OrchestrationBase } from "@/lib/gen/orchestrate/types";
import {
  serializeScaffoldForPrompt,
  type ScaffoldSerializeMode,
  type ScaffoldSerializeOptions,
} from "@/lib/gen/scaffolds/serialize";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds/types";

export interface ScaffoldModeComparisonOptions {
  generationMode: NonNullable<ScaffoldSerializeOptions["generationMode"]>;
  contextPolicy: NonNullable<ScaffoldSerializeOptions["contextPolicy"]>;
  routePlan: OrchestrationBase["routePlan"];
  capabilities: OrchestrationBase["capabilities"];
  actualMode: OrchestrationBase["serializeMode"];
  actualContext?: string;
  comparisonBudgetChars: number;
}

export interface ScaffoldModeSample {
  mode: ScaffoldSerializeMode;
  chars: number;
  directive: string | null;
  fileEvidence: string[];
}

export interface ScaffoldModeComparisonData {
  scaffoldLabel: string;
  actualMode: ScaffoldSerializeMode | null;
  actualContextChars: number | null;
  comparisonBudgetChars: number;
  plannedRoutes: string[];
  samples: ScaffoldModeSample[];
}

export function buildScaffoldModeComparison(
  scaffold: ScaffoldManifest,
  options: ScaffoldModeComparisonOptions,
): ScaffoldModeComparisonData {
  const modes = ["inspirational", "structural"] as const;
  const samples = modes.map((mode) => {
    const prompt = serializeScaffoldForPrompt(scaffold, mode, {
      generationMode: options.generationMode,
      contextPolicy: options.contextPolicy,
      routePlan: options.routePlan,
      capabilities: options.capabilities,
      maxChars: options.comparisonBudgetChars,
    });

    // Quote the emitted instruction and actual file block headers. Keep the
    // export small even when the selected scaffold has many starter files.
    const directive =
      prompt
        .match(
          /^(?:Use the scaffold's file structure|Treat this scaffold as a structural baseline)[^.]+\./m,
        )?.[0]
        .replace(/\*\*/g, "") ?? null;
    const fileEvidence = prompt
      .split("\n")
      .filter((line) =>
        /^(?:### FileContract: |```[\w-]+ file="|## Import Reference \(from scaffold )/.test(line),
      )
      .map((line) => line.replace(/^#{2,3} |`{3}/g, ""))
      .slice(0, 6);
    return { mode, chars: prompt.length, directive, fileEvidence };
  });

  return {
    scaffoldLabel: scaffold.label,
    actualMode: options.actualMode,
    actualContextChars: options.actualContext?.length ?? null,
    comparisonBudgetChars: options.comparisonBudgetChars,
    plannedRoutes: options.routePlan.routes.map((route) => route.path),
    samples,
  };
}
