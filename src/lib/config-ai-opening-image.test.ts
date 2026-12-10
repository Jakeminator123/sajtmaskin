// @vitest-environment node
import { expect, it } from "vitest";
import { readAiOpeningImageBudgetOre, readAiOpeningImageQuality } from "./config";

// BILD 2: the build's automatic AI image is "okej", not the best and not the worst.
it.each([
  [undefined, "medium"],
  ["", "medium"],
  ["low", "low"],
  [" LOW ", "low"],
  ["medium", "medium"],
  ["high", "medium"],
  ["auto", "medium"],
] as const)("reads the quality %j as %s", (value, quality) => {
  expect(readAiOpeningImageQuality(value)).toBe(quality);
});

it.each([
  [undefined, 1_500],
  ["", 1_500],
  ["30", 3_000],
  ["7,5", 750],
  ["0", 0],
  ["-1", 1_500],
  ["1001", 1_500],
  ["femton", 1_500],
] as const)("reads the budget %j kr as %i öre", (value, ore) => {
  expect(readAiOpeningImageBudgetOre(value)).toBe(ore);
});
