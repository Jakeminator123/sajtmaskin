/**
 * Consolidated sections:
 * - intro.ts
 * - contracts.ts
 *
 * Grouped during OMTAG-03 style refactor — no behavior change.
 */

import { describeInitDossierExclusions } from "../../dossiers/init-exclusions";
import { describeInitHero, describeInitPrimaryAction } from "@/lib/builder/init-build-choices";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { renderTier3F2DenyBlockLines } from "@/lib/integrations/tier3-sdk-deny";
import {
  deriveTier3BuildSpec,
  deriveTier3BuildSpecForProviderKeys,
  renderTier3BuildPlanBlock,
  type Tier3BuildSpec,
} from "@/lib/integrations/tier3-build-spec";
import { BUILD_INTENT_GUIDANCE, resolveBuildIntentRules } from "../../intent-guidance";
import { F2_PAYMENT_MOCK_SURFACE } from "../../f2-visitor-copy";
import type { BuildSpec } from "../../build-spec";
import type { PreGenerationContractContext } from "../../contract/pre-generation-contracts";
import type {
  ImportedRepoContractContext,
  ImportedRepoContractV1,
} from "@/lib/templates/imported-repo-contract";

export function renderGenerationModeBlock(isFollowUp: boolean): string[] {
  if (!isFollowUp) return [];
  return [
    "## Generation Mode: Follow-Up",
    "",
    "You are editing/refining the current project state from previous generations. Treat the scaffold, route plan, project context, and continuity signals below as the latest known implementation context. Apply only the user's requested changes unless they clearly ask for a redesign.",
    "",
    "### Element Preservation Rule",
    "",
    "When you output a file, your version **fully replaces** the previous file at that path. The host has NO line-level diff — it is all-or-nothing per file. This means:",
    "",
    "- If you emit `app/page.tsx`, every section, component, media element, and interactive block from the previous version MUST appear in your output unless the user explicitly asked to remove it.",
    "- Pay special attention to: `<video>` elements, video placeholder UIs (play buttons, poster images), `<canvas>`, `<iframe>`, `<form>`, 3D scenes (`<Canvas>`, `<Physics>`), inline SVGs, and custom media components.",
    '- "Change the hero" means change its styling/content — NOT remove the video player or media element inside it.',
    "- The host merge guard will reject your file and keep the old version if it detects structural elements were dropped. Write the complete file correctly the first time.",
    '**Ordningsregel:** Den här bevarings-regeln (follow-up preservation) går före scaffold-variant "adapt freely"-instruktionen senare i prompten. Variant-estetik får aldrig motivera att ta bort, byta typ på, eller flytta bevarade element vid follow-up. Vid clear-redesign-intent gäller variant-frihet i stället.',
    "",
  ];
}

/**
 * Contract block for follow-ups on verbatim repo imports (v0-templates from
 * Blob / ZIP imports). These projects do NOT follow the own-engine scaffold
 * conventions — they ship their own package.json (often pnpm + different
 * framework versions), file structure and config. Without this block the LLM
 * tends to "normalize" the repo toward the standard scaffold stack, which
 * breaks lockfile-frozen installs and working templates.
 */
function compactContractList(values: readonly string[], limit = 12): string {
  if (values.length === 0) return "none detected";
  const shown = values.slice(0, limit).map((value) => `\`${value}\``);
  return `${shown.join(", ")}${values.length > limit ? ` (+${values.length - limit} more)` : ""}`;
}

