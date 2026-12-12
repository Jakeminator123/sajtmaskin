/**
 * Hand-written half of the prompt atlas (`/admin/promptatlas`): what each
 * dynamic section depends on and where it is changed, which steps read the
 * static core, and who decides integrations, hero, fonts and sections.
 *
 * Every source is a file plus a symbol (not a line number) so
 * `prompt-atlas.test.ts` can check that the symbol still lives in the file,
 * and every section the real builder renders must match an entry here.
 * Change the code → the test names the row to update.
 */

export interface SourceRef {
  /** Repo-relative path. */
  file: string;
  /** Text that must occur in the file (function, constant or heading). */
  symbol: string;
}

/** Inputs that can change a section. The page highlights scaffold/variant/look. */
export type Driver =
  | "scaffold"
  | "variant"
  | "look"
  | "brief"
  | "kundens text"
  | "kundens val"
  | "ruttplan"
  | "kapabiliteter"
  | "läge"
  | "fast";

/** Where a section's text can be changed. */
export type EditPlace = "kod" | "config" | "backoffice" | "brief (LLM)" | "kunden";

export interface DynamicSectionEntry {
  id: string;
  /** Matches the block title (`## …` without the hashes). */
  match: RegExp;
  label: string;
  drivers: Driver[];
  editable: EditPlace[];
  note: string;
  source: SourceRef;
  /** No test scenario renders this section; the page says so. Kept honest by the test. */
  untested?: boolean;
}

