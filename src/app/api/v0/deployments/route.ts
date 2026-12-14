export const runtime = "nodejs";
// Samma tak som projektets standard (Fluid, 300 s), nu uttalat: publiceringens
// spärr per version (`DEPLOY_PUBLISH_MAX_DURATION_SECONDS` i `src/lib/deployment.ts`)
// räknar från det här värdet. Ändras det ena ändras det andra; ett test håller ihop dem.
export const maxDuration = 300;

export { POST } from "./_route/post";
export { GET } from "./_route/get";