function renderImportedRepoContractSummary(
  label: string,
  contract: ImportedRepoContractV1,
): string[] {
  const scripts = Object.entries(contract.package.scripts).map(
    ([name, family]) => `${name}:${family}`,
  );
  const versions = Object.entries(contract.package.frameworkVersions).map(
    ([name, version]) => `${name}@${version}`,
  );
  const aliases = contract.structure.aliases.map(({ name, target }) => `${name} -> ${target}`);
  return [
    `#### ${label}`,
    "",
    `- Contract hash: \`${contract.contractHash.slice(0, 16)}\``,
    `- Runtime shape: framework=\`${contract.structure.framework}\`, router=\`${contract.structure.router}\`, source-root=\`${contract.structure.sourceRoot}\`, package-manager=\`${contract.package.manager}\``,
    `- Package manifest: ${contract.package.packageJsonPath ? `\`${contract.package.packageJsonPath}\`` : "not found"}; lockfiles: ${compactContractList(contract.package.lockfiles, 4)}`,
    `- Script families: ${compactContractList(scripts, 3)}; framework packages: ${compactContractList(versions, 10)}`,
    `- Entry/layout files: ${compactContractList(contract.structure.entries, 10)}`,
    `- Routes: ${compactContractList(contract.structure.routes, 14)}`,
    `- Config files: ${compactContractList(contract.structure.configs, 10)}`,
    `- Global/style entry files: ${compactContractList(contract.structure.styles, 8)}`,
    `- Path aliases: ${compactContractList(aliases, 8)}`,
    `- Environment key names referenced (values are never captured): ${compactContractList(contract.envKeys, 12)}`,
    `- Deterministic risk flags: ${compactContractList(contract.risks, 12)}`,
    "",
  ];
}

function renderImportedRepoContractContext(
  context: ImportedRepoContractContext | undefined,
): string[] {
  if (!context) return [];
  const lines = [
    "### Imported repository context (not a Scaffold)",
    "",
    "This Dynamic Context is derived from the exact selected parent-version files. **The current project structure is authoritative.** The import reference is historical only and must never restore, regenerate, or overwrite current files. It contains only bounded structural and source metadata—never file contents, environment values, or secrets.",
    "",
    ...renderImportedRepoContractSummary("Current project structure", context.current),
  ];
  if (!context.baseline) {
    lines.push(
      "#### Import reference",
      "",
      "No initialization reference exists for this legacy chat. Use the current project structure and Current Project Files; do not infer a standard Scaffold.",
      "",
    );
  } else if (context.baseline.contract.contractHash === context.current.contractHash) {
    lines.push(
      "#### Import reference",
      "",
      `The current project structure still matches imported version \`${context.baseline.versionId}\` (hash \`${context.baseline.contract.contractHash.slice(0, 16)}\`).`,
      "",
    );
  } else {
    lines.push(
      ...renderImportedRepoContractSummary(
        `Initial import reference from version ${context.baseline.versionId} (historical only)`,
        context.baseline.contract,
      ),
    );
  }
  return lines;
}

export function renderImportedRepoBlock(
  importedRepoMode: boolean | undefined,
  contractContext?: ImportedRepoContractContext,
): string[] {
  if (!importedRepoMode) return [];
  return [
    "## Imported Template Project (verbatim repo)",
    "",
    "This project was imported as a COMPLETE, WORKING repository (a v0 template or repo import). It is not built on the standard scaffold. Non-negotiable rules:",
    "",
    "- **Respect the repo's own structure and conventions.** Files may live under `src/app/`, use different aliases, or follow patterns unlike the standard scaffold. Follow what the existing files do — never restructure to match scaffold conventions.",
    "- **Do NOT rewrite `package.json` unless the change genuinely requires a new dependency.** If you must add one, add ONLY that dependency and keep every existing version, script, `packageManager` field and override exactly as-is. Never change the versions of `next`, `react`, `react-dom`, `tailwindcss` or any other existing dependency.",
    "- **Do NOT emit lockfiles** (`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`) or config files (`next.config.*`, `tsconfig.json`, `postcss.config.*`, `tailwind.config.*`) unless the user's request is specifically about them.",
    "- **Emit only the files you change.** The rest of the repo is preserved as-is.",
    "- Use the libraries and versions the repo already depends on. Check `## Current Project Files` for what exists before importing anything new.",
    "",
    ...renderImportedRepoContractContext(contractContext),
  ];
}

export function renderCustomInstructionsBlock(customInstructions?: string): string[] {
  const trimmedCustom = customInstructions?.trim();
  if (!trimmedCustom) return [];
  // One renderer fragment binds every line of user text to this section.
  return [`## Custom Instructions (from the user)\n\n${trimmedCustom}\n`];
}

