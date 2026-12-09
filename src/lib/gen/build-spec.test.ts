import { describe, expect, it, vi } from "vitest";
import { deriveBuildSpec, deriveFollowUpContextPolicy } from "./build-spec";
import type { PreGenerationContractContext } from "./contract/pre-generation-contracts";
import type { RoutePlan } from "./route-plan";
import type { ScaffoldManifest } from "./scaffolds/types";

const emptyContracts: PreGenerationContractContext = {
  contracts: {
    dataMode: "none",
    integrations: [],
    envVars: [],
  },
  unresolvedDecisions: [],
};

const marketingRoutePlan: RoutePlan = {
  provenance: { primarySource: "prompt", sources: ["prompt"] },
  siteType: "one-page",
  reason: "test",
  routes: [
    {
      path: "/",
      name: "Home",
      intent: "Primary landing page",
      required: true,
    },
  ],
};

const multiPageWebsiteRoutePlan: RoutePlan = {
  provenance: { primarySource: "prompt", sources: ["prompt"] },
  siteType: "brochure",
  reason: "test",
  routes: [
    { path: "/", name: "Home", intent: "Primary landing page", required: true },
    { path: "/om-oss", name: "Om oss", intent: "About page", required: false },
    { path: "/produkter", name: "Produkter", intent: "Catalog page", required: false },
  ],
};

const saasScaffold: ScaffoldManifest = {
  id: "saas-landing",
  label: "SaaS",
  description: "SaaS landing scaffold",
  allowedBuildIntents: ["website", "app"],
  tags: [],
  promptHints: [],
  files: [],
};