export const DYNAMIC_SECTIONS: readonly DynamicSectionEntry[] = [
  {
    id: "generation-mode", match: /^generation mode:/i, label: "Generation Mode",
    drivers: ["läge"], editable: ["kod"], note: "Bara vid uppföljning.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderGenerationModeBlock" },
  },
  {
    id: "imported-repo", match: /^imported template project/i, label: "Imported Template Project",
    drivers: ["kundens val"], editable: ["kod"], note: "Bara för importerade repon.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderImportedRepoBlock" },
  },
  {
    id: "custom-instructions", match: /^custom instructions/i, label: "Custom Instructions",
    drivers: ["kundens val"], editable: ["kunden"], note: "Kundens egna instruktioner i byggaren.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderCustomInstructionsBlock" },
  },
  {
    id: "generation-stage", match: /^generation stage:/i, label: "Generation Stage (F2/F3)",
    drivers: ["läge", "kapabiliteter"], editable: ["kod"],
    note: "Designläget (F2) förbjuder riktiga integrationer; F3 öppnar dem.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderF2ContractBlock" },
  },
  {
    id: "build-intent", match: /^build intent:/i, label: "Build Intent",
    drivers: ["kundens val", "läge"], editable: ["kod"], note: "website, app eller template.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderBuildIntentBlock" },
  },
  {
    id: "generation-profile", match: /^generation profile$/i, label: "Generation Profile",
    drivers: ["kundens text", "kundens val", "ruttplan"], editable: ["kod"],
    note: "Kvalitet, ändringsomfång och Byggval, bland annat vald hero (heroChoice).",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderGenerationProfileBlock" },
  },
  {
    id: "file-surface-budget", match: /^file surface budget$/i, label: "File Surface Budget",
    drivers: ["scaffold", "ruttplan", "variant", "läge"], editable: ["kod"],
    note: "Hur många filer modellen får skriva; kampanjens första bygge från mejllänken får ett eget, högre tak, inget mål (campaignFirstBuild). Raderna om variantbyte (variantChangeRequested, variantChangedAfterBrief) saknar egen rubrik och hamnar sist här.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderFileSurfaceBudgetBlock" },
  },
  {
    id: "brief-locked", match: /^brief-locked design values$/i, label: "Brief-Locked Design Values",
    drivers: ["brief", "look", "kundens val"], editable: ["brief (LLM)", "kunden"],
    note: "Färger och typsnitt som är låsta; looken skrivs in här.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderBriefLockedDesignValuesBlock" },
  },
  {
    id: "locked-palette", match: /^locked color palette$/i, label: "Locked Color Palette",
    drivers: ["look", "variant", "kundens val"], editable: ["kod", "kunden"],
    note: "Byggval Färg eller look. Färgläge Auto följer variantens ljusa eller mörka läge.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderLockedColorPaletteBlock" },
  },
  {
    id: "locked-look", match: /^locked look$/i, label: "Locked Look",
    drivers: ["look", "kundens text"], editable: ["kod", "kunden"],
    note: "Radie, stil och typsnittspar. Typsnitt kunden själv nämner vinner.",
    source: { file: "src/lib/builder/design-looks.ts", symbol: "LOOK_DEFINITIONS" },
  },
  {
    id: "variant", match: /^scaffold variant \(this generation\)$/i, label: "Scaffold Variant",
    drivers: ["variant", "kundens text", "look"], editable: ["config", "backoffice"],
    note: "Variantens tokens, motiv, layouts och typsnittsförslag, filtrerade mot kundens text.",
    source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "renderScaffoldVariantBlock" },
  },
  {
    id: "variant-template", match: /^variant template inspiration$/i, label: "Variant Template Inspiration",
    drivers: ["variant"], editable: ["config"], note: "Mallreferens kopplad till varianten.",
    source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "renderVariantTemplateInspirationBlock" },
  },
  {
    id: "design-priority", match: /^design priority$/i, label: "Design Priority",
    drivers: ["fast"], editable: ["kod"], note: "Vilken källa som vinner vid krock: kund, look, brief, variant.",
    source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "renderDesignPriorityBlock" },
  },
  {
    id: "scaffold", match: /^scaffold:\s/i, label: "Scaffold",
    drivers: ["scaffold", "ruttplan", "läge"], editable: ["kod", "backoffice"],
    note: "Scaffoldens filer, i inspirations- eller strukturläge.",
    source: { file: "src/lib/gen/scaffolds/serialize.ts", symbol: "serializeScaffoldForPrompt" },
  },
  {
    id: "scaffold-hints", match: /^scaffold hints$/i, label: "Scaffold Hints",
    drivers: ["scaffold"], editable: ["kod"], note: "Scaffold-manifestets promptHints.",
    source: { file: "src/lib/gen/scaffolds/serialize.ts", symbol: "## Scaffold Hints" },
  },
  {
    id: "scaffold-files", match: /^(current project files|critical scaffold files|scaffold file tree|layout & theme files|import reference)/i,
    label: "Scaffoldens filer och importer",
    drivers: ["scaffold", "läge"], editable: ["kod"],
    note: "Delar av den serialiserade scaffolden; vid uppföljning projektets egna filer.",
    source: { file: "src/lib/gen/scaffolds/serialize.ts", symbol: "## Critical Scaffold Files" },
  },
  {
    id: "scaffold-research", match: /^scaffold research priorities$/i, label: "Scaffold Research Priorities",
    drivers: ["scaffold"], editable: ["kod"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "renderScaffoldResearchBlock" },
  },
  {
    id: "toolkit", match: /^your toolkit$/i, label: "Your Toolkit",
    drivers: ["scaffold", "kapabiliteter"], editable: ["kod"], note: "Komponenter och bibliotek som finns.",
    source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "renderToolkitBlock" },
  },
  {
    id: "dossiers", match: /^(available dossiers|selected dossier instructions|dossier |capability surface ownership|ai sdk version contract)/i,
    label: "Dossierer (valda integrationer)",
    drivers: ["kapabiliteter"], editable: ["config", "backoffice"],
    note: "Bara valda kapabiliteter. Förhandsvisningen väljer inga, eftersom valet kräver tolkningen.",
    source: { file: "src/lib/gen/system-prompt/sections/dossiers.ts", symbol: "renderDossierBlocks" },
  },
  {
    id: "capability-modify", match: /^modify existing capability/i, label: "Modify Existing Capability",
    drivers: ["läge", "kapabiliteter"], editable: ["kod"], note: "Uppföljning som ändrar en befintlig funktion.",
    source: { file: "src/lib/gen/system-prompt/sections/dossiers.ts", symbol: "renderCapabilityModifyHintBlock" },
  },
  {
    id: "route-plan", match: /^route plan$/i, label: "Route Plan",
    drivers: ["ruttplan", "brief", "kundens text", "scaffold"], editable: ["kod"], note: "Vilka sidor som byggs.",
    source: { file: "src/lib/gen/system-prompt/sections/routing-and-tooling.ts", symbol: "renderRoutePlanBlock" },
  },
  {
    id: "existing-routes", match: /^existing route pages/i, label: "Existing Route Pages",
    drivers: ["läge"], editable: ["kod"], note: "Bara vid uppföljning.",
    source: { file: "src/lib/gen/system-prompt/sections/routing-and-tooling.ts", symbol: "renderExistingRoutePagesBlock" },
  },
  {
    id: "scaffold-default-files", match: /^scaffold-default files$/i, label: "Scaffold-default files",
    drivers: ["fast"], editable: ["kod"], note: "Filer modellen inte får skriva.",
    source: { file: "src/lib/gen/system-prompt/build-dynamic-context.ts", symbol: "renderScaffoldProtectedPathsBlock" },
  },
  {
    id: "render-determinism", match: /^render determinism/i, label: "Render determinism",
    drivers: ["fast"], editable: ["kod"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/routing-and-tooling.ts", symbol: "renderHydrationDeterminismBlock" },
  },
  {
    id: "required-imports", match: /^required imports checklist$/i, label: "Required Imports Checklist",
    drivers: ["ruttplan", "kapabiliteter"], editable: ["kod"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/routing-and-tooling.ts", symbol: "renderRequiredImportsChecklistBlock" },
  },
  {
    id: "app-router-contract", match: /^app router module contract$/i, label: "App Router module contract",
    drivers: ["fast"], editable: ["kod"],
    note: "Påminnelsen om Lucide-ikoner (### Lucide icons commonly needed) hamnar i blocket före, eftersom den saknar egen ##-rubrik.",
    source: { file: "src/lib/gen/system-prompt/sections/routing-and-tooling.ts", symbol: "renderAppRouterModuleContractBlock" },
  },
  {
    id: "tier3", match: /^tier-3 integration build plan$/i, label: "Tier-3 Integration Build Plan",
    drivers: ["kapabiliteter", "läge"], editable: ["kod"], note: "Bara i F3 med godkända leverantörer.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderTier3IntegrationBlock" },
  },
  {
    id: "pre-generation-contracts", match: /^pre-generation contracts$/i, label: "Pre-Generation Contracts",
    drivers: ["kapabiliteter", "kundens text", "brief"], editable: ["config", "backoffice"],
    note: "Databas, inloggning och leverantörer; i dag ur providerRules-mönster i manifestet.",
    source: { file: "src/lib/gen/system-prompt/sections/session-contracts.ts", symbol: "renderPreGenerationContractsBlock" },
  },
  {
    id: "brief", match: /^(project context|pages & sections|must have|avoid|ux & ui notes)$/i, label: "Briefens innehåll",
    drivers: ["brief"], editable: ["brief (LLM)"], note: "Projekt, sidor och sektioner, måsten och undvik.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderBriefBlocks" },
  },
  {
    id: "business-facts", match: /^business facts/i, label: "Business Facts",
    drivers: ["kundens val"], editable: ["kunden"], note: "Ägarverifierade öppettider och kontakt.",
    source: { file: "src/lib/gen/system-prompt/sections/business-facts.ts", symbol: "renderBusinessFactsBlock" },
  },
  {
    id: "visual-identity", match: /^visual identity$/i, label: "Visual Identity",
    drivers: ["brief", "look", "kundens val"], editable: ["brief (LLM)", "kunden"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderVisualIdentityBlock" },
  },
  {
    id: "design-references", match: /^design references$/i, label: "Design References",
    drivers: ["kundens val"], editable: ["kunden"], note: "Bifogade bilder och Figma.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderDesignReferencesBlock" },
  },
  {
    id: "guidance", match: /^(domain inference|structure hints|contract & backend hints|interaction & motion|quality bar)$/i,
    label: "Vägledning (bransch, struktur, rörelse, kvalitet)",
    drivers: ["kundens text", "brief"], editable: ["kod"],
    note: "Branschen ur ord eller briefen (matching.domainInference).",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderGuidanceBlocks" },
  },
  {
    id: "imagery", match: /^imagery/i, label: "Imagery (from brief)",
    drivers: ["brief"], editable: ["brief (LLM)"], note: "Bildmotiv och stil; fotot hämtas efter genereringen.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderImageryBlock" },
  },
  {
    id: "media-catalog", match: /^media catalog$/i, label: "Media Catalog",
    drivers: ["kundens val"], editable: ["kunden"], note: "Kundens uppladdade filer.",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderMediaCatalogBlock" },
  },
  {
    id: "ui-recipes", match: /^ui recipes$/i, label: "UI Recipes",
    drivers: ["kapabiliteter"], editable: ["kod"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderUiRecipeGroups" },
  },
  {
    id: "seo", match: /^seo$/i, label: "SEO",
    drivers: ["brief"], editable: ["brief (LLM)"], note: "",
    source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderSeoBlock" },
  },
];