// ── F2 / Design Stage Contract (HARD) ─────────────────────────────────
// F2 = visual fidelity stage. The user is iterating on look-and-feel,
// NOT on backend integrations. Tier-3 imports/process.env references
// bloat output, leak imports the user didn't ask for, and force the
// builder UI into "fill in env vars"-mode which we explicitly want
// to avoid. F3 ("Bygg integrationer" / fidelity3) is when integrations are wired
// in — and only when the user has clicked that button.
// See `.cursor/rules/env-flow-f2-mute.mdc`.
/**
 * Counter-instruction for capabilities the F2 mute removed from this round
 * (`OrchestrationBase.mutedCapabilities`).
 *
 * The mute drops the dossier from the prompt but says nothing about what the
 * model should do instead — so a prompt that names a service ("Mailchimp")
 * made the model hand-build `app/api/mailchimp/route.ts` (198 lines), whose
 * imports the F2 SDK deny-list then stripped, which blocked the preview
 * entirely. Naming the muted capabilities makes the rule concrete instead of
 * a generic "no backend": build the surface, never the route.
 */
function renderF2MutedCapabilitiesLines(
  mutedCapabilities: readonly string[] | null | undefined,
): string[] {
  const muted = Array.from(
    new Set(
      (mutedCapabilities ?? [])
        .filter((capability): capability is string => typeof capability === "string")
        .map((capability) => capability.trim().toLowerCase())
        .filter((capability) => capability.length > 0),
    ),
  );
  if (muted.length === 0) return [];
  return [
    `**Deferred integrations in THIS round: ${muted.join(", ")}.**`,
    "",
    "The user asked for these by name (possibly naming a vendor such as Mailchimp, Resend or Stripe). They are deferred to the integration stage, so for each one:",
    "",
    "- Do NOT create any file under `app/api/**` for it — no route handler, no webhook, no server action that talks to the service.",
    "- Do NOT import its SDK or client library, and do NOT read its `process.env` keys.",
    "- DO render the full, beautiful surface the user would see (subscribe field, form, list, button) with local `useState` and the visitor-facing form toast described above.",
    "- Put `data-demo-only` on that demo `<form>` (or a wrapper). Product postcheck already honors the attribute.",
    "- Do NOT claim in UI copy that the service is connected. The builder tells the user separately that it is planned for the next step.",
    "",
  ];
}

