/**
 * Direct materialization dependencies for dossier acceptance builds.
 *
 * `buildDossierAcceptanceProject` overlays dossier files on its selected
 * existing acceptance scaffold, then `buildCompleteProject` fills the export baseline and copies
 * host `src/components/ui/*` sources that the generated files import.
 * Changing anything listed here can change install / typecheck / production
 * build of a materialized site. Variants under `config/scaffold-variants/`
 * remain a separate visual subsystem and are not imported by the acceptance
 * materializer.
 */
export const DOSSIER_ACCEPTANCE_PATH_CONTRACT = Object.freeze([
  ...[
    "docs/schemas/strict/dossier.schema.json",
    "src/lib/gen/autofix/runtime-imports.ts",
    "src/lib/gen/scaffolds/protected-paths.ts",
    "src/lib/gen/security/path-validator.ts",
    "src/lib/gen/validation/node-core-modules.ts",
    "src/lib/ai-models/**",
    "config/ai_models/**",
    "src/lib/gen/preview/project-preview-env.ts",
    "src/lib/gen/preview/relevant-env-keys.ts",
    "src/lib/integrations/stub-env-filter.ts",
  ].map(pattern => ({
    pattern,
    reason: "Transitive materializer dependency: changing it can affect every generated acceptance project.",
  })),
  {
    pattern: ".github/workflows/dossier-acceptance.yml",
    reason: "Workflow self-coverage: trigger, scope gate and aggregate must re-run when they change.",
  },
  {
    pattern: "data/dossiers/**",
    reason: "Runtime dossier source of truth — manifests and shipped files become the generated site.",
  },
  {
    pattern: "scripts/dossiers/**",
    reason: "Materializer, matrix discovery and this path-scope contract drive the workflow.",
  },
  {
    pattern: "scripts/workflow/ci-scope.mjs",
    reason: "Shared PR/push diff discovery controls whether acceptance is executed.",
  },
  {
    pattern: "scripts/workflow/path-impact.mjs",
    reason: "Shared rename parsing and path matching control acceptance scope.",
  },
  {
    pattern: "scripts/workflow/push-baseline.mjs",
    reason: "Previous successful push evidence gates incremental acceptance scope.",
  },
  {
    pattern: "src/lib/gen/dossiers/**",
    reason: "Acceptance project builder, registry and output-path mapping assemble the site.",
  },
  {
    pattern: "src/lib/gen/export/**",
    reason: "Export baseline owner (`project-scaffold` + UI reader) completes package/tsconfig/framework files.",
  },
  {
    pattern: "src/lib/gen/scaffolds/landing-page/**",
    reason: "Default acceptance fixture for every dossier without an explicit existing-scaffold mapping.",
  },
  {
    pattern: "src/lib/gen/scaffolds/ecommerce/**",
    reason: "Existing scaffold fixture used by the stripe-checkout acceptance project.",
  },
  {
    pattern: "src/lib/gen/scaffolds/dashboard/**",
    reason: "Existing scaffold fixture used by the postgres-drizzle acceptance project.",
  },
  {
    pattern: "src/lib/gen/scaffolds/blog/**",
    reason: "Existing scaffold fixture used by the mailchimp-newsletter acceptance project.",
  },
  {
    pattern: "src/lib/gen/scaffolds/load-scaffold-files.ts",
    reason: "Disk loader that materializes landing-page `files/` into the scaffold manifest.",
  },
  {
    pattern: "src/lib/gen/autofix/dep-completer.ts",
    reason: "Resolves deterministic export ranges and reads host package.json pins.",
  },
  {
    pattern: "src/lib/gen/data/shadcn-components.ts",
    reason: "Baseline export scaffold consults the shadcn component catalog.",
  },
  {
    pattern: "src/lib/gen/route-plan/path-utils.ts",
    reason: "Baseline export scaffold resolves the active App Router directory to place runtime files.",
  },
  {
    pattern: "src/lib/gen/parser.ts",
    reason: "Shared generated-file type used while assembling the acceptance project.",
  },
  {
    pattern: "src/lib/gen/preview/env-local.ts",
    reason: "Baseline `.env.local` placeholders used by the keyless production build.",
  },
  {
    pattern: "src/lib/utils/infer-file-language.ts",
    reason: "Language tagging for every materialized file.",
  },
  {
    pattern: "src/lib/utils/path-utils.ts",
    reason: "Dossier registry rejects traversal segments while reading shipped files.",
  },
  {
    pattern: "src/components/ui/**",
    reason: "UI reader copies matching `@/components/ui/*` sources into the generated project.",
  },
  {
    pattern: "components/ui/**",
    reason: "Secondary UI-reader search root if a generated project layout uses the unprefixed tree.",
  },
  {
    pattern: ".node-version",
    reason: "Workflow Node version for host materializer and generated-project typecheck/build.",
  },
  {
    pattern: ".nvmrc",
    reason: "Kept in lockstep with `.node-version`; a drift here changes local/CI Node selection.",
  },
  {
    pattern: "package.json",
    reason: "Host dependency pins (`dep-completer`) and `npm ci` for the materializer.",
  },
  {
    pattern: "package-lock.json",
    reason: "Lockfile for the host install that runs the materializer.",
  },
]);

export const DOSSIER_ACCEPTANCE_PATHS = Object.freeze(
  DOSSIER_ACCEPTANCE_PATH_CONTRACT.map((entry) => entry.pattern),
);