export function findDynamicSection(title: string): DynamicSectionEntry | null {
  return DYNAMIC_SECTIONS.find(({ match }) => match.test(title.trim())) ?? null;
}

/**
 * Rendered in `finalize-prompts.ts` before `buildDynamicContext`; the atlas does
 * not render them (`prompt-atlas.production.test.ts` lists them as intended differences).
 */
export const PRE_BLOCKS: ReadonlyArray<{ label: string; drivers: Driver[]; source: SourceRef }> = [
  { label: "Original customer order", drivers: ["kundens text"], source: { file: "src/lib/gen/orchestrate/finalize-prompts.ts", symbol: "## Original customer order" } },
  { label: "Kundintention (tolkningen)", drivers: ["kundens text", "kapabiliteter"], source: { file: "src/lib/gen/orchestrate/finalize-prompts.ts", symbol: "formatCustomerIntentForPrompt" } },
  { label: "Kontaktorder", drivers: ["kundens text"], source: { file: "src/lib/gen/orchestrate/finalize-prompts.ts", symbol: "formatCustomerContactOrderForPrompt" } },
  { label: "Versionens designplan (hero, sektionsordning, bildbeslut)", drivers: ["brief", "kundens val"], source: { file: "src/lib/gen/orchestrate/finalize-prompts.ts", symbol: "formatVersionDesignPlan" } },
];