export function renderF2ContractBlock(
  buildSpec: BuildSpec | null | undefined,
  mutedCapabilities?: readonly string[] | null,
  /**
   * Deny-listed SDKs the base version already imports
   * (`collectBuiltTier3SdkModules`). A Design follow-up on an integration
   * version keeps them; the ban below applies to every other package.
   */
  builtSdkModules?: readonly string[] | null,
): string[] {
  if (buildSpec?.stage === "integrations") return [];
  const builtLines =
    builtSdkModules && builtSdkModules.length > 0
      ? [
          `- EXCEPTION — already built integrations: this project already imports ${builtSdkModules.map((mod) => `\`${mod}\``).join(", ")} from an earlier Integrations build. Keep those imports, their server files, routes, dependencies and the \`process.env\` keys those files read exactly as they are when you edit a file that uses them. Do not replace them with demo code. Every other ban in this list still applies, also to new routes for these packages.`,
        ]
      : [];
  return [
    "## Generation Stage: F2 / Design (HARD CONTRACT)",
    "",
    "You are generating a **visual design preview**. The user wants to see, click, and iterate on the UI. They have NOT asked you to wire in any external services.",
    "",
    // No "unless the user asks" escape here: the Design SDK guard
    // (`tier3-sdk-guard-fixer`) strips every top-level `import` of a
    // deny-listed package whatever the prompt says, and the capability mute
    // leaves the dossier out of the prompt. An exception in the text only made
    // the model write a route whose imports were then stripped. The guard
    // exempts one thing: packages an earlier Integrations build already
    // imports, and `builtLines` lifts the import ban for those, plus the env
    // keys their kept files read. New routes stay banned even for those
    // packages, so the text is stricter than the guard there: Design keeps a
    // built integration but never extends it.
    // Kept shorter than the text it replaced: every Design build pays for it.
    "**FORBIDDEN in F2 — even if a dossier example shows it, the prompt names a service, or this message asks for backend wiring (the host strips these imports in Design):**",
    "",
    "- Do NOT `import` any of these packages:",
    // Deny-list rendered from `config/integrations/tier3-sdk-deny.json` so
    // this prompt block and the mechanical `tier3-sdk-guard-fixer` can
    // never drift apart. Add a module in the JSON; both update.
    ...renderTier3F2DenyBlockLines(),
    ...builtLines,
    "- Do NOT use `process.env.STRIPE_*`, `process.env.SUPABASE_*`, `process.env.CLERK_*`, `process.env.RESEND_*`, `process.env.SANITY_*`, `process.env.GOOGLE_CLIENT_*`, `process.env.AUTH_SECRET`, or any other tier-3 secret. Public `NEXT_PUBLIC_GA_ID` etc. is fine if the user wanted analytics.",
    "- Do NOT emit a `.env.local` listing tier-3 keys.",
    "- Do NOT add Stripe API routes (`/api/stripe/*`, `/api/checkout/*`), webhooks (`/api/webhooks/*`), or auth callbacks.",
    "",
    "**INSTEAD in F2, for any 'backend' need:**",
    "",
    "- Store preview data in local TypeScript constants. Preserve supplied prices and other facts. Use example records only for requested sample data.",
    "- Forms: `useState`; `onSubmit` calls `event.preventDefault()`, then `toast.success(\"…\")` with one string literal. No POST endpoint, no DB.",
    "- Mark every F2 demo `<form>` with `data-demo-only` on the form or a wrapper. Product postcheck already honors that attribute. Do not invent an `action` URL or API route.",
    '- Form toast: real visitors read it on the published site. Never claim anything was sent, booked or saved; never mention the builder ("demo", "Bygg integrationer", "Byggblock", "integrationsbygget", "previewpanelen"). Use `"Formuläret är inte kopplat ännu – mejla oss på <e-post> eller ring <telefon>."` with the e-mail and phone the site already shows (from the order or business facts), written literally into the string; drop a half without a confirmed value. With neither: `"Formuläret är inte kopplat ännu, så meddelandet skickades inte."` Never invent an e-mail address or phone number.',
    "- Contact/booking forms that would SEND EMAIL: still render the full, beautiful form UI (name/email/message fields, validation) with the form toast above. Do NOT emit an email API route, do NOT import an email SDK, and do NOT reference `process.env` for email addresses — never invent env keys like `BOOKING_TO_EMAIL`, `CONTACT_EMAIL_TO` or other `*_EMAIL` variables. Real email delivery is wired in F3 via the contact-form dossier's canonical keys (`RESEND_API_KEY`, `EMAIL_FROM`, `CONTACT_EMAIL_TO`).",
    '- Auth UIs: render a beautiful `<LoginForm>` with email/password fields that calls `toast.success("Inloggningen är inte öppen ännu.")` on submit. No real session.',
    `- Payments UIs: render a beautiful checkout summary card with ${F2_PAYMENT_MOCK_SURFACE} No Stripe, no API call.`,
    "- Search: client-side `Array.filter()` over the inline mock data.",
    "",
    ...renderF2MutedCapabilitiesLines(mutedCapabilities),
    'Why: the user will click **"Bygg integrationer"** in the preview panel when they want to lift the site to F3 / integrations stage. THAT is when real keys, SDKs and API routes get wired in — by a separate generation pass with a separate prompt that explicitly asks for it. Right now, your job is to make the visual frontend perfect.',
    "",
  ];
}

/**
 * Same stage test as `renderF2ContractBlock`: anything but Integrations gets
 * the Design wording, so the two blocks never disagree about backend wiring.
 */
export function renderBuildIntentBlock(
  intent: BuildIntent,
  buildSpec: BuildSpec | null | undefined,
): string[] {
  const stage = buildSpec?.stage === "integrations" ? "integrations" : "design";
  return [
    `## Build Intent: ${BUILD_INTENT_GUIDANCE[intent].label}`,
    "",
    ...resolveBuildIntentRules(intent, stage).map((rule) => `- ${rule}`),
    "",
  ];
}

