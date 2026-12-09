/**
 * Soft ceiling on how many level-1/2 routes a single generation round may plan
 * (ägarbeslut 2026-08-14). Level 3 (deeper or dynamic) does not count.
 *
 * Byggval's slider still tops out at 3 (token-budget/quality, 2026-07-31), but
 * three other sources could each push past this ceiling on their own: prompt
 * text ("5 sidor"), a Deep Brief with up to ten pages, and scaffold defaults.
 * The ceiling is therefore applied in `buildRoutePlan`, after every source has
 * been merged.
 *
 * Follow-ups measure only NEW level-1/2 routes against it. A site may grow
 * past four such pages across several rounds — it just cannot get there in one.
 *
 * Init rounds may keep pages above this number when the user named them in the
 * prompt or a scaffold requires them; `ABSOLUTE_MAX_ROUTES_PER_GENERATION` in
 * `route-plan-builder.ts` is the hard stop for that exemption.
 *
 * Its own module without imports, so client code can read the number: Alina's
 * plan on the free-site page tells the visitor how many of the site's parts the
 * first build can make into pages (`alina-plan.ts`).
 */
export const MAX_ROUTES_PER_GENERATION = 4;
