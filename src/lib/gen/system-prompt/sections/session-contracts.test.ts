import { describe, expect, it } from "vitest";
import type { BuildSpec } from "../../build-spec";
import { F2_PAYMENT_MOCK_SURFACE } from "../../f2-visitor-copy";
import { estimateTokens } from "../../tokens";
import {
  buildImportedRepoBaselineSnapshot,
  buildImportedRepoContractContext,
} from "@/lib/templates/imported-repo-contract";
import {
  CAMPAIGN_FIRST_BUILD_SURFACE_FILES,
  renderBuildIntentBlock,
  renderF2ContractBlock,
  renderFileSurfaceBudgetBlock,
  renderImportedRepoBlock,
  renderPreGenerationContractsBlock,
  renderTier3IntegrationBlock,
} from "./session-contracts";

const f3BuildSpec = {
  stage: "integrations",
} as BuildSpec;

describe("renderImportedRepoBlock", () => {
  it("renders authoritative current structure beside the historical import reference", () => {
    const importedFiles = [
      {
        path: "package.json",
        content: JSON.stringify({
          scripts: { dev: "next dev", build: "next build" },
          dependencies: { next: "16.2.10", react: "19.2.7" },
        }),
        language: "json",
      },
      {
        path: "src/app/page.tsx",
        content: "export default function Page() { return null }",
        language: "tsx",
      },
    ];
    const baseline = buildImportedRepoBaselineSnapshot({
      files: importedFiles,
      origin: { kind: "v0_template", templateId: "tmpl_1" },
      versionId: "version_1",
      capturedAt: "2026-08-12T08:00:00.000Z",
    });
    const context = buildImportedRepoContractContext(
      [
        ...importedFiles,
        {
          path: "src/app/about/page.tsx",
          content: "export default function About() { return null }",
          language: "tsx",
        },
      ],
      { importedRepoBaseline: baseline },
    );

    const rendered = renderImportedRepoBlock(true, context).join("\n");

    expect(rendered).toContain("Imported repository context (not a Scaffold)");
    expect(rendered).toContain("current project structure is authoritative");
    expect(rendered).toContain("`/about`");
    expect(rendered).toContain("Initial import reference from version version_1");
    expect(rendered).toContain("must never restore, regenerate, or overwrite current files");
  });

  it("never renders contract context for an ordinary project", () => {
    expect(renderImportedRepoBlock(false, undefined)).toEqual([]);
  });
});

