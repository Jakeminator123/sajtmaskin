import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap: vi.fn(async () => ({})),
}));

import {
  buildDossierEnvScope,
  buildProjectEnvFileContents,
  injectProjectEnvFileIntoFilesJson,
  PROJECT_ENV_FILE_PATH,
  resolveDossierEnvScopeForFinalize,
} from "./project-env-file";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import { PIPELINE_ENV_LOCAL_MARKER } from "./env-local";

describe("buildProjectEnvFileContents", () => {
  it("never loads or renders stored project values", async () => {
    const { getStoredProjectEnvVarMap } = await import("@/lib/projects/project-env-vars");
    const getStoredMap = vi.mocked(getStoredProjectEnvVarMap);
    getStoredMap.mockClear();
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "integrations",
      dossierEnvScope: {
        envVars: [{ key: "OPENAI_API_KEY", purpose: "OpenAI API key" }],
      },
    });
    expect(getStoredMap).not.toHaveBeenCalled();
    expect(body).toMatch(/OPENAI_API_KEY=\s*$/m);
  });

  it("groups detected email-recipient keys under an email heading with a hint", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      dossierEnvScope: { envVars: [] },
      lifecycleStage: "design",
      projectFiles: [
        {
          path: "app/api/booking/route.ts",
          content:
            "const to = process.env.BOOKING_TO_EMAIL;\nconst from = process.env.BOOKING_FROM_EMAIL;\nconst misc = process.env.MY_RANDOM_KEY;",
        },
      ],
    });
    expect(body).toContain("Upptäckta integrationer");
    // Email-recipient keys get the dedicated heading + a "do I need these?" hint...
    expect(body).toContain("E-post (kontakt-/bokningsformulär)");
    expect(body).toContain("# BOOKING_TO_EMAIL=");
    expect(body).toContain("# BOOKING_FROM_EMAIL=");
    expect(body).toContain("email-not-configured");
    // ...while non-email custom keys stay in the generic bucket.
    expect(body).toContain("# MY_RANDOM_KEY=");
  });

  // STRIPEFALSKT (PR #2162, fynd F10): bygget av version 1ef2c02d listade
  // Stripe-nycklar bara för att skissens varningsrand heter `drawing-stripe`.
  it("lists no Stripe keys when 'stripe' only appears in a class name and a CSS rule", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      dossierEnvScope: { envVars: [] },
      lifecycleStage: "design",
      projectFiles: [
        {
          path: "app/page.tsx",
          content: `export default function Page() { return <div className="drawing-stripe" aria-hidden />; }`,
        },
        {
          path: "app/globals.css",
          content: `.drawing-stripe { height: 6px; background: repeating-linear-gradient(45deg, #111 0 6px, #fc0 6px 12px); }`,
        },
      ],
    });
    // The F2 header names STRIPE_SECRET_KEY as an example; only key lines count.
    expect(body).not.toMatch(/^#?\s*(?:NEXT_PUBLIC_)?STRIPE_[A-Z0-9_]+=/m);
    expect(body).not.toContain("# Stripe (stripe)");
  });

  it("still lists Stripe keys when the code imports Stripe", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      dossierEnvScope: { envVars: [] },
      lifecycleStage: "design",
      projectFiles: [
        {
          path: "app/api/checkout/route.ts",
          content: `import Stripe from "stripe";\nexport async function POST() { return new Response(null); }`,
        },
      ],
    });
    expect(body).toContain("# Stripe (stripe)");
    expect(body).toContain("# STRIPE_SECRET_KEY=");
  });
});