export function renderGenerationProfileBlock(buildSpec: BuildSpec | null | undefined): string[] {
  if (!buildSpec) return [];
  const referenceFamilies =
    buildSpec.referenceCategories.length > 0 ? buildSpec.referenceCategories.join(", ") : "general";
  const styleDirection = buildSpec.stylePackSecondary
    ? `${buildSpec.stylePack} (with hints of ${buildSpec.stylePackSecondary})`
    : buildSpec.stylePack;
  const primaryAction = describeInitPrimaryAction(buildSpec.initBuildChoices);
  const exclusions = buildSpec.generationMode === "init" && buildSpec.stage !== "integrations"
    ? describeInitDossierExclusions(buildSpec.initBuildChoices) : "";
  const profileLines: string[] = [
    "## Generation Profile",
    "",
    ...(exclusions ? ["- " + exclusions] : []),
    ...(primaryAction ? ["- " + primaryAction] : []),
    ...(buildSpec.initBuildChoices?.heroChoice ? [`- **User-selected homepage hero:** ${describeInitHero(buildSpec.initBuildChoices.heroChoice)}`] : []),
    `- **Style direction:** ${styleDirection}`,
    `- **Quality tier:** ${buildSpec.qualityTarget}`,
    `- **Reference families:** ${referenceFamilies}`,
  ];
  if (buildSpec.capabilityFlags?.heavy && (buildSpec.capabilityFlags.signals?.length ?? 0) > 0) {
    profileLines.push(`- **Capability signals:** ${buildSpec.capabilityFlags.signals.join(", ")}`);
  }
  if (buildSpec.forbiddenPatterns.length > 0) {
    profileLines.push(`- **Forbidden patterns:** ${buildSpec.forbiddenPatterns.join(", ")}`);
  }
  profileLines.push("");
  return profileLines;
}

/**
 * The campaign's first build (SKISSGOLV, ägarbeslut 2026-12-10): the start page
 * carries the draft's sections and the chosen parts, each with a component file
 * of its own, so its ceiling is higher than a simple website's 8 to 12 files.
 * A soft ceiling, never a target (dokument 05 §3C, 2026-12-12): the files follow
 * the confirmed sections and functions. Every other build keeps its budget.
 */
export const CAMPAIGN_FIRST_BUILD_SURFACE_FILES = 20;

export function renderFileSurfaceBudgetBlock(params: {
  buildSpec: BuildSpec | null | undefined;
  routeCount: number;
  scaffoldId?: string | null;
  /** The campaign's first build, init only (`campaign-first-build-phase.ts`). */
  campaignFirstBuild?: boolean;
}): string[] {
  const { buildSpec, routeCount, scaffoldId } = params;
  if (!buildSpec) return [];
  if (params.campaignFirstBuild && buildSpec.generationMode === "init") {
    return [
      "## File Surface Budget",
      "",
      `- **Generated surface budget:** aim for <= ${CAMPAIGN_FIRST_BUILD_SURFACE_FILES} app-surface files for this generation (${routeCount} route${routeCount === 1 ? "" : "s"}, scaffold: ${scaffoldId ?? "none"}). This is a ceiling, not a target: write only the files the listed sections and the ordered functions need.`,
      "- Write each section of the start page as its own component file under `components/`, and let the page file only import and order them; add shared pieces where sections repeat them.",
      "- Do not emit scaffold-owned files, placeholder API routes, icons, config files, or duplicated theme/layout files unless explicitly required by the user.",
      "- `finalProjectFiles` may be higher after scaffold/finalize materialization.",
      "",
    ];
  }
  const simpleWebsite =
    buildSpec.buildIntent === "website" &&
    buildSpec.stage === "design" &&
    routeCount <= 3;
  const maxSurfaceFiles = simpleWebsite ? (routeCount <= 1 ? 8 : 12) : 14;
  return [
    "## File Surface Budget",
    "",
    `- **Generated surface budget:** aim for <= ${maxSurfaceFiles} app-surface files for this generation (${routeCount} route${routeCount === 1 ? "" : "s"}, scaffold: ${scaffoldId ?? "none"}).`,
    "- Prefer route files plus 3-5 focused components. Do not split every section into its own file.",
    "- Do not emit scaffold-owned files, placeholder API routes, icons, config files, or duplicated theme/layout files unless explicitly required by the user.",
    "- `finalProjectFiles` may be higher after scaffold/finalize materialization; keep your own generated surface small.",
    "",
  ];
}