describe("renderTier3IntegrationBlock", () => {
  it("does not replace an unresolved provider contract with legacy defaults", () => {
    const lines = renderPreGenerationContractsBlock(
      {
        contracts: {
          dataMode: "persisted",
          integrations: [
            {
              kind: "auth",
              dossierCapability: "auth",
              selectionSource: "explicit",
              provider: "Authentication provider not selected",
              name: "Authentication provider not selected",
              reason: "Clerk was rejected",
              status: "unresolved",
            },
          ],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      f3BuildSpec,
    ).join("\n");
    expect(lines).toContain("provider choice unresolved");
    expect(lines).toContain("Never substitute a capability default");
    expect(lines).not.toContain("Auth.js Credentials");
    expect(lines).not.toContain("SQLite");
  });
  it("prefers the file-derived parent-version spec over empty prompt contracts", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: {
        requirements: [
          {
            key: "clerk",
            name: "Clerk",
            provider: "clerk",
            requiredRealEnvKeys: ["CLERK_SECRET_KEY"],
            placeholderOkEnvKeys: [],
            featureRuntimeEnvKeys: [],
            warnOnlyEnvKeys: [],
            buildInstructions: ["Wire the existing Clerk dossier files."],
            setupGuide: "Add the Clerk secret.",
            hasConfigNoticeComponent: false,
          },
        ],
      },
    });

    expect(lines.join("\n")).toContain("Tier-3 Integration Build Plan");
    expect(lines.join("\n")).toContain("CLERK_SECRET_KEY");
  });

  it("falls back to prompt contracts when parent files contain no integrations", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          paymentProvider: "stripe",
          integrations: [
            {
              provider: "stripe",
              name: "Stripe",
              reason: "newly approved provider",
              status: "chosen",
              envVars: ["STRIPE_SECRET_KEY"],
            },
          ],
          envVars: [{ key: "STRIPE_SECRET_KEY", reason: "Stripe" }],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: { requirements: [] },
    });

    expect(lines.join("\n")).toContain("Stripe");
    expect(lines.join("\n")).toContain("STRIPE_SECRET_KEY");
  });

  it("adds an explicitly approved provider beside existing file-derived integrations", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: {
        requirements: [
          {
            key: "clerk",
            name: "Clerk",
            provider: "clerk",
            requiredRealEnvKeys: ["CLERK_SECRET_KEY"],
            placeholderOkEnvKeys: [],
            featureRuntimeEnvKeys: [],
            warnOnlyEnvKeys: [],
            buildInstructions: ["Keep Clerk."],
            setupGuide: "Clerk",
            hasConfigNoticeComponent: false,
          },
        ],
      },
      approvedProviders: ["stripe"],
    });

    expect(lines.join("\n")).toContain("CLERK_SECRET_KEY");
    expect(lines.join("\n")).toContain("STRIPE_SECRET_KEY");
  });

  it("builds a plan from approvals when the parent has no integration files", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: { dataMode: "none", integrations: [], envVars: [] },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: { requirements: [] },
      approvedProviders: ["stripe"],
    });

    expect(lines.join("\n")).toContain("Stripe");
    expect(lines.join("\n")).toContain("STRIPE_SECRET_KEY");
  });

  it("does not weave prompt-contract candidates into an approval-only plan", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          paymentProvider: "stripe",
          integrations: [
            {
              provider: "stripe",
              name: "Stripe",
              reason: "speculative prompt contract",
              status: "chosen",
              envVars: ["STRIPE_SECRET_KEY"],
            },
            {
              provider: "resend",
              name: "Resend",
              reason: "speculative prompt contract",
              status: "chosen",
              envVars: ["RESEND_API_KEY"],
            },
          ],
          envVars: [
            { key: "STRIPE_SECRET_KEY", reason: "Stripe" },
            { key: "RESEND_API_KEY", reason: "Resend" },
          ],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: { requirements: [] },
      approvedProviders: ["stripe"],
    });

    const rendered = lines.join("\n");
    expect(rendered).toContain("Stripe");
    expect(rendered).toContain("STRIPE_SECRET_KEY");
    expect(rendered).not.toContain("Resend");
    expect(rendered).not.toContain("RESEND_API_KEY");
  });

  it("keeps the contract's envVars for an APPROVED dossier-less provider (F-b978adccc911)", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [
            {
              provider: "posthog",
              name: "PostHog",
              reason: "user-requested analytics",
              status: "chosen",
              envVars: ["NEXT_PUBLIC_POSTHOG_KEY", "POSTHOG_PROJECT_HOST"],
            },
            {
              provider: "resend",
              name: "Resend",
              reason: "speculative prompt contract",
              status: "chosen",
              envVars: ["RESEND_API_KEY"],
            },
          ],
          envVars: [
            { key: "NEXT_PUBLIC_POSTHOG_KEY", reason: "PostHog" },
            { key: "RESEND_API_KEY", reason: "Resend" },
          ],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: { requirements: [] },
      approvedProviders: ["posthog"],
    });

    const rendered = lines.join("\n");
    // posthog has no dossier — the registry-only derivation drops the
    // contract's specific envVars. The APPROVED provider's contract
    // requirement must win the merge, while the unapproved Resend
    // candidate stays excluded (SM-005).
    expect(rendered).toContain("POSTHOG_PROJECT_HOST");
    expect(rendered).not.toContain("RESEND_API_KEY");
  });

  it("unions file spec with approval only — not prompt-contract providers", () => {
    const lines = renderTier3IntegrationBlock({
      buildSpec: f3BuildSpec,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          integrations: [
            {
              provider: "resend",
              name: "Resend",
              reason: "speculative prompt contract",
              status: "chosen",
              envVars: ["RESEND_API_KEY"],
            },
          ],
          envVars: [{ key: "RESEND_API_KEY", reason: "Resend" }],
        },
        unresolvedDecisions: [],
      },
      tier3BuildSpec: {
        requirements: [
          {
            key: "clerk",
            name: "Clerk",
            provider: "clerk",
            requiredRealEnvKeys: ["CLERK_SECRET_KEY"],
            placeholderOkEnvKeys: [],
            featureRuntimeEnvKeys: [],
            warnOnlyEnvKeys: [],
            buildInstructions: ["Keep Clerk."],
            setupGuide: "Clerk",
            hasConfigNoticeComponent: false,
          },
        ],
      },
      approvedProviders: ["stripe"],
    });

    const rendered = lines.join("\n");
    expect(rendered).toContain("CLERK_SECRET_KEY");
    expect(rendered).toContain("STRIPE_SECRET_KEY");
    expect(rendered).not.toContain("Resend");
    expect(rendered).not.toContain("RESEND_API_KEY");
  });
});

