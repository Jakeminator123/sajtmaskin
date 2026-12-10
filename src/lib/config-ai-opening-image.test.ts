// @vitest-environment node
import { expect, it } from "vitest";
import {
  readAiOpeningImageBudgetOre,
  readAiOpeningImageQuality,
  resolveAiOpeningImageBudgetOre,
  resolveAiOpeningImageEnabled,
  resolveAiOpeningImageQuality,
} from "./config";
import { isAffirmativeEnvValue } from "./env-affirmative";

// BILD 2: the build's automatic AI image is "okej", not the best and not the worst.
it.each([
  [undefined, "medium", "unset"],
  ["", "medium", "unset"],
  ["low", "low", "env"],
  [" LOW ", "low", "env"],
  ["medium", "medium", "env"],
  ["high", "medium", "rejected"],
  ["auto", "medium", "rejected"],
] as const)("reads the quality %j as %s (%s)", (value, quality, source) => {
  expect(readAiOpeningImageQuality(value)).toBe(quality);
  expect(resolveAiOpeningImageQuality(value)).toEqual({ value: quality, source });
});

it.each([
  [undefined, 1_500, "unset"],
  ["", 1_500, "unset"],
  ["30", 3_000, "env"],
  ["7,5", 750, "env"],
  ["0", 0, "env"],
  ["-1", 1_500, "rejected"],
  ["1001", 1_500, "rejected"],
  ["femton", 1_500, "rejected"],
] as const)("reads the budget %j kr as %i öre (%s)", (value, ore, source) => {
  expect(readAiOpeningImageBudgetOre(value)).toBe(ore);
  expect(resolveAiOpeningImageBudgetOre(value)).toEqual({ value: ore, source });
});

// Only an affirmative value turns the image on, as before; an unknown value stays off and is reported.
it.each([
  [undefined, false, "unset"],
  ["on", true, "env"],
  ["TRUE", true, "env"],
  ["off", false, "env"],
  ["0", false, "env"],
  ["kanske", false, "rejected"],
] as const)("reads the on/off flag %j as %s (%s)", (value, enabled, source) => {
  expect(resolveAiOpeningImageEnabled(value)).toEqual({ value: enabled, source });
  expect(resolveAiOpeningImageEnabled(value).value).toBe(isAffirmativeEnvValue(value));
});
