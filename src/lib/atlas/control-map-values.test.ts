// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getBuildProfileDefaultOwnEngineModel } from "@/lib/ai-models/load-manifest";
import { DESIGN_LOOK_IDS, DESIGN_LOOKS } from "@/lib/builder/design-looks";
import { THEME_PRESETS } from "@/lib/builder/theme-presets";
import { MAX_ROUTES_PER_GENERATION } from "@/lib/gen/route-plan/page-ceiling";
import { CONTROL_MAP } from "./control-map";
import { readControlValues, readTierModels } from "./control-map-values";

const low = () => readTierModels().find(({ label }) => label === "Låg");

/** The AI-image settings are resolved when `config.ts` loads, like the build reads them. */
async function freshValues(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return import("./control-map-values");
}

async function imageItem(label: string, env: Record<string, string>) {
  const { readControlValues: read } = await freshValues(env);
  return read().K4?.find((item) => item.label === label);
}

describe("control map values", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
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

  it("marks an accepted AI-image value «miljö»", async () => {
    expect(await imageItem("Kvalitet", { SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "low" })).toMatchObject({ value: "low", origin: "miljö" });
    expect(await imageItem("Tak per sajt", { SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: "30" })).toMatchObject({ value: "30 kr", origin: "miljö" });
    expect(await imageItem("AI-bild i öppningen", { SAJTMASKIN_AI_OPENING_IMAGE: "on" })).toMatchObject({ value: "På", origin: "miljö" });
  });

  it("shows the code's default, marked «kod», when the environment's value is rejected, without printing it", async () => {
    const quality = await imageItem("Kvalitet", { SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "high" });
    expect(quality).toMatchObject({ value: "medium", origin: "kod" });
    expect(quality?.note).toContain("avvisades");
    expect(JSON.stringify(quality)).not.toContain("high");
    const budget = await imageItem("Tak per sajt", { SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: "2000" });
    expect(budget).toMatchObject({ value: "15 kr", origin: "kod" });
    expect(budget?.note).toContain("avvisades");
    expect(await imageItem("AI-bild i öppningen", { SAJTMASKIN_AI_OPENING_IMAGE: "kanske" })).toMatchObject({ value: "Av", origin: "kod" });
  });

  it("marks an unset AI-image value «kod» without a note", async () => {
    const quality = await imageItem("Kvalitet", { SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "" });
    expect(quality).toMatchObject({ value: "medium", origin: "kod" });
    expect(quality?.note).toBeUndefined();
  });

  it("tells the change order whether each variable is set, rejected or unset where the map runs", async () => {
    const { readEnvStatus } = await freshValues({
      SAJTMASKIN_AI_OPENING_IMAGE: "on",
      SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "high",
      SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: "",
      SAJTMASKIN_BRIEF_MODEL: "openai/gpt-6.2-sol",
      SAJTMASKIN_ASSIST_MODEL: "",
    });
    expect(readEnvStatus()).toMatchObject({
      SAJTMASKIN_AI_OPENING_IMAGE: "satt",
      SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "avvisad",
      SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: "inte satt",
      SAJTMASKIN_BRIEF_MODEL: "satt",
      SAJTMASKIN_ASSIST_MODEL: "inte satt",
    });
    const keys = new Set(CONTROL_MAP.flatMap(({ envKeys = [] }) => envKeys.map(({ key }) => key)));
    expect(new Set(Object.keys(readEnvStatus()))).toEqual(keys);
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