export function renderTier3IntegrationBlock(params: {
  buildSpec: BuildSpec | null | undefined;
  preGenerationContracts: PreGenerationContractContext | null | undefined;
  tier3BuildSpec?: Tier3BuildSpec | null;
  approvedProviders?: readonly string[] | null;
}): string[] {
  const { buildSpec, preGenerationContracts, tier3BuildSpec, approvedProviders } = params;
  const fileDerivedSpec = (tier3BuildSpec?.requirements.length ?? 0) > 0 ? tier3BuildSpec : null;
  const hasApprovedProviders = (approvedProviders?.length ?? 0) > 0;
  // ── Tier-3 Integration Build Plan (F3 only) ────────────────────────────
  // When stage is fidelity3 we render the structured tier-3 spec
  // derived from the contracts. This block tells the F3 LLM exactly which
  // env keys are guaranteed present and what wiring steps to perform.
  if (
    buildSpec?.stage !== "integrations" ||
    (!fileDerivedSpec &&
      !hasApprovedProviders &&
      (!preGenerationContracts || preGenerationContracts.contracts.integrations.length === 0))
  ) {
    return [];
  }
  try {
    // One source per F3 round, in priority order: file-derived parent-version
    // spec > explicit approval > prompt contracts. File spec is the base;
    // current-round approvals are unioned in. Prompt contracts never
    // contribute UNAPPROVED candidates (SM-005) — but an APPROVED provider
    // that is missing from the static registry (custom/unmapped) keeps its
    // contract-derived requirements, otherwise the approval would erase its
    // env/setup needs entirely (pr-ai-review F-b978adccc911 on #1023).
    const normalizeProviderKey = (value: string) =>
      value.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const approvedKeySet = new Set(
      (approvedProviders ?? []).map((provider) => normalizeProviderKey(provider)),
    );
    const contractRequirementsForApproved = (): Tier3BuildSpec["requirements"] => {
      if (!hasApprovedProviders || !preGenerationContracts) return [];
      return deriveTier3BuildSpec(preGenerationContracts.contracts).requirements.filter(
        (requirement) =>
          approvedKeySet.has(normalizeProviderKey(requirement.provider)) ||
          approvedKeySet.has(normalizeProviderKey(requirement.key)),
      );
    };
    let spec: Tier3BuildSpec;
    if (fileDerivedSpec) {
      const approvedProviderSpec = hasApprovedProviders
        ? deriveTier3BuildSpecForProviderKeys(approvedProviders ?? [])
        : { requirements: [] };
      const seenKeys = new Set(
        fileDerivedSpec.requirements.map((requirement) => requirement.key),
      );
      // Contract-derived first: for a def-known provider it carries the
      // contract's specific envVars/enforcement hints, which the
      // registry-only derivation lacks.
      const extraApproved = [
        ...contractRequirementsForApproved(),
        ...approvedProviderSpec.requirements,
      ].filter((requirement) => {
        if (seenKeys.has(requirement.key)) return false;
        seenKeys.add(requirement.key);
        return true;
      });
      spec = {
        requirements: [...fileDerivedSpec.requirements, ...extraApproved].sort((a, b) =>
          a.key.localeCompare(b.key),
        ),
      };
    } else if (hasApprovedProviders) {
      const registrySpec = deriveTier3BuildSpecForProviderKeys(approvedProviders ?? []);
      const seenKeys = new Set<string>();
      // Same precedence as the file branch: the contract's requirement for
      // an APPROVED provider wins over the registry-only generic (richer
      // envVars); the registry fills in approvals the contract never named.
      const merged = [
        ...contractRequirementsForApproved(),
        ...registrySpec.requirements,
      ].filter((requirement) => {
        if (seenKeys.has(requirement.key)) return false;
        seenKeys.add(requirement.key);
        return true;
      });
      spec = { requirements: merged.sort((a, b) => a.key.localeCompare(b.key)) };
    } else {
      spec = preGenerationContracts
        ? deriveTier3BuildSpec(preGenerationContracts.contracts)
        : { requirements: [] };
    }
    const block = renderTier3BuildPlanBlock(spec);
    if (block) {
      return [block, ""];
    }
  } catch {
    // Never block prompt assembly on a tier-3 rendering error.
  }
  return [];
}