describe("injectProjectEnvFileIntoFilesJson", () => {
  it("appends env.example to a generated files array", async () => {
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH);
    expect(envFile).toBeDefined();
    expect(envFile?.path).toBe("env.example");
    expect(envFile?.content).not.toContain("STRIPE_SECRET_KEY=");
  });

  it("replaces an existing env.example file rather than duplicating", async () => {
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: "x" },
      { path: PROJECT_ENV_FILE_PATH, content: "OLD=value" },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFiles = parsed.filter((f) => f.path === PROJECT_ENV_FILE_PATH);
    expect(envFiles.length).toBe(1);
    expect(envFiles[0]?.content).not.toContain("OLD=value");
  });

  it("strips legacy env.env carry-overs when writing the new env.example", async () => {
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: "x" },
      { path: "env.env", content: "LEGACY=carried_over_from_old_run" },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    expect(parsed.find((f) => f.path === "env.env")).toBeUndefined();
    expect(parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH)).toBeDefined();
  });

  it("uses generated .env.local body as the generated layer", async () => {
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: "x" },
      { path: ".env.local", content: "MY_GEN_KEY=from_model" },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH);
    expect(envFile?.content).toContain("MY_GEN_KEY=from_model");
    expect(envFile?.content).toContain("# ── Värden modellen själv satte");
  });

  it("skips the pipeline-authored placeholder .env.local as the generated layer (F3)", async () => {
    // Regression pin (prod 2026-07-09, chat 7e8f51e0…): the scaffold merge
    // injects a FULL-catalog placeholder `.env.local` into every version's
    // files. On the next regeneration that file must NOT be read back as the
    // "generated" (model-authored) layer — "generated" keys always survive
    // dossier scoping, so the entire catalog laundered itself into the
    // F3 env.example ("Tier-3-stubbar är bortskalade" + 57 placeholder rows).
    const pipelineEnvLocal = [
      PIPELINE_ENV_LOCAL_MARKER,
      "# Same keys as tier-2 preview runtime; override with real values when deploying.",
      "",
      "CONTENTFUL_ACCESS_TOKEN=placeholder_cda_token",
      "STRIPE_SECRET_KEY=sk_test_placeholder_preview_not_real",
    ].join("\n");
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: "x" },
      { path: ".env.local", content: pipelineEnvLocal },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "integrations",
      dossierEnvScope: {
        envVars: [{ key: "OPENAI_API_KEY", purpose: "OpenAI API key" }],
      },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH);
    expect(envFile?.content).toContain("OPENAI_API_KEY");
    // The catalog keys from the pipeline-authored file must NOT leak through
    // as "model-set" values.
    expect(envFile?.content).not.toContain("CONTENTFUL_ACCESS_TOKEN=");
    expect(envFile?.content).not.toContain("STRIPE_SECRET_KEY=");
    expect(envFile?.content).not.toContain("# ── Värden modellen själv satte");
  });

  it("skips the pipeline-authored placeholder .env.local in F2 too (dossier-scoped)", async () => {
    const pipelineEnvLocal = [
      PIPELINE_ENV_LOCAL_MARKER,
      "CONTENTFUL_ACCESS_TOKEN=placeholder_cda_token",
    ].join("\n");
    const filesJson = JSON.stringify([{ path: ".env.local", content: pipelineEnvLocal }]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH);
    // Not as a VALUE line under the generated section. (An F2 "detected
    // integrations" comment `# KEY=` would be a different, commented shape.)
    expect(envFile?.content).not.toContain("\nCONTENTFUL_ACCESS_TOKEN=");
    expect(envFile?.content).not.toContain("# ── Värden modellen själv satte");
  });

  it("falls through to a model-emitted env file when the pipeline .env.local is skipped", async () => {
    // `.env.local` carries the pipeline marker (skipped); the model's own
    // `.env` must still be picked up as the generated layer.
    const pipelineEnvLocal = [
      PIPELINE_ENV_LOCAL_MARKER,
      "STRIPE_SECRET_KEY=sk_test_placeholder_preview_not_real",
    ].join("\n");
    const filesJson = JSON.stringify([
      { path: ".env.local", content: pipelineEnvLocal },
      { path: ".env", content: "MY_GEN_KEY=from_model" },
    ]);
    const next = await injectProjectEnvFileIntoFilesJson(filesJson, {
      appProjectId: "proj_test",
      // F3 so the F2 "detected integrations" comment block (which may echo
      // key names from project files) stays out of the assertion surface.
      lifecycleStage: "integrations",
      dossierEnvScope: { envVars: [] },
    });
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((f) => f.path === PROJECT_ENV_FILE_PATH);
    expect(envFile?.content).toContain("MY_GEN_KEY=from_model");
    expect(envFile?.content).not.toContain("STRIPE_SECRET_KEY=");
  });

  it("returns input unchanged if filesJson is invalid", async () => {
    const bad = "not valid json";
    const next = await injectProjectEnvFileIntoFilesJson(bad, {
      appProjectId: "proj_test",
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    expect(next).toBe(bad);
  });
});

