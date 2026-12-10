/**
 * Current values for a few control-map rows, read on the server from the
 * resolved constants the build uses — never from a copy and never straight
 * from the manifest. A model tier's value is the generator model after the
 * environment override (`resolvePhaseModel`), because an environment variable
 * outranks the manifest; the item says which of the two it came from.
 */

import { DESIGN_LOOK_IDS, DESIGN_LOOKS, describeDesignLook } from "@/lib/builder/design-looks";
import { DESIGN_THEME_MOODS, DESIGN_THEME_OPTIONS, THEME_PRESETS } from "@/lib/builder/theme-presets";
import { getPhaseRoutingFromManifest } from "@/lib/ai-models/load-manifest";
import { AI_OPENING_IMAGE_SETTINGS, FEATURES } from "@/lib/config";
import { getBuildProfileEnvKey } from "@/lib/gen/defaults";
import { MAX_ROUTES_PER_GENERATION } from "@/lib/gen/route-plan/page-ceiling";
import { ALINA_MAX_QUESTIONS } from "@/lib/kostnadsfri/alina-questions";
import { MODEL_LABELS, SELECTABLE_MODEL_IDS, getBuildProfileId } from "@/lib/models/catalog";
import { resolvePhaseModel } from "@/lib/models/phase-routing";

/** Where a shown value comes from: an environment variable, the AI manifest, or the code itself. */
export type ValueOrigin = "miljö" | "manifest" | "kod";

export interface ControlValueItem {
  label: string;
  value: string;
  /** Small print under the label: an id or a variable name. */
  detail?: string;
  /** CSS colours, shown as swatches. */
  swatches?: readonly string[];
  origin?: ValueOrigin;
}

/** Row id (A1–N4) → its current values. */
export type ControlValues = Readonly<Record<string, readonly ControlValueItem[]>>;

/** Phase routing names this instead of a model when a phase follows the tier's own model. */
const FOLLOWS_TIER = "selected_build_model";

function envIsSet(key: string): boolean {
  return Boolean(process.env[key]?.trim());
}

/** J1: the model each tier in Byggval builds with, after the environment override. */
export function readTierModels(): ControlValueItem[] {
  const routing = getPhaseRoutingFromManifest();
  return SELECTABLE_MODEL_IDS.map((tier) => {
    const profile = getBuildProfileId(tier);
    const envKey = getBuildProfileEnvKey(profile);
    const followsTier = routing[profile]?.generator === FOLLOWS_TIER;
    return {
      label: MODEL_LABELS[tier],
      value: resolvePhaseModel(tier, "generator").modelId,
      detail: followsTier ? envKey : "phaseRouting",
      origin: followsTier && envIsSet(envKey) ? "miljö" : "manifest",
    };
  });
}

function readAiOpeningImage(): ControlValueItem[] {
  const origin = (key: string): ValueOrigin => (envIsSet(key) ? "miljö" : "kod");
  return [
    {
      label: "AI-bild i öppningen",
      value: FEATURES.aiOpeningImage ? "På" : "Av",
      detail: "SAJTMASKIN_AI_OPENING_IMAGE",
      origin: origin("SAJTMASKIN_AI_OPENING_IMAGE"),
    },
    {
      label: "Kvalitet",
      value: AI_OPENING_IMAGE_SETTINGS.quality,
      detail: "SAJTMASKIN_AI_OPENING_IMAGE_QUALITY",
      origin: origin("SAJTMASKIN_AI_OPENING_IMAGE_QUALITY"),
    },
    {
      label: "Tak per sajt",
      value: `${(AI_OPENING_IMAGE_SETTINGS.budgetOre / 100).toLocaleString("sv-SE")} kr`,
      detail: "SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK",
      origin: origin("SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK"),
    },
  ];
}

export function readControlValues(): ControlValues {
  return {
    B7b: [{ label: "Högst antal nya sidor per generering", value: String(MAX_ROUTES_PER_GENERATION), origin: "kod" }],
    F1: DESIGN_LOOK_IDS.map((id) => {
      const look = DESIGN_LOOKS[id];
      return {
        label: look.label,
        value: describeDesignLook(look),
        detail: id,
        swatches: [look.colors.primary, look.colors.secondary, look.colors.accent],
      };
    }),
    F3: DESIGN_THEME_OPTIONS.flatMap(({ value, label }) => {
      if (value === "off") return [];
      const colors = THEME_PRESETS[value];
      return [{
        label: DESIGN_THEME_MOODS[value],
        value: label,
        detail: value,
        swatches: [colors.primary, colors.secondary, colors.accent],
      }];
    }),
    J1: readTierModels(),
    K4: readAiOpeningImage(),
    L5: [{ label: "Högst antal frågor från Alina", value: String(ALINA_MAX_QUESTIONS), origin: "kod" }],
  };
}