describe("deriveBuildSpec", () => {
  it("reuses the same small-follow-up gate for file-context and BuildSpec light policy", () => {
    expect(
      deriveFollowUpContextPolicy({
        prompt: "Update the CTA route in the header and tighten the spacing.",
        followUpIntent: "clear-refine",
        capabilityHeavy: false,
      }),
    ).toBe("light");

    expect(
      deriveFollowUpContextPolicy({
        prompt: "Lägg till en klickbar karusell med klockor och en 3D-figur som skjuter laser över hero-sektionen.",
        followUpIntent: "clear-refine",
        capabilityHeavy: true,
      }),
    ).toBe("normal");

    expect(
      deriveFollowUpContextPolicy({
        prompt: "Gör om från grunden med mörk editorial stil och ny layout.",
        followUpIntent: "clear-redesign",
        capabilityHeavy: false,
      }),
    ).toBe("normal");
  });

  it("does not downgrade image/placeholder follow-ups to light context", () => {
    for (const prompt of [
      "Byt bara hero-bilden till en AI-bild.",
      "Only replace the placeholder images.",
      "Ersätt bara placeholders med riktiga bilder.",
      "Just swap the hero image for a new photo.",
      "Byt bara ut bilden i hero-sektionen.",
    ]) {
      expect(
        deriveFollowUpContextPolicy({ prompt, capabilityHeavy: false }),
      ).toBe("normal");
    }
  });

  it("uses light context for short copy and targeted layout follow-ups", () => {
    expect(
      deriveFollowUpContextPolicy({
        prompt: "Byt rubriken i hero till Hantverk med hjärta.",
        followUpIntent: "clear-refine",
        capabilityHeavy: false,
      }),
    ).toBe("light");

    expect(
      deriveFollowUpContextPolicy({
        prompt: "Gör knappen i headern större och flytta den lite åt höger.",
        followUpIntent: "clear-refine",
        capabilityHeavy: false,
      }),
    ).toBe("light");
  });

  it("keeps init generations compact and deterministic", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en modern hemsida för ett arkitektkontor.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.buildIntent).toBe("website");
    expect(spec.generationMode).toBe("init");
    expect(spec.changeScope).toBe("redesign");
    expect(spec.stage).toBe("design");
    expect(spec.verificationPolicy).toBe("standard");
    expect(spec.contextPolicy).toBe("normal");
    expect(spec.tokenBudgets.scaffoldTokens).toBe(22_000);
    expect(spec.tokenBudgets.scaffoldChars).toBe(42_000);
    expect(spec.routeRealization).toEqual({
      mode: "full",
      primaryRoutePath: "/",
      fullRoutePaths: ["/"],
      shellRoutePaths: [],
    });
  });

  it("promotes init quality from Deep Brief qualityBar", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en hemsida för en ljudbutik.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
      brief: {
        qualityBar: "premium",
      },
    });

    expect(spec.qualityTarget).toBe("premium");
    expect(spec.contextPolicy).toBe("normal");
  });

  it("uses Deep Brief visual direction when inferring style pack", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en hemsida för en ljudbutik.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
      brief: {
        visualDirection: {
          styleKeywords: ["editorial", "noir"],
          typography: { headings: "Playfair Display", body: "Inter" },
        },
        toneAndVoice: ["atmospheric"],
      },
    });

    expect(spec.stylePack).toBe("editorial");
    expect(spec.stylePackSecondary).toBeNull();
  });

  it("uses bold-dramatic brief quality as a heavy-context signal", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en hemsida för en ljudbutik.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
      brief: {
        qualityBar: "bold-dramatic",
        motionLevel: "lively",
      },
    });

    expect(spec.qualityTarget).toBe("premium");
    expect(spec.contextPolicy).toBe("heavy");
  });

  it("uses light context by default for narrow copy follow-up edits", () => {
    const spec = deriveBuildSpec({
      prompt: "Förbättra copy och SEO i hero-sektionen men behåll designen.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });

    expect(spec.changeScope).toBe("copy");
    expect(spec.contextPolicy).toBe("light");
    expect(spec.verificationPolicy).toBe("fast");
    expect(spec.forbiddenPatterns).toContain("layout_reset_for_copy_change");
    expect(spec.forbiddenPatterns).toContain("unrequested_full_redesign");
  });

  it("enters integrations only via explicit stageOverride and makes the build premium", () => {
    const params = {
      prompt: "Gör detta deploy-ready och ready for production med billing och auth.",
      buildIntent: "app" as const,
      generationMode: "init" as const,
      resolvedScaffold: saasScaffold,
      routePlan: {
        provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
        siteType: "app-shell" as const,
        reason: "test",
        routes: [
          { path: "/", name: "Dashboard", intent: "Main app", required: true },
          { path: "/billing", name: "Billing", intent: "Billing", required: true },
          { path: "/settings", name: "Settings", intent: "Settings", required: true },
        ],
      },
      preGenerationContracts: {
        contracts: {
          dataMode: "persisted" as const,
          databaseProvider: "Supabase",
          authProvider: "NextAuth / Auth.js",
          paymentProvider: "Stripe",
          integrations: [
            { provider: "Stripe", name: "Stripe", reason: "billing", status: "chosen" as const, envVars: [] },
          ],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      promptStrategyMeta: { strategy: "phase_plan_build_refine" as const, promptType: "freeform" as const },
    };

    const f2 = deriveBuildSpec(params);
    expect(f2.stage).toBe("design");

    const f3 = deriveBuildSpec({ ...params, stageOverride: "integrations" });
    expect(f3.qualityTarget).toBe("premium");
    expect(f3.stage).toBe("integrations");
    expect(f3.verificationPolicy).toBe("standard");
    expect(f3.referenceCategories).toContain("backend");
  });

  it("uses normal context and standard verification for page-addition follow-ups", () => {
    const spec = deriveBuildSpec({
      prompt: "Add a new contact page with a form.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });

    expect(spec.changeScope).toBe("page-addition");
    expect(spec.contextPolicy).toBe("normal");
    expect(spec.verificationPolicy).toBe("standard");
    expect(spec.contextPolicy).not.toBe("light");
    expect(spec.verificationPolicy).not.toBe("fast");
  });

  it("keeps explicitly small local-layout follow-ups on light context", () => {
    const spec = deriveBuildSpec({
      prompt: "Update the CTA route in the header and tighten the spacing.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });

    expect(spec.changeScope).toBe("local-layout");
    expect(spec.contextPolicy).toBe("light");
    expect(spec.verificationPolicy).toBe("standard");
  });

  it("keeps scaffold-unlocked follow-ups off the light/fast small-edit path", () => {
    const spec = deriveBuildSpec({
      prompt: "Förbättra copy och SEO i hero-sektionen men behåll designen.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
      scaffoldUnlockedForMatch: true,
    });

    expect(spec.changeScope).toBe("copy");
    expect(spec.contextPolicy).toBe("normal");
    expect(spec.verificationPolicy).toBe("standard");
    expect(spec.stage).toBe("design");
  });

  it("keeps targeted repair follow-ups at least normal context", () => {
    const spec = deriveBuildSpec({
      prompt: `AUTO-FIX REQUEST — TARGETED REPAIR

Issues detected: typecheck failed.

Persisted errors for this version:
- [quality-gate:typecheck] app/opengraph-image.tsx(11,14): error TS2304: Cannot find name 'ImageResponse'.`,
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.changeScope).toBe("local-layout");
    expect(spec.contextPolicy).toBe("normal");
  });

  it("keeps capability-heavy visual follow-ups off the light/fast path", () => {
    const spec = deriveBuildSpec({
      prompt: "Lägg till en klickbar karusell med klockor och en 3D-figur som skjuter laser över hero-sektionen.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
      capabilities: {
        needsMotion: true,
        needs3D: true,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: false,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: false,
        needsEcommerce: false,
        needsCarousel: true,
        needsPremiumVisuals: false,
        needsCalendar: false,
        needsCommandSearch: false,
        needsThemeToggle: false,
      },
    });

    expect(spec.changeScope).toBe("local-layout");
    expect(spec.contextPolicy).toBe("heavy");
    expect(spec.verificationPolicy).toBe("standard");
  });

  it("keeps redesign follow-ups at least normal context with standard verification", () => {
    const spec = deriveBuildSpec({
      prompt: "Jag vill ha en full redesign av landningssidan.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });

    expect(spec.changeScope).toBe("redesign");
    expect(spec.contextPolicy).not.toBe("light");
    expect(["normal", "heavy"] as const).toContain(spec.contextPolicy);
    expect(spec.verificationPolicy).toBe("standard");
    expect(spec.forbiddenPatterns).not.toContain("unrequested_full_redesign");
  });

  it("promotes app init with multiple integrations to premium quality and heavy context", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en dashboard med Stripe och Supabase.",
      buildIntent: "app",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "test",
        routes: [{ path: "/", name: "App", intent: "Main", required: true }],
      },
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [
            { provider: "Stripe", name: "Stripe", reason: "billing", status: "chosen", envVars: [] },
            { provider: "Supabase", name: "Supabase", reason: "db", status: "chosen", envVars: [] },
          ],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.changeScope).toBe("integration");
    expect(spec.qualityTarget).toBe("premium");
    expect(spec.contextPolicy).toBe("heavy");
  });

  it("promotes multi-page websites to premium quality even without explicit app/integration signals", () => {
    // Prior to the multi-route promotion fix, multi-page sites stayed at
    // "standard". That under-spent the budget on the most error-prone
    // category (sites with >1 route hit cross-page consistency issues
    // disproportionately often). RouteCount > 1 now bumps quality to
    // premium so the verifier pass and richer context are enabled.
    const spec = deriveBuildSpec({
      prompt: "Bygg en hemsida för ett lokalt företag med startsida, om oss och produkter.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: multiPageWebsiteRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.changeScope).toBe("page-addition");
    expect(spec.qualityTarget).toBe("premium");
    expect(spec.contextPolicy).toBe("normal");
  });

  it("can defer extra init routes behind feature flag while preserving the full plan", async () => {
    const original = process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = "true";
    vi.resetModules();
    const { deriveBuildSpec: deriveBuildSpecWithFlag } = await import("./build-spec");

    const spec = deriveBuildSpecWithFlag({
      prompt: "Bygg en hemsida för ett lokalt företag med startsida, om oss och produkter.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: multiPageWebsiteRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.routeRealization).toEqual({
      mode: "primary-full-with-shells",
      primaryRoutePath: "/",
      fullRoutePaths: ["/"],
      shellRoutePaths: ["/om-oss", "/produkter"],
    });
    expect(spec.qualityTarget).toBe("standard");
    expect(spec.contextPolicy).toBe("normal");
    expect(spec.stage).toBe("design");

    if (original === undefined) {
      delete process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    } else {
      process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = original;
    }
    vi.resetModules();
  });

  it("keeps small auth route clusters fully realized when they are needed for init", async () => {
    const original = process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = "true";
    vi.resetModules();
    const { deriveBuildSpec: deriveBuildSpecWithFlag } = await import("./build-spec");

    const spec = deriveBuildSpecWithFlag({
      prompt: "Build an app with login, signup and forgot password before the main dashboard.",
      buildIntent: "app",
      generationMode: "init",
      resolvedScaffold: saasScaffold,
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "Auth + app entry flow",
        routes: [
          { path: "/", name: "Dashboard", intent: "Main app shell", required: true },
          { path: "/login", name: "Login", intent: "Authentication entry", required: false },
          { path: "/signup", name: "Signup", intent: "Account creation", required: false },
          { path: "/forgot-password", name: "Forgot Password", intent: "Password reset", required: false },
        ],
      },
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });

    expect(spec.routeRealization).toEqual({
      mode: "primary-full-with-shells",
      primaryRoutePath: "/",
      fullRoutePaths: ["/", "/login", "/signup", "/forgot-password"],
      shellRoutePaths: [],
    });

    if (original === undefined) {
      delete process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    } else {
      process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = original;
    }
    vi.resetModules();
  });

  it("maps tokenBudgets to contextPolicy levels (light, normal, heavy)", () => {
    const light = deriveBuildSpec({
      prompt: "Uppdatera bara rubriken, behåll layouten.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(light.contextPolicy).toBe("light");
    expect(light.tokenBudgets).toEqual({
      scaffoldTokens: 13_000,
      refsTokens: 5_000,
      systemContextTokens: 22_000,
      scaffoldChars: 24_000,
      refsChars: 16_000,
      systemContextChars: 70_000,
    });

    const normal = deriveBuildSpec({
      prompt: "Add a new page for our services section.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(normal.contextPolicy).toBe("normal");
    expect(normal.tokenBudgets).toEqual({
      scaffoldTokens: 22_000,
      refsTokens: 12_000,
      systemContextTokens: 60_000,
      scaffoldChars: 42_000,
      refsChars: 38_000,
      systemContextChars: 192_000,
    });

    const heavy = deriveBuildSpec({
      prompt: "Init med Redis och Clerk.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [
            { provider: "Redis", name: "Redis", reason: "cache", status: "chosen", envVars: [] },
            { provider: "Clerk", name: "Clerk", reason: "auth", status: "chosen", envVars: [] },
          ],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });
    expect(heavy.contextPolicy).toBe("heavy");
    expect(heavy.tokenBudgets).toEqual({
      scaffoldTokens: 32_000,
      refsTokens: 16_000,
      systemContextTokens: 80_000,
      scaffoldChars: 60_000,
      refsChars: 50_000,
      systemContextChars: 256_000,
    });
  });

  it("adds unrequested_full_redesign to forbiddenPatterns for non-redesign follow-ups", () => {
    const pageAddition = deriveBuildSpec({
      prompt: "Ny sida för pricing.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(pageAddition.changeScope).toBe("page-addition");
    expect(pageAddition.forbiddenPatterns).toContain("unrequested_full_redesign");

    const localLayout = deriveBuildSpec({
      prompt: "Justera spacing i hero-sektionen.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(localLayout.changeScope).toBe("local-layout");
    expect(localLayout.forbiddenPatterns).toContain("unrequested_full_redesign");
  });

  it("treats explicit visual-only 3D follow-ups as local layout, not redesign or integration", () => {
    const spec = deriveBuildSpec({
      prompt:
        "Lägg till en tydligt synlig flygande 3D-anka ovanpå den befintliga sidan. Behåll nuvarande sida och ingen redesign. Lägg inte till backend, API-routes, auth, betalning eller externa tjänster.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_technical" },
      capabilities: {
        needsMotion: true,
        needs3D: true,
        needsPhysics: false,
        needsParallax: false,
        needsPayments: false,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: false,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: false,
        needsGame: false,
        needsEcommerce: false,
        needsCarousel: false,
        needsPremiumVisuals: false,
        needsCalendar: false,
        needsCommandSearch: false,
        needsThemeToggle: false,
      },
    });

    expect(spec.changeScope).toBe("local-layout");
    expect(spec.referenceCategories).not.toContain("backend");
    expect(spec.forbiddenPatterns).toContain("unrequested_full_redesign");
  });

  it("treats physics, forms, auth, payments, parallax and game as heavy capability context", () => {
    const heavyFlags = [
      "needsPhysics",
      "needsForms",
      "needsAuth",
      "needsPayments",
      "needsParallax",
      "needsGame",
    ] as const;

    for (const flag of heavyFlags) {
      const spec = deriveBuildSpec({
        prompt: `Follow-up requiring ${flag}`,
        buildIntent: "website",
        generationMode: "followUp",
        resolvedScaffold: saasScaffold,
        routePlan: marketingRoutePlan,
        preGenerationContracts: emptyContracts,
        promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
        capabilities: {
          needsMotion: false,
          needs3D: false,
          needsPhysics: false,
          needsParallax: false,
          needsPayments: false,
          needsCharts: false,
          needsDatabase: false,
          needsAuth: false,
          needsAppShell: false,
          needsDataUI: false,
          needsForms: false,
          needsGame: false,
          needsEcommerce: false,
          needsCarousel: false,
          needsPremiumVisuals: false,
          needsCalendar: false,
          needsCommandSearch: false,
          needsThemeToggle: false,
          [flag]: true,
        },
      });

      expect(spec.contextPolicy, flag).toBe("heavy");
      expect(spec.capabilityFlags?.heavy, flag).toBe(true);
      expect(spec.capabilityFlags?.signals, flag).toContain(flag);
    }
  });

  it("treats isFirstCodeGeneration as effective init for route realization", async () => {
    const original = process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = "true";
    vi.resetModules();
    const { deriveBuildSpec: deriveBuildSpecWithFlag } = await import("./build-spec");

    const spec = deriveBuildSpecWithFlag({
      prompt: "Bygg en hemsida för ett lokalt företag med startsida, om oss och produkter.",
      buildIntent: "website",
      generationMode: "followUp",
      isFirstCodeGeneration: true,
      resolvedScaffold: null,
      routePlan: multiPageWebsiteRoutePlan,
      preGenerationContracts: emptyContracts,
    });

    expect(spec.routeRealization).toEqual({
      mode: "primary-full-with-shells",
      primaryRoutePath: "/",
      fullRoutePaths: ["/"],
      shellRoutePaths: ["/om-oss", "/produkter"],
    });

    if (original === undefined) {
      delete process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    } else {
      process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = original;
    }
    vi.resetModules();
  });

  it("preserves existing shell routes on unrelated follow-up prompts", async () => {
    const original = process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = "true";
    vi.resetModules();
    const { deriveBuildSpec: deriveBuildSpecWithFlag } = await import("./build-spec");

    const spec = deriveBuildSpecWithFlag({
      prompt: "Ändra färgen på headern till mörkblå.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: null,
      routePlan: multiPageWebsiteRoutePlan,
      preGenerationContracts: emptyContracts,
      existingShellRoutePaths: ["/om-oss", "/produkter"],
    });

    expect(spec.routeRealization?.mode).toBe("primary-full-with-shells");
    expect(spec.routeRealization?.shellRoutePaths).toEqual(["/om-oss", "/produkter"]);

    if (original === undefined) {
      delete process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    } else {
      process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = original;
    }
    vi.resetModules();
  });

  it("expands a specific shell route when user explicitly asks to build it out", async () => {
    const original = process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = "true";
    vi.resetModules();
    const { deriveBuildSpec: deriveBuildSpecWithFlag } = await import("./build-spec");

    const spec = deriveBuildSpecWithFlag({
      prompt: "Bygg ut om oss-sidan med teammedlemmar och historia.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: null,
      routePlan: multiPageWebsiteRoutePlan,
      preGenerationContracts: emptyContracts,
      existingShellRoutePaths: ["/om-oss", "/produkter"],
    });

    expect(spec.routeRealization?.shellRoutePaths).toEqual(["/produkter"]);
    expect(spec.routeRealization?.fullRoutePaths).toContain("/om-oss");

    if (original === undefined) {
      delete process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT;
    } else {
      process.env.SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT = original;
    }
    vi.resetModules();
  });

  it("treats 'add a pricing section' as a local-layout edit, not a page-addition", () => {
    const spec = deriveBuildSpec({
      prompt: "Add a pricing section to the homepage.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(spec.changeScope).toBe("local-layout");
  });

  it("still detects page-addition when an explicit page word follows the section cue", () => {
    const spec = deriveBuildSpec({
      prompt: "Add a pricing section AND a separate contact page.",
      buildIntent: "website",
      generationMode: "followUp",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
    });
    expect(spec.changeScope).toBe("page-addition");
  });

  it("treats Swedish section cues ('avsnitt', 'block', 'sektion') the same way", () => {
    for (const prompt of [
      "Lägg till ett pricing-block ovanför footern.",
      "Lägg till ett testimonials-avsnitt.",
      "Bygg in en ny sektion för referenser.",
    ]) {
      const spec = deriveBuildSpec({
        prompt,
        buildIntent: "website",
        generationMode: "followUp",
        resolvedScaffold: saasScaffold,
        routePlan: marketingRoutePlan,
        preGenerationContracts: emptyContracts,
      });
      expect(spec.changeScope).toBe("local-layout");
    }
  });

  it("picks the highest-scoring stylepack instead of first-match", () => {
    const spec = deriveBuildSpec({
      prompt: "Make it a futuristic minimalist luxury landing page with refined gold accents.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
    });
    expect(spec.stylePack).toBe("luxury");
  });

  it("surfaces a secondary stylepack when the runner-up is close", () => {
    const tighter = deriveBuildSpec({
      prompt: "A luxury editorial layout for a refined magazine.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
    });
    expect(tighter.stylePack).toBe("editorial");
    expect(tighter.stylePackSecondary).toBe("luxury");
  });

  it("falls back to scaffold-derived stylepack when the prompt has no style cues", () => {
    const blogScaffold: ScaffoldManifest = { ...saasScaffold, id: "blog", label: "Blog" };
    const spec = deriveBuildSpec({
      prompt: "Bygg en sida för min hund.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: blogScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
    });
    expect(spec.stylePack).toBe("editorial");
    expect(spec.stylePackSecondary).toBeNull();
  });

  it("scales tokenBudgets up when the model has a larger context window", () => {
    const integrationsContracts: PreGenerationContractContext = {
      contracts: {
        dataMode: "none",
        integrations: [
          { provider: "Redis", name: "Redis", reason: "cache", status: "chosen", envVars: [] },
          { provider: "Clerk", name: "Clerk", reason: "auth", status: "chosen", envVars: [] },
        ],
        envVars: [],
      },
      unresolvedDecisions: [],
    };
    const baseline = deriveBuildSpec({
      prompt: "Init med Redis och Clerk.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: integrationsContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    });
    const bigWindow = deriveBuildSpec({
      prompt: "Init med Redis och Clerk.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: integrationsContracts,
      promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
      modelContextWindowTokens: 1_000_000,
    });
    expect(bigWindow.tokenBudgets.systemContextTokens).toBe(
      Math.round((baseline.tokenBudgets.systemContextTokens ?? 0) * 3),
    );
    expect(bigWindow.tokenBudgets.scaffoldChars).toBeGreaterThan(
      baseline.tokenBudgets.scaffoldChars,
    );
  });

  it("clamps tokenBudgets to the 0.6x floor for tiny-window models", () => {
    const tiny = deriveBuildSpec({
      prompt: "Bygg en enkel landningssida.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: saasScaffold,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      modelContextWindowTokens: 32_000,
    });
    expect(tiny.contextPolicy).toBe("normal");
    expect(tiny.tokenBudgets.systemContextTokens).toBe(Math.round(60_000 * 0.6));
  });

  it("populates capabilityFlags from inferred capabilities", () => {
    const spec = deriveBuildSpec({
      prompt: "Add a 3D hero with motion.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
      capabilities: {
        needsMotion: true,
        needs3D: true,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: false,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: false,
        needsEcommerce: false,
        needsCarousel: false,
        needsPremiumVisuals: false,
        needsCalendar: false,
        needsCommandSearch: false,
        needsThemeToggle: false,
      },
    });
    expect(spec.capabilityFlags?.heavy).toBe(true);
    expect(spec.capabilityFlags?.signals).toContain("needs3D");
    // needsMotion is intentionally NOT in `signals` — it is not part of
    // `HEAVY_CAPABILITY_KEYS` (matches `hasHeavyCapabilities`).
    expect(spec.capabilityFlags?.signals).not.toContain("needsMotion");
  });

  it("returns an empty capabilityFlags signal list when capabilities is null", () => {
    const spec = deriveBuildSpec({
      prompt: "Bygg en sida.",
      buildIntent: "website",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: marketingRoutePlan,
      preGenerationContracts: emptyContracts,
    });
    expect(spec.capabilityFlags?.heavy).toBe(false);
    expect(spec.capabilityFlags?.signals).toEqual([]);
  });

  it("exposes contextPolicyScore alongside contextPolicy", () => {
    const heavy = deriveBuildSpec({
      prompt: "Bygg dashboard med Stripe + Supabase.",
      buildIntent: "app",
      generationMode: "init",
      resolvedScaffold: null,
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "test",
        routes: [
          { path: "/", name: "Dashboard", intent: "Main", required: true },
          { path: "/billing", name: "Billing", intent: "B", required: true },
          { path: "/settings", name: "Settings", intent: "S", required: true },
        ],
      },
      preGenerationContracts: {
        contracts: {
          dataMode: "persisted",
          integrations: [
            { provider: "Stripe", name: "Stripe", reason: "billing", status: "chosen", envVars: [] },
            { provider: "Supabase", name: "Supabase", reason: "db", status: "chosen", envVars: [] },
          ],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      promptStrategyMeta: { strategy: "phase_plan_build_refine", promptType: "freeform" },
    });
    expect(heavy.contextPolicy).toBe("heavy");
    expect(heavy.contextPolicyScore ?? 0).toBeGreaterThanOrEqual(4);
  });
});

describe("isShellPageContent", () => {
  it("detects standard shell page content", async () => {
    const { isShellPageContent } = await import("./build-spec");
    const shellContent = `import Link from "next/link";
export default function OmOssPage() {
  return (
    <main className="min-h-[70vh] bg-[oklch(0.58_0.22_262)] text-white">
      <Badge>Förberedd sida</Badge>
      <p>Varför sidan är enkel just nu</p>
      <Link href="/om-oss">Skapa sida</Link>
    </main>
  );
}`;
    expect(isShellPageContent(shellContent)).toBe(true);
  });

  it("rejects full page content", async () => {
    const { isShellPageContent } = await import("./build-spec");
    const fullContent = `"use client";
import Image from "next/image";
export default function OmOssPage() {
  return (
    <main className="min-h-screen bg-white">
      <h1>Om oss</h1>
      <p>Vi grundades 2020.</p>
    </main>
  );
}`;
    expect(isShellPageContent(fullContent)).toBe(false);
  });

  it("detects shell even if one marker was reformatted away", async () => {
    const { isShellPageContent } = await import("./build-spec");
    const partialShell = `export default function Page() {
  return (
    <main className="bg-[oklch(0.58_0.22_262)]">
      <p>Varför sidan är enkel just nu</p>
    </main>
  );
}`;
    expect(isShellPageContent(partialShell)).toBe(true);
  });

  it("rejects empty or very large content", async () => {
    const { isShellPageContent } = await import("./build-spec");
    expect(isShellPageContent("")).toBe(false);
    expect(isShellPageContent("x".repeat(9000))).toBe(false);
  });
});

describe("deriveBuildSpec — Byggval complexityHint", () => {
  // Neutral en-sidesinit utan premium-signaler: qualityTarget = standard.
  const neutralBase = {
    prompt: "En sajt för min lilla verksamhet i Göteborg.",
    buildIntent: "website" as const,
    generationMode: "init" as const,
    resolvedScaffold: null,
    routePlan: marketingRoutePlan,
    preGenerationContracts: emptyContracts,
  };

  it("floors qualityTarget at premium for 'complex' on an otherwise standard init", () => {
    expect(deriveBuildSpec(neutralBase).qualityTarget).toBe("standard");
    expect(
      deriveBuildSpec({ ...neutralBase, complexityHint: "complex" }).qualityTarget,
    ).toBe("premium");
  });

  it("never demotes qualityTarget for 'simple' (multipage promotion wins)", () => {
    const multipage = { ...neutralBase, routePlan: multiPageWebsiteRoutePlan };
    expect(deriveBuildSpec(multipage).qualityTarget).toBe("premium");
    expect(
      deriveBuildSpec({ ...multipage, complexityHint: "simple" }).qualityTarget,
    ).toBe("premium");
  });

  it("biases contextPolicy score: complex +2, simple -1, medium no-op", () => {
    const baseScore = deriveBuildSpec(neutralBase).contextPolicyScore ?? 0;
    expect(
      deriveBuildSpec({ ...neutralBase, complexityHint: "complex" }).contextPolicyScore,
    ).toBe(baseScore + 2);
    expect(
      deriveBuildSpec({ ...neutralBase, complexityHint: "simple" }).contextPolicyScore,
    ).toBe(baseScore - 1);
    expect(
      deriveBuildSpec({ ...neutralBase, complexityHint: "medium" }).contextPolicyScore,
    ).toBe(baseScore);
  });

  it("ignores the hint on follow-ups (init-only)", () => {
    const followUp = {
      ...neutralBase,
      generationMode: "followUp" as const,
      prompt: "Gör om hela sajten från grunden med mycket mer innehåll.",
    };
    const without = deriveBuildSpec(followUp);
    const withHint = deriveBuildSpec({ ...followUp, complexityHint: "complex" });
    expect(withHint.qualityTarget).toBe(without.qualityTarget);
    expect(withHint.contextPolicyScore).toBe(without.contextPolicyScore);
  });
});

describe("build budget under matching.routePlan (tolkningsplanen PR-8)", () => {
  const init = {
    prompt: "Bygg en snygg hemsida för ett arkitektkontor.",
    buildIntent: "website" as const,
    generationMode: "init" as const,
    resolvedScaffold: null,
    routePlan: marketingRoutePlan,
    preGenerationContracts: emptyContracts,
    promptStrategyMeta: { strategy: "direct" as const, promptType: "freeform" as const, complexityScore: 5 },
    brief: { motionLevel: "lively" },
  };

  it("reads quality and complexity words on the default path", () => {
    const spec = deriveBuildSpec(init);
    expect(spec).toMatchObject({ qualityTarget: "premium", contextPolicy: "heavy" });
  });

  it("uses only the brief and Byggval in interpretation", () => {
    vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "interpretation");
    try {
      expect(deriveBuildSpec(init)).toMatchObject({ qualityTarget: "standard", contextPolicy: "normal" });
      expect(deriveBuildSpec({ ...init, brief: { motionLevel: "lively", qualityBar: "premium" } }))
        .toMatchObject({ qualityTarget: "premium", contextPolicy: "heavy" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps follow-ups on today's path", () => {
    const followUp = { ...init, generationMode: "followUp" as const, prompt: "Gör om hela sajten från grunden." };
    const today = deriveBuildSpec(followUp).contextPolicyScore;
    vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "interpretation");
    try {
      expect(deriveBuildSpec(followUp).contextPolicyScore).toBe(today);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps today's budget in shadow and logs enum ids", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "keyword");
      const today = deriveBuildSpec(init);
      info.mockClear();
      vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "shadow");
      const shadow = deriveBuildSpec(init);
      // Shadow delivers exactly the keyword BuildSpec; only the log differs.
      expect(shadow).toEqual(today);
      expect(shadow).toMatchObject({ qualityTarget: "premium", contextPolicy: "heavy" });
      const diff = info.mock.calls.find(([message]) => message === "[interpretation] diff")?.[1];
      expect(diff).toMatchObject({
        point: "routePlan",
        source: "brief",
        keywordOnly: ["context:heavy", "quality:premium"],
        interpretationOnly: ["context:normal", "quality:standard"],
      });
      expect(info.mock.calls.filter(([message]) => message === "[build-spec] quality_target_promoted_for_keyword"))
        .toHaveLength(1);
    } finally {
      info.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("computes the shadow budget on the interpreted pages, not today's", () => {
    // Today's plan got extra pages from page words; the interpreted plan is the home page only.
    const plain = {
      ...init,
      prompt: "En hemsida för en frisör.",
      brief: { qualityBar: "clean" },
      routePlan: multiPageWebsiteRoutePlan,
      promptStrategyMeta: { strategy: "direct" as const, promptType: "freeform" as const, complexityScore: 0 },
    };
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "interpretation");
      const interpreted = deriveBuildSpec({ ...plain, routePlan: marketingRoutePlan });
      vi.stubEnv("SAJTMASKIN_MATCH_ROUTE_PLAN", "shadow");
      info.mockClear();
      const shadow = deriveBuildSpec({ ...plain, shadowRoutePlan: marketingRoutePlan });
      expect(shadow.qualityTarget).toBe("premium");
      const diff = info.mock.calls.find(([message]) => message === "[interpretation] diff")?.[1] as
        { keywordOnly: string[]; interpretationOnly: string[]; agreed: string[] } | undefined;
      expect([...(diff?.interpretationOnly ?? []), ...(diff?.agreed ?? [])])
        .toContain(`quality:${interpreted.qualityTarget}`);
      expect(interpreted.qualityTarget).toBe("standard");
      expect(diff?.keywordOnly).toContain("quality:premium");
    } finally {
      info.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});