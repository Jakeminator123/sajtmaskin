import type { InitPlan } from "./inspect-init";
import type { PageSketch } from "./page-plan";

export type CanvasRequest = {
  prompt: string;
  brief?: unknown;
  example?: boolean;
  scaffoldId?: string;
  variantId?: string;
  dossierIds?: string[];
  paletteModules?: string[];
};

export type CanvasResult = {
  input: CanvasRequest;
  briefText: string;
  plan: InitPlan;
  sketch: PageSketch;
};