describe("renderF2ContractBlock visitor-facing demo text (H02)", () => {
  const block = renderF2ContractBlock({ stage: "design" } as BuildSpec, ["contact-form"]).join("\n");

  it("prescribes an honest toast that points to the confirmed e-mail or phone", () => {
    expect(block).toContain("Formuläret är inte kopplat ännu – mejla oss på <e-post> eller ring <telefon>.");
    expect(block).toContain("drop a half without a confirmed value");
    expect(block).toContain('With neither: `"Formuläret är inte kopplat ännu, så meddelandet skickades inte."`');
    expect(block).toContain("Never invent an e-mail address or phone number.");
    expect(block).toContain(
      'never mention the builder ("demo", "Bygg integrationer", "Byggblock", "integrationsbygget", "previewpanelen")',
    );
    // The local-confirmation shape `findVerifiedDemoFormLocations` proves.
    expect(block).toContain("`onSubmit` calls `event.preventDefault()`, then `toast.success(\"…\")` with one string literal");
  });

  it("keeps the form and payment lines within their token budget", () => {
    // Every design build pays for these lines. The H02 wording measured 518
    // tokens before it was tightened; grow it only on purpose.
    const visitorCopy = block
      .split("\n")
      .filter((line) => /^- (Forms|Form toast|Contact\/booking forms|Auth UIs|Payments UIs)\b/.test(line));
    expect(visitorCopy).toHaveLength(5);
    expect(estimateTokens(visitorCopy.join("\n"))).toBeLessThanOrEqual(505);
  });

  it("gives visitors no builder vocabulary or false receipt to copy", () => {
    expect(block).not.toContain("Meddelandet mottaget");
    expect(block).not.toContain("Bokningen mottagen");
    expect(block).not.toContain("mejl aktiveras i 'Bygg integrationer'");
    expect(block).not.toContain("klicka 'Bygg integrationer' i previewpanelen");
    expect(block).not.toContain("Anmälan sparas när tjänsten kopplas in");
  });

  it("uses the payment text the F2 capability hint also renders", () => {
    expect(block).toContain(`checkout summary card with ${F2_PAYMENT_MOCK_SURFACE} No Stripe`);
    expect(block).not.toContain("Betala (demo)");
  });
});

describe("renderF2ContractBlock says what the Design SDK guard does", () => {
  // `tier3-sdk-guard-fixer` strips every deny-listed import in Design unless an
  // earlier Integrations build already wired it. A prompt that promises another
  // way out makes the model write a route whose imports are then stripped.
  const ban = (block: string) =>
    block.slice(block.indexOf("**FORBIDDEN in F2"), block.indexOf("**INSTEAD in F2"));

  it("offers no 'unless the user asks' escape from the ban", () => {
    const block = renderF2ContractBlock({ stage: "design" } as BuildSpec, []).join("\n");
    expect(ban(block).length).toBeGreaterThan(0);
    expect(ban(block)).not.toMatch(/unless/i);
    expect(ban(block)).toContain("or this message asks for backend wiring");
  });

  it("keeps the one exemption the guard also has: integrations already built", () => {
    const block = renderF2ContractBlock({ stage: "design" } as BuildSpec, [], ["stripe"]).join("\n");
    expect(ban(block)).toContain("EXCEPTION — already built integrations");
    expect(ban(block)).not.toMatch(/unless/i);
  });

  it("lets the kept files of a built integration keep the env keys they read, but no new routes", () => {
    const exception = renderF2ContractBlock({ stage: "design" } as BuildSpec, [], ["stripe"])
      .find((line) => line.includes("EXCEPTION — already built integrations"));
    expect(exception).toContain("the `process.env` keys those files read");
    expect(exception).toContain("also to new routes for these packages");
  });
});

