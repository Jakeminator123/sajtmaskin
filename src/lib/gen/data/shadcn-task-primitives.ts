import type { CompositionRecipeItem, RecipeMaterial } from "./shadcn-composition-recipes";

type ToolkitPrimitive = {
  title: string;
  description: string;
  groups: string[];
  material: RecipeMaterial;
  dependencies?: string[];
};

/** Task-specific affordances of the shadcn primitives vendored by this project. */
export const SHADCN_TASK_PRIMITIVES: Readonly<Record<string, ToolkitPrimitive>> = {
  "toggle-group": {
    title: "Toggle group",
    description: "Controlled single or multiple choice buttons for filters over the same list. Each button exposes its selected state. Use compact labels and allow the group to wrap.",
    groups: ["filter-control"],
    material: { kind: "type", media: "none", textSpace: "short", density: "compact" },
    dependencies: ["radix-ui", "class-variance-authority"],
  },
  table: {
    title: "Data table primitives",
    description: "Semantic rows, column headers and cells for a structured list of records. Sorting and filtering belong to the caller. The wrapper scrolls horizontally when columns overflow.",
    groups: ["data table"],
    material: { media: "none", density: "compact", mobile: "horizontal-scroll" },
  },
  carousel: {
    title: "Carousel",
    description: "Keyboard and touch slide navigation with previous and next controls. Supply your own slide content, crop and caption. Use the exposed carousel API for the current position. Commit a selected item with a separate action when the task requires it.",
    groups: ["carousel"],
    material: { media: "slot", textSpace: "short" },
    dependencies: ["embla-carousel-react", "lucide-react", "radix-ui", "class-variance-authority"],
  },
  tabs: {
    title: "Tabs",
    description: "Keyboard-accessible tabs for switching between distinct content panels. The caller supplies the labels and panels.",
    groups: ["tabpanel"],
    material: { kind: "type", media: "none", textSpace: "short" },
    dependencies: ["radix-ui", "class-variance-authority"],
  },
  accordion: {
    title: "Accordion",
    description: "Expandable answers, transcript segments or details with labeled triggers and keyboard navigation. Keeps items stacked on narrow screens.",
    groups: ["disclosure", "faq"],
    material: { kind: "type", media: "none", mobile: "single-column" },
    dependencies: ["radix-ui", "lucide-react"],
  },
  slider: {
    title: "Range slider",
    description: "Keyboard-operable continuous or stepped value control for a bounded numeric range. Supply a label and current value so the purpose and setting are clear.",
    groups: ["range-control"],
    material: { media: "none", density: "compact" },
    dependencies: ["radix-ui"],
  },
  dialog: {
    title: "Dialog",
    description: "Modal dialog with focus trap, labeled title, description and close control for a focused task such as a payment or confirmation. The caller supplies the trigger and content.",
    groups: ["dialog"],
    material: { kind: "type", media: "none", textSpace: "short", mobile: "single-column" },
    dependencies: ["radix-ui", "lucide-react"],
  },
  pagination: {
    title: "Pagination",
    description: "Navigation for discrete pages with previous, next and numbered links. State and routing are owned by the caller.",
    groups: ["page-navigation"],
    material: { kind: "type", media: "none", textSpace: "short" },
    dependencies: ["lucide-react", "radix-ui", "class-variance-authority"],
  },
};

export function buildToolkitRecipeCatalog(subpaths: readonly string[]): CompositionRecipeItem[] {
  return subpaths.flatMap((name) => {
    const primitive = Object.hasOwn(SHADCN_TASK_PRIMITIVES, name) ? SHADCN_TASK_PRIMITIVES[name] : null;
    return primitive ? [{ ...primitive, name, source: "official", itemType: "component", toolkit: true }] : [];
  });
}