export interface CoreReader {
  step: string;
  core: boolean;
  dynamic: boolean;
  own: string;
  source: SourceRef;
}

/** Which model steps receive the static core (prompt-core) and the dynamic context. */
export const CORE_READERS: readonly CoreReader[] = [
  { step: "Kodmodell, första bygget", core: true, dynamic: true, own: "–", source: { file: "src/lib/api/engine/chats/create-chat-stream-post.ts", symbol: "systemPrompt: engineSystemPrompt" } },
  { step: "Kodmodell, uppföljning", core: true, dynamic: true, own: "–", source: { file: "src/lib/api/engine/chats/chat-message-stream/codegen-turn.ts", symbol: "systemPrompt: engineSystemPrompt" } },
  { step: "Eval-körning", core: true, dynamic: true, own: "–", source: { file: "src/lib/gen/eval/runner.ts", symbol: "generationInput.engineSystemPrompt" } },
  { step: "Planläge (planner)", core: false, dynamic: true, own: "buildPlannerSystemPrompt", source: { file: "src/lib/own-engine/session/own-engine-plan-mode.ts", symbol: "buildPlannerSystemPrompt()" } },
  { step: "LLM-fixer och reparationsloop", core: false, dynamic: false, own: "FIXER_SYSTEM_PROMPT", source: { file: "src/lib/gen/autofix/llm-fixer.ts", symbol: "system: FIXER_SYSTEM_PROMPT" } },
  { step: "Verifierare", core: false, dynamic: false, own: "buildVerifierSystemPrompt", source: { file: "src/lib/gen/verify/verifier-pass.ts", symbol: "buildVerifierSystemPrompt(opts.stage)" } },
  { step: "Live-granskning", core: false, dynamic: false, own: "SYSTEM_PROMPT", source: { file: "src/lib/gen/verify/live-review.ts", symbol: "system: SYSTEM_PROMPT" } },
  { step: "Brief (deep brief)", core: false, dynamic: false, own: "egen i site-brief-generation", source: { file: "src/lib/builder/site-brief-generation.ts", symbol: "generateObject" } },
  { step: "Kundtolkning (interpretation)", core: false, dynamic: false, own: "buildCustomerIntentGuidance", source: { file: "src/lib/builder/customer-intent.ts", symbol: "buildCustomerIntentGuidance" } },
  { step: "Snabbredigering (kostnadsfri)", core: false, dynamic: false, own: "inline", source: { file: "src/lib/kostnadsfri/quick-edit.ts", symbol: "system: \"Du redigerar" } },
  { step: "Alina", core: false, dynamic: false, own: "egen + [KAPABILITETSKATALOG]", source: { file: "src/app/api/openclaw/chat/route.ts", symbol: "buildAgentCapabilityCatalogPrompt" } },
];

