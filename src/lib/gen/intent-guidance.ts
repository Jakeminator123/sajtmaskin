import type { BuildIntent } from "@/lib/builder/build-intent";

/** BuildSpec `stage`: Design builds a demo, Integrations wires providers. */
type BuildIntentStage = "design" | "integrations";

/**
 * A rule whose wording depends on the stage. Design gets no "unless asked"
 * escape and no backend runtime: the Generation Stage contract
 * (`renderF2ContractBlock`) and the Design SDK guard already forbid that, and
 * two blocks in one prompt must not contradict each other.
 */
type StageRule = { design: string; integrations: string };

export type BuildIntentGuidance = {
  label: string;
  rules: ReadonlyArray<string | StageRule>;
};

export const BUILD_INTENT_GUIDANCE: Record<BuildIntent, BuildIntentGuidance> = {
  template: {
    label: "Template",
    rules: [
      "Scope is compact: 1-2 pages maximum with reusable sections.",
      {
        design:
          "Avoid heavy app logic. Show any database or login need as preview UI over local data; the Generation Stage contract decides what gets wired.",
        integrations: "Avoid heavy app logic, databases, or authentication unless explicitly requested.",
      },
      "Focus on layout quality, clean component composition, and content placeholders.",
      "Optimize for reusability - someone will customize this template for their own brand.",
    ],
  },
  website: {
    label: "Website",
    rules: [
      "Ship code that passes a real App Router build: valid `next/image`, metadata exports, and Server Components by default - not patterns that only work inside a browser-transpiled preview.",
      "Build a complete, visually polished website with navigation, content sections, and a footer. Follow the Scaffold Variant block for layout cues, visual motif, and tone - do not fall back to a generic hero-cards-footer formula.",
      "Write specific copy for the requested work, products or services. Use supplied business facts.",
      "Match scope: short prompt -> polished one-pager; detailed prompt -> multi-page. Show customer endorsements and results only when supplied or verified and within the requested scope.",
    ],
  },
  app: {
    label: "Application",
    rules: [
      "Build a functional application with professional UI that feels like a real product.",
      "MUST include: sidebar or top navigation, main content area, and contextual actions.",
      "Use shadcn/ui Sidebar for dashboard-style apps. Include a collapsible sidebar with icon + label navigation items.",
      "Include stateful UI: data tables with sorting/filtering, forms with validation feedback, modals for create/edit flows.",
      "Define realistic mock data with TypeScript interfaces. Use 5-10 realistic data rows, not placeholder text.",
      "Add empty states with illustrations (Lucide icons), loading skeletons, and error boundaries.",
      "Structure state with React hooks (useState, useReducer). Only add Context if state is shared across many components.",
      "Include toast notifications (via Sonner) for actions like save, delete, and error feedback.",
      {
        design:
          "Keep data flow in the browser for this Design preview: React state and inline TypeScript data. API routes, Server Actions, middleware and provider SDKs are wired in the Integrations build (see the Generation Stage contract).",
        integrations:
          "Full Next.js runtime is available: Server Actions, API routes, middleware, and any npm package. Use them when the app needs real data flow.",
      },
    ],
  },
};

/** The Build Intent rules for one stage, in prompt order. */
export function resolveBuildIntentRules(intent: BuildIntent, stage: BuildIntentStage): string[] {
  return BUILD_INTENT_GUIDANCE[intent].rules.map((rule) =>
    typeof rule === "string" ? rule : rule[stage],
  );
}
