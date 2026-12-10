// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getBuildProfileDefaultOwnEngineModel } from "@/lib/ai-models/load-manifest";
import { DESIGN_LOOK_IDS, DESIGN_LOOKS } from "@/lib/builder/design-looks";
import { THEME_PRESETS } from "@/lib/builder/theme-presets";
import { MAX_ROUTES_PER_GENERATION } from "@/lib/gen/route-plan/page-ceiling";
import { CONTROL_MAP } from "./control-map";
import { readControlValues, readTierModels } from "./control-map-values";

const low = () => readTierModels().find(({ label }) => label === "Låg");

describe("control map values", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shows the environment's model over the manifest's, marked «miljö»", () => {
    const manifestModel = getBuildProfileDefaultOwnEngineModel("pro");
    const envModel = manifestModel === "gpt-6.2-astra" ? "gpt-6.2-sol" : "gpt-6.2-astra";
    vi.stubEnv("SAJTMASKIN_MODEL_PRO", envModel);
    expect(low()).toMatchObject({ value: envModel, origin: "miljö", detail: "SAJTMASKIN_MODEL_PRO" });
  });

  it("falls back to the manifest's model, marked «manifest», when the variable is empty", () => {
    vi.stubEnv("SAJTMASKIN_MODEL_PRO", "  ");
    expect(low()).toMatchObject({ value: getBuildProfileDefaultOwnEngineModel("pro"), origin: "manifest" });
  });

  it("reads looks, colour themes and the page ceiling from the resolved constants", () => {
    const values = readControlValues();
    expect(values.F1).toHaveLength(DESIGN_LOOK_IDS.length);
    const vega = values.F1?.find(({ detail }) => detail === "look-vega");
    expect(vega?.swatches).toEqual([
      DESIGN_LOOKS["look-vega"].colors.primary,
      DESIGN_LOOKS["look-vega"].colors.secondary,
      DESIGN_LOOKS["look-vega"].colors.accent,
    ]);
    expect(values.F3).toHaveLength(Object.keys(THEME_PRESETS).length);
    expect(values.F3?.find(({ detail }) => detail === "red")?.swatches?.[0]).toBe(THEME_PRESETS.red.primary);
    expect(values.B7b?.[0]?.value).toBe(String(MAX_ROUTES_PER_GENERATION));
  });

  it("only fills rows that exist in the map", () => {
    const ids = new Set(CONTROL_MAP.map(({ id }) => id));
    expect(Object.keys(readControlValues()).filter((id) => !ids.has(id))).toEqual([]);
  });
});