export type StepKind = "hård" | "tips" | "modell";

export interface ChainStep {
  label: string;
  kind: StepKind;
  source: SourceRef;
}

export interface DecisionChain {
  id: string;
  title: string;
  summary: string;
  steps: ChainStep[];
}

export const DECISION_CHAINS: readonly DecisionChain[] = [
  {
    id: "integrationer",
    title: "Integrationer: vem bestämmer",
    summary:
      "Ett register (dossier-manifesten). I läget keyword (produktion) läggs LLM-tolkning, ordlistor och Alinas katalogval ihop. " +
      "I läget interpretation bestämmer bara den prövade tolkningen och Alinas id ignoreras. Kodmodellen väljer aldrig, den får bara valda dossierer.",
    steps: [
      { label: "Läge per matchningspunkt (keyword, shadow, interpretation)", kind: "hård", source: { file: "config/ai_models/manifest.json", symbol: "\"capabilityDetection\"" } },
      { label: "Registret: alla dossier-manifest blir kundkatalogen", kind: "hård", source: { file: "src/lib/builder/customer-intent-capabilities.ts", symbol: "getCustomerCapabilityCatalog" } },
      { label: "Policy per kapabilitet (när, inte när, R1–R7)", kind: "hård", source: { file: "config/capability-policy.json", symbol: "\"capabilities\"" } },
      { label: "Brief eller kundtolkning väljer kapabiliteter (LLM)", kind: "modell", source: { file: "src/lib/builder/customer-intent.ts", symbol: "buildCustomerIntentGuidance" } },
      { label: "keyword: ordlistan lägger till det LLM:en missade", kind: "hård", source: { file: "src/lib/gen/orchestrate/resolve-base.ts", symbol: "keywordCapabilityCandidates" } },
      { label: "Alina: katalogval i start_build (bara uppföljning, bara keyword)", kind: "modell", source: { file: "src/lib/gen/orchestrate/resolve-base.ts", symbol: "agentCapabilityCandidates" } },
      { label: "interpretation: klick vinner och varje anspråk kräver citat", kind: "hård", source: { file: "src/lib/gen/orchestrate/resolve-base.ts", symbol: "resolveInterpretationSignals" } },
      { label: "Leverantör ur regex-mönster i providerRules", kind: "hård", source: { file: "src/lib/gen/contract/pre-generation-contracts.ts", symbol: "providerRules" } },
      { label: "Kodmodellen får valda dossierer och kontrakt", kind: "tips", source: { file: "src/lib/gen/system-prompt/sections/dossiers.ts", symbol: "## Selected Dossier Instructions" } },
    ],
  },
  {
    id: "hero",
    title: "Herobild",
    summary:
      "Scaffolden har ingen herobild. Variant, brief och designplan ger tips, kodmodellen väljer layouten och bildfasen efter genereringen väljer fotot. " +
      "Bara heroChoice (image eller video med placering och URL) är hårt; i dag sätts den bara av demon.",
    steps: [
      { label: "Brief: imagery och kompositioner (bildledd, typledd, innehållsledd)", kind: "tips", source: { file: "src/lib/builder/design-plan.ts", symbol: "image-led" } },
      { label: "Variantval: ord, embedding, briefens stil, bransch eller hash", kind: "hård", source: { file: "src/lib/gen/scaffold-variants/matcher.ts", symbol: "sessionSeed" } },
      { label: "Fotocues tas bort om kunden inte vill ha bild", kind: "hård", source: { file: "src/lib/gen/system-prompt/init-variant.ts", symbol: "projectInitVariant" } },
      { label: "Designplan: imageExcluded, riktning, öppningsbild", kind: "hård", source: { file: "src/lib/gen/build-spec/design-plan.ts", symbol: "imageExcluded" } },
      { label: "heroChoice: none, image eller video, före eller efter rubriken", kind: "hård", source: { file: "src/lib/builder/init-build-choices.ts", symbol: "initHeroChoiceSchema" } },
      { label: "prompt-core: modellen väljer heroplacering där briefen lämnar öppet", kind: "tips", source: { file: "config/prompt-core/03-visual-design.md", symbol: "decide hero placement" } },
      { label: "Kodmodellen skriver layouten och /placeholder.svg?role=hero", kind: "modell", source: { file: "config/prompt-core/04-coding-direction.md", symbol: "role=hero" } },
      { label: "Bildfasen: Unsplash, kundens URL eller reservbild", kind: "hård", source: { file: "src/lib/gen/stream/finalize-version/image-phase.ts", symbol: "materializeImages" } },
      { label: "Autofix och verifierare håller vald hero på plats", kind: "hård", source: { file: "src/lib/gen/autofix/rules/selected-hero-placement.ts", symbol: "export function repairSelectedHeroPlacement" } },
    ],
  },
  {
    id: "typsnitt",
    title: "Typsnitt",
    summary:
      "Kundens egna typsnitt vinner över looken, som vinner över varianten. Utan look är variantens första typsnittspar ett tips i prompten, " +
      "men autofix gör det till ett hårt byte om kodmodellen lämnat scaffoldens Inter orörd.",
    steps: [
      { label: "Look i Byggval: fast typsnittspar", kind: "hård", source: { file: "src/lib/builder/design-looks.ts", symbol: "LOOK_DEFINITIONS" } },
      { label: "Variantens fontPairings blir förslag i prompten", kind: "tips", source: { file: "src/lib/gen/system-prompt/sections/scaffold-stack.ts", symbol: "fontPairings" } },
      { label: "Kundens egna typsnitt vinner över looken", kind: "hård", source: { file: "src/lib/gen/system-prompt/init-variant.ts", symbol: "customerDirectedTypography" } },
      { label: "Locked Look ersätter variantens typsnitt", kind: "tips", source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "renderLockedLookBlock" } },
      { label: "Kodmodellen skriver layout.tsx med next/font", kind: "modell", source: { file: "src/lib/gen/scaffolds/landing-page/files/app/layout.tsx", symbol: "Inter" } },
      { label: "Autofix byter scaffoldens Inter om modellen inte rört den: mot lookens par, eller utan look mot variantens första fontPairings. Inte om kunden själv nämnt typsnitt", kind: "hård", source: { file: "src/lib/gen/autofix/rules/font-import-fixer.ts", symbol: "fontPairings?.[0]" } },
    ],
  },
  {
    id: "sektioner",
    title: "Sektioner och sidor",
    summary: "Ruttplanen bestämmer sidorna hårt. Sektionerna och deras ordning är tips från brief, designplan och variant; kodmodellen bestämmer.",
    steps: [
      { label: "Ruttplan: vilka sidor", kind: "hård", source: { file: "src/lib/gen/route-plan/route-plan-builder.ts", symbol: "export function buildRoutePlan" } },
      { label: "Brief: pages[].sections", kind: "tips", source: { file: "src/lib/gen/system-prompt/sections/brief-visual-media.ts", symbol: "## Pages & Sections" } },
      { label: "Designplan: sektionsordning och bortval", kind: "hård", source: { file: "src/lib/gen/build-spec/design-plan.ts", symbol: "sectionOrder" } },
      { label: "Scaffoldläge: inspiration binder inte sektionsordningen", kind: "tips", source: { file: "src/lib/gen/scaffolds/serialize.ts", symbol: "inspirational mode" } },
      { label: "Variantens layouts; obeställda prisrutor och omdömen tas bort", kind: "tips", source: { file: "src/lib/gen/system-prompt/init-variant.ts", symbol: "projectInitVariant" } },
      { label: "Kodmodellen väljer sektioner och ordning", kind: "modell", source: { file: "config/prompt-core/03-visual-design.md", symbol: "section rhythm" } },
    ],
  },
];