// ── Pre-Generation Contracts (F3 only) ─────────────────────────────────
// This block lists Auth/Stripe/integration providers, env vars, and a
// placeholder policy that references `process.env` + Credentials. That is
// integration/env wiring guidance — it directly contradicts the F2 design
// contract (`renderF2ContractBlock`), which forbids exactly these things.
// Rendering both in the same prompt gives the LLM conflicting orders, so the
// contracts block is gated to F3 (`stage === "integrations"`), mirroring
// `renderTier3IntegrationBlock`. In F2 env keys stay parked in `env.example`
// and are wired in F3 ("Bygg integrationer"). See
// `.cursor/rules/env-flow-f2-mute.mdc`.
export function renderPreGenerationContractsBlock(
  preGenerationContracts: PreGenerationContractContext | null | undefined,
  buildSpec?: BuildSpec | null | undefined,
): string[] {
  if (!preGenerationContracts) return [];
  if (buildSpec?.stage !== "integrations") return [];
  const { contracts, unresolvedDecisions } = preGenerationContracts;
  const hasContractSignal =
    contracts.dataMode !== "none" ||
    Boolean(contracts.databaseProvider) ||
    Boolean(contracts.authProvider) ||
    Boolean(contracts.paymentProvider) ||
    contracts.integrations.length > 0 ||
    contracts.envVars.length > 0 ||
    unresolvedDecisions.length > 0;
  if (!hasContractSignal) return [];

  const parts: string[] = ["## Pre-Generation Contracts", ""];
  parts.push(`- **Data mode:** ${contracts.dataMode}`);
  if (contracts.databaseProvider) parts.push(`- **Database:** ${contracts.databaseProvider}`);
  if (contracts.authProvider) parts.push(`- **Auth:** ${contracts.authProvider}`);
  if (contracts.paymentProvider) parts.push(`- **Payment:** ${contracts.paymentProvider}`);
  for (const integration of contracts.integrations.slice(0, 8)) {
    const envSuffix = integration.envVars?.length ? ` [${integration.envVars.join(", ")}]` : "";
    const identity = integration.providerKey
      ? `; providerKey=${integration.providerKey}`
      : integration.dossierCapability
        ? "; provider choice unresolved"
        : "";
    parts.push(
      `- **Integration (${integration.status}${identity}):** ${integration.name} — ${integration.reason}${envSuffix}`,
    );
  }
  if (contracts.envVars.length > 0) {
    parts.push("", "- **Environment variables:**");
    parts.push(
      ...contracts.envVars
        .slice(0, 10)
        .map(
          (envVar) => `  - ${envVar.key} — ${envVar.reason}${envVar.required ? " (required)" : ""}`,
        ),
    );
  }
  parts.push(
    "",
    "- **Provider policy:** Implement only the provider identified by the contract. Never substitute a capability default for an explicit or unresolved provider decision. Keep preview-safe fallbacks for missing configuration without claiming the provider is live.",
    "",
  );
  if (unresolvedDecisions.length > 0) {
    parts.push("", "- **Unresolved decisions:**");
    parts.push(...unresolvedDecisions.map((entry) => `  - ${entry.kind}: ${entry.reason}`));
    parts.push(
      "  - Keep provider-dependent F3 work blocked until the contract names a provider; do not guess a default.",
    );
  }
  parts.push("");
  return parts;
}