describe("buildProjectEnvFileContents — dossier-scoped env.example (wave 1)", () => {
  it("drops the full placeholder catalog when the scope is empty", async () => {
    // Site with no dossiers: env.example should no longer dump Stripe/Supabase
    // etc. just because the catalogs contain them.
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "design",
      dossierEnvScope: { envVars: [] },
    });
    expect(body).not.toContain("STRIPE_SECRET_KEY=");
    expect(body).not.toContain("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=");
    // Project-preview tokens are project-specific and always kept.
    expect(body).toContain("# ── Stabila projekt-tokens");
    expect(body).toContain("designläge");
    expect(body).toContain("Bygg integrationer");
  });

  it("emits only the catalog keys a selected dossier declares", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "design",
      dossierEnvScope: {
        envVars: [
          { key: "STRIPE_SECRET_KEY", purpose: "Stripe secret" },
          { key: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", purpose: "Stripe publishable" },
        ],
      },
    });
    // Both are covered by the catalogs → keep their placeholder VALUE.
    expect(body).toMatch(/STRIPE_SECRET_KEY=.+/);
    expect(body).toMatch(/NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=.+/);
  });

  // Våg 2: an uncovered dossier key now shows a DEMO VALUE in F2 (so the
  // downloaded env.example documents the stub the preview boots with) instead
  // of the old empty line. F3 keeps the empty line (see the F3 test below).
  it("lists an uncovered dossier key with a demo value + its purpose in F2", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "design",
      dossierEnvScope: {
        envVars: [{ key: "MY_DOSSIER_ONLY_KEY", purpose: "Bespoke integration token" }],
      },
    });
    expect(body).toContain("Nycklar för valda byggblock");
    expect(body).toContain("# Bespoke integration token");
    // Demo value embeds the stub vocabulary (placeholder + not_real).
    expect(body).toContain("MY_DOSSIER_ONLY_KEY=my_dossier_only_key_placeholder_preview_not_real");
    // The demo value must classify as a stub (never real integration evidence).
    const { isLikelyStubEnvValue } = await import("@/lib/integrations/stub-env-filter");
    expect(isLikelyStubEnvValue("my_dossier_only_key_placeholder_preview_not_real")).toBe(true);
  });

  it("lists an uncovered dossier key as an empty line in F3 (real value required)", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "integrations",
      dossierEnvScope: {
        envVars: [{ key: "MY_DOSSIER_ONLY_KEY", purpose: "Bespoke integration token" }],
      },
    });
    expect(body).toContain("# Bespoke integration token");
    expect(body).toMatch(/MY_DOSSIER_ONLY_KEY=\s*$/m);
    expect(body).not.toContain("_placeholder_preview_not_real");
  });

  it("in F3 a stripped tier-3 dossier key surfaces empty; harmless keys keep values", async () => {
    const body = await buildProjectEnvFileContents({
      appProjectId: "proj_test",
      generatedEnvLocal: null,
      lifecycleStage: "integrations",
      dossierEnvScope: {
        envVars: [
          { key: "STRIPE_SECRET_KEY", purpose: "Stripe secret" },
          { key: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", purpose: "Stripe publishable" },
        ],
      },
    });
    // Tier-3 stub layer is stripped in F3 → the secret has no placeholder and
    // moves to the "fill me" dossier section as an empty line.
    expect(body).not.toContain("# ── Tier-3 placeholders");
    expect(body).toContain("Nycklar för valda byggblock");
    expect(body).toMatch(/STRIPE_SECRET_KEY=\s*$/m);
    // Harmless publishable key stays with its (safe) placeholder value.
    expect(body).toMatch(/NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=.+/);
  });

  it("keeps stored values out of injected files_json", async () => {
    const { getStoredProjectEnvVarMap } = await import("@/lib/projects/project-env-vars");
    const getStoredMap = vi.mocked(getStoredProjectEnvVarMap);
    getStoredMap.mockClear();
    const next = await injectProjectEnvFileIntoFilesJson(
      JSON.stringify([{ path: "app/page.tsx", content: "export default function Page(){}" }]),
      {
        appProjectId: "proj_test",
        lifecycleStage: "integrations",
        dossierEnvScope: {
          envVars: [{ key: "OPENAI_API_KEY", purpose: "OpenAI API key" }],
        },
      },
    );
    const parsed = JSON.parse(next) as Array<{ path: string; content: string }>;
    const envFile = parsed.find((file) => file.path === PROJECT_ENV_FILE_PATH);

    expect(getStoredMap).not.toHaveBeenCalled();
    expect(envFile?.content).toMatch(/OPENAI_API_KEY=\s*$/m);
  });

  it("scrubs a previously persisted env.example value on reinjection", async () => {
    const next = await injectProjectEnvFileIntoFilesJson(
      JSON.stringify([
        { path: "app/page.tsx", content: "export default function Page(){}" },
        { path: PROJECT_ENV_FILE_PATH, content: "OPENAI_API_KEY=sk-legacy-plaintext" },
      ]),
      {
        appProjectId: "proj_test",
        lifecycleStage: "integrations",
        dossierEnvScope: {
          envVars: [{ key: "OPENAI_API_KEY", purpose: "OpenAI API key" }],
        },
      },
    );

    expect(next).not.toContain("sk-legacy-plaintext");
    expect(next).toContain("OPENAI_API_KEY=");
  });
});

