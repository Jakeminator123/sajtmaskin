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

/**
 * Pages a website's first build makes when the customer chose no count
 * (ägarbeslut 2026-12-10: «standard blir en sida»). The one place to raise it.
 *
 * Applies to `buildIntent` "website" on the first build only, from free text and
 * from the mail link's sketch alike. A count from Byggval or the order's text
 * ("3 sidor") wins. Pages the site's function requires (the shop's product list,
 * login when login was ordered) come on top, as for any chosen count. The other
 * planned pages become sections on the home page and are saved as suggestions
 * (`RoutePlan.suggestedPages`) that a follow-up build can make into pages.
 * Apps and follow-up builds are not affected.
 */
export const DEFAULT_FIRST_BUILD_PAGE_COUNT = 1;
