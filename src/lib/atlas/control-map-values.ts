/**
 * Current values for a few control-map rows, read on the server from the
 * resolved constants the build uses — never from a copy and never straight
 * from the manifest. A model tier's value is the generator model after the
 * environment override (`resolvePhaseModel`), because an environment variable
 * outranks the manifest; the item says which of the two it came from. The
 * AI image's origin comes from the same resolvers `config.ts` applies, so a
 * rejected environment value shows the code's default marked «kod».
 */

import { DESIGN_LOOK_IDS, DESIGN_LOOKS, describeDesignLook } from "@/lib/builder/design-looks";
import { DESIGN_THEME_MOODS, DESIGN_THEME_OPTIONS, THEME_PRESETS } from "@/lib/builder/theme-presets";
import { getPhaseRoutingFromManifest } from "@/lib/ai-models/load-manifest";
import {
  AI_OPENING_IMAGE_ENV_KEYS,
  AI_OPENING_IMAGE_RESOLVED,
  type EnvSettingSource,
} from "@/lib/config";
import { getBuildProfileEnvKey } from "@/lib/gen/defaults";
import { MAX_ROUTES_PER_GENERATION } from "@/lib/gen/route-plan/page-ceiling";
import { ALINA_MAX_QUESTIONS } from "@/lib/kostnadsfri/alina-questions";
import { MODEL_LABELS, SELECTABLE_MODEL_IDS, getBuildProfileId } from "@/lib/models/catalog";
import { resolvePhaseModel } from "@/lib/models/phase-routing";
import type { EnvStatus } from "./change-order";
import { CONTROL_MAP } from "./control-map";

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
  /** A line under the value, e.g. that the environment's value was rejected. Never the value itself. */
  note?: string;
}

/** Row id (A1–N4) → its current values. */
export type ControlValues = Readonly<Record<string, readonly ControlValueItem[]>>;

/** Phase routing names this instead of a model when a phase follows the tier's own model. */
const FOLLOWS_TIER = "selected_build_model";

/**
 * A trimmed, non-empty value wins: the rule `canonicalModelIdToOwnModelId`
 * (models per tier) and `readStringEnv` in `gen/defaults.ts` (briefing models)
 * apply. Neither rejects a value; what a set variable reaches is the row's
 * `envKeys[].scope`.
 */
function envIsSet(key: string): boolean {
  return Boolean(process.env[key]?.trim());
}

/** The AI image's variables, with the source `config.ts` resolved for each. */
const AI_OPENING_IMAGE_SOURCES: Readonly<Record<string, EnvSettingSource>> = {
  [AI_OPENING_IMAGE_ENV_KEYS.enabled]: AI_OPENING_IMAGE_RESOLVED.enabled.source,
  [AI_OPENING_IMAGE_ENV_KEYS.quality]: AI_OPENING_IMAGE_RESOLVED.quality.source,
  [AI_OPENING_IMAGE_ENV_KEYS.budgetOre]: AI_OPENING_IMAGE_RESOLVED.budgetOre.source,
};

const STATUS_BY_SOURCE: Record<EnvSettingSource, EnvStatus> = { env: "satt", unset: "inte satt", rejected: "avvisad" };

/** Every variable a row names (`envKeys`): set, unset or rejected where the page runs. Status words only. */
export function readEnvStatus(): Record<string, EnvStatus> {
  const keys = new Set(CONTROL_MAP.flatMap(({ envKeys = [] }) => envKeys.map(({ key }) => key)));
  return Object.fromEntries(
    [...keys].map((key) => [key, STATUS_BY_SOURCE[AI_OPENING_IMAGE_SOURCES[key] ?? (envIsSet(key) ? "env" : "unset")]]),
  );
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

/** «miljö» only when the environment's value is the one in force; a rejected value leaves the code's default. */
function imageItem(label: string, value: string, key: string, source: EnvSettingSource): ControlValueItem {
  return {
    label,
    value,
    detail: key,
    origin: source === "env" ? "miljö" : "kod",
    ...(source === "rejected" ? { note: "Värdet i miljön avvisades; kodens standard gäller." } : {}),
  };
}

function readAiOpeningImage(): ControlValueItem[] {
  const { enabled, quality, budgetOre } = AI_OPENING_IMAGE_RESOLVED;
  return [
    imageItem("AI-bild i öppningen", enabled.value ? "På" : "Av", AI_OPENING_IMAGE_ENV_KEYS.enabled, enabled.source),
    imageItem("Kvalitet", quality.value, AI_OPENING_IMAGE_ENV_KEYS.quality, quality.source),
    imageItem(
      "Tak per sajt",
      `${(budgetOre.value / 100).toLocaleString("sv-SE")} kr`,
      AI_OPENING_IMAGE_ENV_KEYS.budgetOre,
      budgetOre.source,
    ),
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
