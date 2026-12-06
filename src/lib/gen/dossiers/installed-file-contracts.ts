import type { DossierIntegrationFile } from "./integration";

/**
 * H13: one contract line per dossier server/shared file that the save pipeline
 * installs by itself, so a follow-up prompt can carry the contract instead of
 * the whole file body.
 *
 * Installation is owned by `applyDossierVerbatimPolicy` (`verbatim-policy.ts`):
 * every verbatim dossier file the model did not emit is added with its
 * canonical bytes, and a drifted copy is overwritten. In the follow-up branch
 * of `mergeGeneratedProjectFiles` that install runs before the cross-file
 * import check, so code the model writes against an installed module resolves.
 * In the first-build branches the import check runs first and could stub an
 * un-emitted `.ts` module, so `sections/dossiers.ts` uses these lines on
 * follow-ups only.
 *
 * Each line restates what the dossier's `instructions.md` and the file itself
 * say. Format, checked against the file by `installed-file-contracts.test.ts`:
 * - routes: ``<METHOD> `/api/...` `` per handler, the JSON body as
 *   ``JSON `{ a, b? }` ``, answers as ``` `<status> { ... }` ``` with quoted
 *   `error` codes;
 * - modules: ``exporting `a`, `b` `` and ``used by `path` ``.
 *
 * A server/shared file without an entry keeps its full body in the prompt.
 */
export const INSTALLED_DOSSIER_FILE_CONTRACTS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "resend-contact-form": {
    "components/api/contact/route.ts":
      'POST `/api/contact` with JSON `{ name, email, message, subject?, _gotcha, elapsedMs }` (`_gotcha` is a hidden honeypot input people leave empty; `elapsedMs` is `Math.round(performance.now())` at submit). Answers: `200 { ok: true }` (sent, or dropped as spam); `200 { ok: true, demo: true }` (no real key: show the thank-you plus a discreet demo notice); `422 { ok: false, error: "missing-required-fields" | "invalid-email" | "message-too-long" }`; `400 { ok: false, error: "invalid-json" }`; `503 { ok: false, error: "email-not-configured" }` (check the error code, then render `IntegrationConfigNotice`); `502 { ok: false, error: "send-failed" }`.',
  },
  "mailchimp-newsletter": {
    "components/api/newsletter-subscribe/route.ts":
      'POST `/api/newsletter-subscribe` with JSON `{ email }`. Answers: `200 { ok: true, status: "subscribed" | "already" }`; `200 { ok: true, demo: true, status: "subscribed" }` (no real key: show the success plus a discreet demo notice); `422 { ok: false, error: "invalid-email" }`; `400 { ok: false, error: "invalid-json" }`; `503 { ok: false, error: "newsletter-not-configured" | "newsletter-misconfigured" }` (show a calm "not configured yet" banner); `502 { ok: false, error: "send-failed" }`.',
  },
  "visitor-counter": {
    "components/api/visits/route.ts":
      'GET `/api/visits` answers `200 { ok: true, demo, stats }` or `502 { ok: false, error: "visits-read-failed" }`. POST `/api/visits` with JSON `{ newVisitor }` always answers `200 { ok: true, counted }` (`counted` is false for bots). `<VisitBeacon />` and `<VisitorStats />` already call it; do not add another client for it.',
    "components/lib/visits/server.ts":
      "Server-only module exporting `readVisitStats`, `recordVisit` (Upstash Redis when its keys are set, otherwise the in-memory demo series), used by `app/api/visits/route.ts`. A server component may call `readVisitStats()` directly; client components go through `/api/visits`.",
    "components/lib/visits/config.ts":
      "Shared module exporting `isVisitorCounterConfigured`, `isLikelyBot`, `getVisitStoreConfig`, `readDemoStats`, `VisitStats` (env check, bot filter and the 14-day demo series), used by `app/api/visits/route.ts` and `lib/visits/server.ts`. `isVisitorCounterConfigured()` is true only when a real store is set.",
  },
};

/**
 * Contract line a follow-up prompt shows instead of this server/shared verbatim
 * file's body, or null when the body must stay in the prompt. The prompt
 * (`sections/dossiers.ts`) and the install telemetry in
 * `applyDossierVerbatimPolicy` both ask this, so a file the model was told not
 * to emit is never logged as one it forgot.
 */
export function getFollowUpInstalledFileContract(
  dossierId: string,
  file: Pick<DossierIntegrationFile, "path" | "role" | "injectionMode">,
): string | null {
  if (file.injectionMode !== "verbatim" || file.role === "client") return null;
  return INSTALLED_DOSSIER_FILE_CONTRACTS[dossierId]?.[file.path] ?? null;
}