describe("renderBuildIntentBlock follows the generation stage (D18)", () => {
  const intents = ["template", "website", "app"] as const;
  const render = (intent: (typeof intents)[number], buildSpec: BuildSpec | null) =>
    renderBuildIntentBlock(intent, buildSpec).join("\n");

  it.each(intents)("gives Design no backend escape the stage contract forbids: %s", (intent) => {
    for (const buildSpec of [{ stage: "design" } as BuildSpec, null]) {
      const block = render(intent, buildSpec);
      expect(block).not.toMatch(/unless/i);
      expect(block).not.toContain("Full Next.js runtime is available");
      expect(block).not.toContain("any npm package");
    }
  });

  it("points Design to the stage contract for the lines that differ", () => {
    expect(render("template", { stage: "design" } as BuildSpec)).toContain(
      "Show any database or login need as preview UI over local data",
    );
    expect(render("app", { stage: "design" } as BuildSpec)).toContain(
      "API routes, Server Actions, middleware and provider SDKs are wired in the Integrations build",
    );
  });

  it("keeps the Integrations wording unchanged", () => {
    expect(render("template", f3BuildSpec)).toContain(
      "- Avoid heavy app logic, databases, or authentication unless explicitly requested.",
    );
    expect(render("app", f3BuildSpec)).toContain(
      "- Full Next.js runtime is available: Server Actions, API routes, middleware, and any npm package. Use them when the app needs real data flow.",
    );
    expect(render("website", f3BuildSpec)).toBe(render("website", { stage: "design" } as BuildSpec));
  });
});

describe("renderFileSurfaceBudgetBlock", () => {
  const spec = (buildIntent: BuildSpec["buildIntent"], generationMode: BuildSpec["generationMode"] = "init") =>
    ({ buildIntent, generationMode, stage: "design" }) as BuildSpec;
  // The block as every build had it before SKISSGOLV: other builds keep it byte for byte.
  const before = (files: number, routes: number, scaffold = "landing-page") => [
    "## File Surface Budget",
    "",
    `- **Generated surface budget:** aim for <= ${files} app-surface files for this generation (${routes} route${routes === 1 ? "" : "s"}, scaffold: ${scaffold}).`,
    "- Prefer route files plus 3-5 focused components. Do not split every section into its own file.",
    "- Do not emit scaffold-owned files, placeholder API routes, icons, config files, or duplicated theme/layout files unless explicitly required by the user.",
    "- `finalProjectFiles` may be higher after scaffold/finalize materialization; keep your own generated surface small.",
    "",
  ];

  it("keeps every other build's surface byte for byte: free text, follow-ups, repairs and apps", () => {
    expect(renderFileSurfaceBudgetBlock({ buildSpec: spec("website"), routeCount: 1, scaffoldId: "landing-page" })).toEqual(before(8, 1));
    expect(renderFileSurfaceBudgetBlock({ buildSpec: spec("website"), routeCount: 3, scaffoldId: "landing-page" })).toEqual(before(12, 3));
    expect(renderFileSurfaceBudgetBlock({ buildSpec: spec("app"), routeCount: 1, scaffoldId: "landing-page" })).toEqual(before(14, 1));
    // A follow-up (and a repair, which runs as one) never gets the campaign's surface, even with the flag.
    expect(renderFileSurfaceBudgetBlock({ buildSpec: spec("website", "followUp"), routeCount: 1, scaffoldId: "landing-page", campaignFirstBuild: true }))
      .toEqual(before(8, 1));
    expect(renderFileSurfaceBudgetBlock({ buildSpec: spec("website"), routeCount: 1, scaffoldId: "landing-page", campaignFirstBuild: false }))
      .toEqual(before(8, 1));
  });

  it("gives the campaign's first build a higher ceiling, never a target, one component file per section", () => {
    const block = renderFileSurfaceBudgetBlock({ buildSpec: spec("website"), routeCount: 1, scaffoldId: "landing-page", campaignFirstBuild: true });
    expect(CAMPAIGN_FIRST_BUILD_SURFACE_FILES).toBe(20);
    expect(block[0]).toBe("## File Surface Budget");
    expect(block.join("\n")).toContain("aim for <= 20 app-surface files for this generation (1 route, scaffold: landing-page).");
    // Dokument 05 §3C: 20 is a soft ceiling; the files follow the confirmed sections and functions.
    expect(block.join("\n")).toContain("This is a ceiling, not a target: write only the files the listed sections and the ordered functions need.");
    expect(block.join("\n")).not.toContain("many deep sections");
    // B2b put most sections inline in the page file (SKISSGOLV): the rule names the file.
    expect(block.join("\n")).toContain("Write each section of the start page as its own component file under `components/`, and let the page file only import and order them");
    expect(block.join("\n")).not.toContain("3-5 focused components");
    expect(block.join("\n")).not.toContain("keep your own generated surface small");
  });
});