describe("buildDossierEnvScope / resolveDossierEnvScopeForFinalize", () => {
  it("unions inherited keys and restores purpose from the dossier registry", () => {
    const scope = buildDossierEnvScope({
      selectedDossiers: [],
      inheritedEnvKeys: ["RESEND_API_KEY", "EMAIL_FROM", "CONTACT_EMAIL_TO"],
    });
    expect(scope.envVars.map((envVar) => envVar.key)).toEqual([
      "RESEND_API_KEY",
      "EMAIL_FROM",
      "CONTACT_EMAIL_TO",
    ]);
    expect(scope.envVars.find((envVar) => envVar.key === "EMAIL_FROM")?.purpose).toContain(
      "From-address",
    );
  });

  it("inherits from previous files when this-round selection is empty", () => {
    const scope = resolveDossierEnvScopeForFinalize({
      selectedDossiers: [],
      previousFiles: [
        { path: "components/contact-form.tsx" },
        { path: "app/api/contact/route.ts" },
      ],
    });
    expect(scope.envVars.map((envVar) => envVar.key)).toEqual(
      expect.arrayContaining(["RESEND_API_KEY", "EMAIL_FROM", "CONTACT_EMAIL_TO"]),
    );
  });

  it("drops inherited keys that belong to an explicitly removed dossier", () => {
    const resend = getDossierById("resend-contact-form");
    expect(resend).not.toBeNull();
    const scope = resolveDossierEnvScopeForFinalize({
      selectedDossiers: [],
      removedDossiers: resend ? [resend] : [],
      persistedEnvKeys: ["RESEND_API_KEY", "EMAIL_FROM", "CONTACT_EMAIL_TO"],
    });
    expect(scope.envVars.map((envVar) => envVar.key)).not.toContain("RESEND_API_KEY");
  });

  it("drops snapshot-selected and persisted keys for a tombstoned capability", () => {
    const scope = resolveDossierEnvScopeForFinalize({
      selectedDossiers: [],
      previousFiles: [
        { path: "components/contact-form.tsx" },
        { path: "app/api/contact/route.ts" },
      ],
      persistedEnvKeys: [
        "RESEND_API_KEY",
        "STRIPE_SECRET_KEY",
        "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
      ],
      orchestrationSnapshot: {
        requestedCapabilities: ["payments", "contact-form"],
        removedCapabilities: ["Payments"],
      },
    });
    const keys = scope.envVars.map((envVar) => envVar.key);
    expect(keys).toEqual(expect.arrayContaining(["RESEND_API_KEY"]));
    expect(keys).not.toContain("STRIPE_SECRET_KEY");
    expect(keys).not.toContain("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY");
  });

  it("still inherits Stripe keys from a snapshot that lists payments without a tombstone", () => {
    const scope = resolveDossierEnvScopeForFinalize({
      selectedDossiers: [],
      persistedEnvKeys: ["STRIPE_SECRET_KEY"],
      orchestrationSnapshot: {
        requestedCapabilities: ["payments"],
      },
    });
    expect(scope.envVars.map((envVar) => envVar.key)).toContain("STRIPE_SECRET_KEY");
  });
});
