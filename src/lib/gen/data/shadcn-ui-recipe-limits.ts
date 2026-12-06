/**
 * Size limits for `## UI Recipes`, shared by the resolver, its orchestration
 * call site and the prompt renderer so the resolver never fetches recipes the
 * prompt block then discards.
 *
 * Kept free of imports: several orchestration tests mock
 * `./shadcn-ui-recipes` wholesale, and these numbers must stay readable there.
 */

/** How many UI Recipes one generation resolves and renders. */
export const MAX_UI_RECIPES_PER_GENERATION = 5;

/**
 * Excerpt bounds for a recipe's primary file. A recipe is a reference, not a
 * paste source, so the excerpt stays bounded, but it has to reach the markup:
 * measured 2026-11-30, the previous 32 lines / 80 columns / 2 400 characters
 * kept 5–18 % of the most used community blocks (`pricing1`, `contact1`,
 * `hero1`), i.e. imports and data arrays without the layout, and cut Tailwind
 * class lists mid-string.
 */
export const UI_RECIPE_EXCERPT_LIMITS = {
  /** Import lines kept ahead of the body. */
  maxImportLines: 10,
  /** Non-import lines kept. */
  maxBodyLines: 120,
  /** Columns per line before the line is clipped. */
  maxLineChars: 200,
  /** Total characters per excerpt. */
  maxChars: 6_000,
} as const;