export interface PromptAtlasExample {
  id: string;
  label: string;
  prompt: string;
  brief: Record<string, unknown>;
}

/** Fixed order and brief, so only scaffold, variant and look change the preview. */
export const PROMPT_ATLAS_EXAMPLES: readonly PromptAtlasExample[] = [
  {
    id: "frisor",
    label: "Frisörsalong i Malmö (med bilder)",
    prompt: "Bygg en hemsida för Salong Lina, en frisörsalong i Malmö. Visa tjänster och priser, några bilder från salongen och ett kontaktformulär.",
    brief: {
      projectTitle: "Salong Lina",
      brandName: "Salong Lina",
      oneSentencePitch: "Personlig frisörsalong i centrala Malmö.",
      targetAudience: "Vuxna i Malmö som vill ha en lugn salong",
      primaryCallToAction: "Kontakta oss",
      toneAndVoice: ["varm", "personlig"],
      // «ljust trä» is a design motif, so production picks a template for
      // this example. Photo subjects below never do (#2194).
      visualDirection: { styleKeywords: ["ljus", "naturlig", "ljust trä"] },
      pages: [{
        name: "Start", path: "/", purpose: "Presentera salongen",
        sections: [
          { type: "hero", heading: "Välkommen till Salong Lina" },
          { type: "services", heading: "Tjänster och priser" },
          { type: "gallery", heading: "Från salongen" },
          { type: "contact", heading: "Kontakt" },
        ],
      }],
      imagery: { suggestedSubjects: ["frisörsalong interiör", "klippning"], styleNotes: ["naturligt ljus"] },
      mustHave: ["Prislista", "Kontaktformulär"],
      seo: { metaDescription: "Frisörsalong i centrala Malmö." },
    },
  },
  {
    id: "konsult",
    label: "Redovisningsbyrå (utan bilder)",
    prompt: "Bygg en enkel sajt för Nord Redovisning, en redovisningsbyrå i Umeå. Inga bilder. Sidor: start, tjänster och kontakt.",
    brief: {
      projectTitle: "Nord Redovisning",
      brandName: "Nord Redovisning",
      oneSentencePitch: "Redovisning och bokslut för småföretag i Umeå.",
      primaryCallToAction: "Boka ett samtal",
      toneAndVoice: ["saklig", "trygg"],
      pages: [
        { name: "Start", path: "/", sections: [{ type: "hero", heading: "Ordning på ekonomin" }, { type: "cta", heading: "Boka ett samtal" }] },
        { name: "Tjänster", path: "/tjanster", sections: [{ type: "services", heading: "Våra tjänster" }] },
        { name: "Kontakt", path: "/kontakt", sections: [{ type: "contact", heading: "Kontakt" }] },
      ],
      avoid: ["Stockfoton"],
    },
  },
];
