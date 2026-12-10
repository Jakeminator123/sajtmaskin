/**
 * The control map behind `/admin/atlas` («Styrkartan»): every surface that
 * instructs or shapes the customers' sites, with what may be changed and why.
 *
 * Rows come from the inventory of 2026-12-10 (113 rows in 14 areas). Every
 * source is a file plus a symbol, like `prompt-atlas-registry.ts`, so
 * `control-map.test.ts` fails when code moves and names the row to update.
 * The counts per kind are pinned in that test: moving a row between kinds
 * must be a deliberate change.
 *
 * Nothing here is written anywhere. Editable rows get a copyable change order
 * for an agent (`change-order.ts`); the edit itself is a PR. On an editable
 * row, `sources` are the only places the order says to change; loaders,
 * schemas and rules owned by a locked row go in `context`, which the order
 * lists as read-only, and a rule written inside a target goes in `mustKeep`,
 * on top of the ground rule every order opens with. When a target is one file
 * among several of the same kind (one variant, theme or scaffold), `siblings`
 * names the others. `control-map.test.ts` holds that no change target or
 * sibling is a locked row's source, that a JSON key target is read by the code
 * that loads that file, and that same-kind files are reached through `siblings`.
 */

import type { SourceRef } from "./prompt-atlas-registry";

export type { SourceRef };

/**
 * - `reglage-senare`: changed through an agent today; a candidate for a stored
 *   setting with a reset button in a later stage.
 * - `pr`: always changed through an agent and a PR (prose to a model, or a file
 *   that also holds locked text).
 * - `låst`: shown with its reason, never offered for change here.
 * - `visa`: shown only; derived per build, the customer's own input, or logic.
 */
export type ControlKind = "reglage-senare" | "pr" | "låst" | "visa";

export const EDITABLE_KINDS: ReadonlySet<ControlKind> = new Set(["reglage-senare", "pr"]);

export function isEditable(row: Pick<ControlRow, "kind">): boolean {
  return EDITABLE_KINDS.has(row.kind);
}

export const CONTROL_KIND_LABEL: Record<ControlKind, string> = {
  "reglage-senare": "Ändringsbar · knapp senare",
  pr: "Ändringsbar · via agent",
  låst: "Låst",
  visa: "Bara visning",
};

export type ControlAreaId = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N";

export const CONTROL_AREAS: Record<ControlAreaId, string> = {
  A: "Kodmodellens fasta regler (prompt-core)",
  B: "Kodmodellens del per bygge",
  C: "Tolkning och avsikt",
  D: "Scaffolds (sajtens grund)",
  E: "Varianter",
  F: "Looks, färger och typsnitt",
  G: "Byggblock",
  H: "Briefen (steget före koden)",
  I: "Kvalitet och reparation",
  J: "Modellval och nivåer",
  K: "Bilder",
  L: "Kostnadsfria vägen (utkast och Alinas frågor)",
  M: "Alina i buildern",
  N: "Övrigt",
};

/** Admin views that show more about a row. Only pages that exist on `preview`. */
export const CONTROL_VIEWS = {
  promptatlas: { href: "/admin/promptatlas", label: "Promptatlas" },
  byggblock: { href: "/admin/byggblock", label: "Byggblock" },
  grundval: { href: "/admin/grundval", label: "Byggets grundval" },
} as const;

export type ControlViewId = keyof typeof CONTROL_VIEWS;

export type Risk = 1 | 2 | 3 | 4 | 5;

/** Text inside one of an editable row's targets that carries a rule, so every change keeps it. */
export interface KeepRef {
  file: string;
  /** The exact text, as it stands in the file. */
  text: string;
  /** What the text protects, for the page and the order. */
  why: string;
}

/** An environment variable that outranks a default, with what it decides where it is set. */
export interface EnvKeyRef {
  key: string;
  /** What the variable reaches and what it does not, so «set» is not read as «decides everything». */
  scope: string;
}

/** The same kind of file as an example target, for a wish about another variant, theme or scaffold. */
export interface SiblingFiles {
  /** Repo path where `*` stands for one path segment or part of one. */
  pattern: string;
  /** What the files are, in the plural: «varianter», «teman», «scaffolds». */
  noun: string;
  /** One sentence on how the agent picks the right file. */
  choose: string;
}

export interface ControlRow {
  /** Inventory id (A1–N4). */
  id: string;
  area: ControlAreaId;
  /** Short Swedish label for an owner who is not a programmer. */
  label: string;
  /** Where the row lives. On an editable row: the only places its change order says to change. */
  sources: readonly SourceRef[];
  /** Read for context, never changed by the row's order: loaders, schemas, rules owned by a locked row. */
  context?: readonly SourceRef[];
  /** Same-kind files a wish may concern instead of the example in `sources`. Never a locked row's source. */
  siblings?: SiblingFiles;
  /**
   * Rules written inside the targets: the order says they stay. Each file is
   * one of `sources`. The explicit list on top of the order's ground rule,
   * which covers protective rules the list does not name.
   */
  mustKeep?: readonly KeepRef[];
  /**
   * Environment variables that outrank the default in `sources`, as the code
   * that reads them names them. A PR changes only that default; where a
   * variable is set, it wins and is changed in Vercel.
   */
  envKeys?: readonly EnvKeyRef[];
  kind: ControlKind;
  /** Why the row has its kind, with its limits. Required for every row; shown on the page and in the order. */
  reason: string;
  /** 1–5 if it is changed wrongly (estimate). */
  risk: Risk;
  /** What goes wrong at that risk, when the inventory gave an example. */
  riskNote?: string;
  /** Test files that touch the row. Optional: filled only where a test exists. */
  guards?: readonly string[];
  /** The value only applies in local development, never on staging or production. */
  localOnly?: boolean;
  /** Shown in the change order: prose elsewhere names the same thing. */
  proseWarning?: string;
  view?: ControlViewId;
}

const s = (file: string, symbol: string): SourceRef => ({ file, symbol });

const CORE = "config/prompt-core";
const VISUAL = `${CORE}/03-visual-design.md`;
const CODING = `${CORE}/04-coding-direction.md`;
const SECTIONS = "src/lib/gen/system-prompt/sections";
const MANIFEST = "config/ai_models/manifest.json";
const KF = "src/lib/kostnadsfri";
const WIZARD = `${KF}/index.ts`;

/** L1 and L3: the draft's image note, above the templates both rows change. */
const STOCK_NOT_PREMISES: KeepRef = {
  file: `${KF}/quick-site.ts`,
  text: "Other images are illustrative stock, not premises.",
  why: "Lagerbilder ges inte ut för att vara företagets lokaler.",
};

const VARIANT_PROSE_WARNING =
  "Variantens prosa (beskrivning, motiv, promptHints) namnger på flera ställen egna typsnitt och färger. " +
  "Byts bara färgtokens eller typsnittspar får prompten två motstridiga besked: ändra prosan i samma PR. " +
  "Ändras nyckelord, beskrivning, motiv eller promptHints måste variantens embeddings byggas om; " +
  "integritetstestet hoppar då över i stället för att bli rött om indexet saknas.";

const MODEL_LOCK_REASON =
  "Risk 4: ett modell-id utan nyckel eller kvot i miljön stoppar alla byggen på nivån. Ändras med ett kostnadsbeslut, inte med en order härifrån.";

const INTENT = "src/lib/gen/intent-guidance.ts";
const GUIDANCE = "src/lib/gen/guidance-resolvers.ts";
const AI_IMAGE = "src/lib/gen/post-process/ai-opening-image.ts";
const BRIEF = "src/lib/builder/site-brief-generation.ts";
const TIPS = "src/app/api/openclaw/tips/route.ts";
const LANDING_MANIFEST = "src/lib/gen/scaffolds/landing-page/manifest.ts";

/** J1: a tier's own build model, which phases that follow the tier use. */
const tierModelEnv = (tier: string, key: string): EnvKeyRef => ({
  key,
  scope: `Nivån ${tier}s egen kodmodell, för de steg som phaseRouting låter följa nivåns modell. Inte steg med egen modell (J2) och inte briefen.`,
});

export const CONTROL_MAP: readonly ControlRow[] = [
  // A. prompt-core
  { id: "A1", area: "A", label: "Teknisk stack, utdataformat och ikonregler", kind: "låst", risk: 5, view: "promptatlas",
    reason: "Kontrakt med parsern som läser kodmodellens filer.", riskNote: "Fel utdataformat: filerna går inte att läsa och alla byggen faller.",
    sources: [s(`${CORE}/00-core-contract.md`, "## Output Format"), s(`${CORE}/00-core-contract.md`, "## Icons")] },
  { id: "A2", area: "A", label: "Tillgänglighet, beteenderegler, importregler och «Intent Fidelity»", kind: "låst", risk: 4, view: "promptatlas",
    reason: "Kontrakt med autofix och kompilatorn.", riskNote: "Lösare importregler ger kompileringsfel.",
    sources: [s(`${CORE}/01-behavioral-contract.md`, "## Import Rules"), s(`${CORE}/01-behavioral-contract.md`, "## Intent Fidelity")] },
  { id: "A3", area: "A", label: "Regler för shadcn/Radix, typimporter och tomma moduler", kind: "låst", risk: 4, view: "promptatlas",
    reason: "Kontrakt med komponentbiblioteket.", riskNote: "Fel komponent-API: förhandsvisningen faller.",
    sources: [s(`${CORE}/02-component-contract.md`, "## shadcn/ui Components")] },
  { id: "A4", area: "A", label: "Visuell kvalitet: färgsystem, komposition, typografi, diagram", kind: "pr", risk: 3, view: "promptatlas",
    reason: "Ren designsmak. Når alla byggen, så pröva med utkast och eval.", riskNote: "En regel som «alltid mörkt» slår igenom på alla sajter.",
    sources: [
      s(VISUAL, "## Visual Design Quality"), s(VISUAL, "## Color System"), s(VISUAL, "## Composition & Polish"),
      s(VISUAL, "## Typography & Spacing"), s(VISUAL, "## Charts"),
    ],
    mustKeep: [
      { file: VISUAL, text: "Button and badge text must reach WCAG AA, 4.5:1", why: "Läsbara knappar och märken; autofixen kontrollerar samma gräns (I8)." },
      { file: VISUAL, text: "ensure AA contrast against the underlying background", why: "Text över bilder ska gå att läsa." },
      { file: VISUAL, text: "preserve the existing contrast and motion-safety requirements", why: "Kontrast och rörelsehänsyn får inte ge vika för utseendet." },
      { file: VISUAL, text: "Visual freedom does not override route, scaffold, capability, accessibility or output contracts.", why: "Designfriheten går inte före kontrakten." },
      { file: VISUAL, text: "A local edit or generic polish request is not permission for a site-wide redesign.", why: "En liten ändring gör inte om hela sajten." },
      { file: VISUAL, text: "Use Recharts, the one chart library in the baseline", why: "Inget extra diagrampaket." },
      { file: VISUAL, text: "identify them visibly as demo data", why: "Exempelvärden i diagram märks som demo." },
    ],
    guards: ["src/lib/gen/static-core-visual-design.test.ts"] },
  { id: "A5a", area: "A", label: "Standardröst och tonanpassning i texterna", kind: "pr", risk: 3, view: "promptatlas",
    reason: "Innehåll, inte kontrakt. Samma fil som den låsta A5b, därför alltid via agent.", riskNote: "Fel ton på all text.",
    sources: [s(CODING, "## Default Voice"), s(CODING, "## Tone Adaptation")],
    mustKeep: [
      { file: CODING, text: "Omit excluded sections and unsupported marketing claims.", why: "Inga bortvalda delar och inga ogrundade påståenden." },
      { file: CODING, text: "label example opening hours, addresses, phone numbers, e-mails, prices and reviews visibly next to the value", why: "Exempeluppgifter märks synligt som exempel." },
      { file: CODING, text: "Never present an invented review, reviewer, phone number or address as real.", why: "Inga påhittade omdömen eller kontaktuppgifter som ser riktiga ut." },
      { file: CODING, text: "Keep an existing example label until the user gives the real value.", why: "Exempelmärkningen försvinner först när kunden ger det riktiga värdet." },
      { file: CODING, text: "leave out the ones it does not list", why: "Företagsfakta visas exakt som kunden angav dem, inget fylls på." },
    ],
    guards: ["src/lib/gen/static-core-visual-design.test.ts"] },
  { id: "A5b", area: "A", label: "Mediaregler (/placeholder.svg?role=hero) och återkommande fallgropar", kind: "låst", risk: 4, view: "promptatlas",
    reason: "Kontrakt med bildfasen.", riskNote: "Bildfasen hittar inte platshållarna: inga foton.",
    sources: [s(CODING, "## Media Assets"), s(CODING, "## Recurring Pitfalls")] },
  { id: "A6", area: "A", label: "Vilka promptfragment som skickas och i vilken ordning", kind: "låst", risk: 4, view: "promptatlas",
    reason: "Styr hela kodmodellens fasta del.", riskNote: "Ett fragment faller bort utan varning.",
    sources: [s("config/codegen-core-manifest.json", "\"fragments\"")] },
  { id: "A7", area: "A", label: "Sammanfogning av fast och dynamisk del, cachedelning", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Mekanik.", riskNote: "Cachen bryts och anropen blir dyrare.",
    sources: [s("src/lib/gen/system-prompt/compose.ts", "SYSTEM_PROMPT_SEPARATOR")] },

  // B. Dynamic context per build
  { id: "B1", area: "B", label: "Förblock: kundens ordalydelse, tolkning, kontaktorder, versionens designplan", kind: "visa", risk: 4, view: "promptatlas",
    reason: "Härleds per bygge.", riskNote: "Kundens ord vinner inte längre.",
    sources: [s("src/lib/gen/orchestrate/finalize-prompts.ts", "## Original customer order"), s("src/lib/gen/orchestrate/finalize-prompts.ts", "formatVersionDesignPlan")] },
  { id: "B2", area: "B", label: "Byggavsikt: regler för hemsida, app och mall", kind: "pr", risk: 3, view: "promptatlas",
    reason: "Korta regellistor per byggavsikt. Avsikternas id (template, website, app) byts inte.", riskNote: "En app får marknadssidor.",
    sources: [s(INTENT, "BUILD_INTENT_GUIDANCE")],
    context: [s(`${SECTIONS}/session-contracts.ts`, "renderBuildIntentBlock")],
    mustKeep: [
      { file: INTENT, text: "1-2 pages maximum", why: "Tak: en mall har en eller två sidor." },
      { file: INTENT, text: "Show any database or login need as preview UI over local data", why: "Ingen riktig databas eller inloggning i designläget (B3)." },
      { file: INTENT, text: "Avoid heavy app logic, databases, or authentication unless explicitly requested.", why: "Ingen databas eller inloggning som kunden inte bett om." },
      { file: INTENT, text: "Show customer endorsements and results only when supplied or verified", why: "Inga påhittade omdömen eller resultat." },
      { file: INTENT, text: "Keep data flow in the browser for this Design preview", why: "Inga API-rutter eller leverantörers SDK:er i designläget (B3)." },
    ] },
  { id: "B3", area: "B", label: "Designlägets kontrakt: inga riktiga integrationer före integrationsfasen", kind: "låst", risk: 5, view: "promptatlas",
    reason: "Säkerhet och kostnad.", riskNote: "SDK-importer i designläget blockerar förhandsvisningen.",
    sources: [s(`${SECTIONS}/session-contracts.ts`, "renderF2ContractBlock"), s(`${SECTIONS}/session-contracts.ts`, "renderF2MutedCapabilitiesLines")] },
  { id: "B4", area: "B", label: "Byggprofil och filbudget (antal filer, vald hero)", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Härleds per bygge.",
    sources: [s(`${SECTIONS}/session-contracts.ts`, "renderGenerationProfileBlock"), s(`${SECTIONS}/session-contracts.ts`, "renderFileSurfaceBudgetBlock")] },
  { id: "B5", area: "B", label: "Designprioritet: kunden före look, brief och variant", kind: "låst", risk: 3, view: "promptatlas",
    reason: "Kundens ord ska alltid vinna.", riskNote: "Varianten kör över kundens färg.",
    sources: [s(`${SECTIONS}/scaffold-stack.ts`, "renderDesignPriorityBlock")] },
  { id: "B6", area: "B", label: "Verktygslåda och UI-recept (komponenter som finns)", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Speglar komponentbiblioteket.",
    sources: [s(`${SECTIONS}/scaffold-stack.ts`, "renderToolkitBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderUiRecipeGroups"), s("src/lib/gen/data/shadcn-ui-recipes.ts", "loadRecipeCatalog")] },
  { id: "B7a", area: "B", label: "Ruttplan: vilka sidor som byggs, svenska som standard", kind: "visa", risk: 4, view: "grundval",
    reason: "Logik som slår ihop prompt, brief och scaffold.", riskNote: "Fel sidor eller fel språk.",
    sources: [s("src/lib/gen/route-plan/route-plan-builder.ts", "export function buildRoutePlan"), s(`${SECTIONS}/routing-and-tooling.ts`, "renderRoutePlanBlock")] },
  { id: "B7b", area: "B", label: "Sidtak per generering och första byggets sidantal", kind: "reglage-senare", risk: 3,
    reason: "Två tal, lätta att återställa. Taket gäller varje runda. Första byggets standard (en sida) gäller hemsidor när kunden varken valt antal eller bett om sidor med egna ord; övriga planerade sidor, och på mejllänken kundens valda delar, sparas som förslag. Alinas plan på kampanjsidan läser första byggets standard, inte taket. Appar, följdbyggen och sajtanalyser följer bara taket. Det hårda taket i ruttplanen är en egen gräns.", riskNote: "Fler sidor ger längre och dyrare byggen.",
    sources: [s("src/lib/gen/route-plan/page-ceiling.ts", "MAX_ROUTES_PER_GENERATION"), s("src/lib/gen/route-plan/page-ceiling.ts", "DEFAULT_FIRST_BUILD_PAGE_COUNT")],
    context: [s("src/lib/gen/route-plan/route-plan-builder.ts", "ABSOLUTE_MAX_ROUTES_PER_GENERATION"), s(`${KF}/alina-plan.ts`, "ALINA_PLAN_PAGE_LIMIT")] },
  { id: "B8", area: "B", label: "Tekniska kontrakt: skyddade filer, hydrering, App Router, importlista, Lucide", kind: "låst", risk: 5, view: "promptatlas",
    reason: "Kontrakt med kompilatorn och förhandsvisningen.", riskNote: "Kompilerings- och hydreringsfel.",
    sources: [s("src/lib/gen/system-prompt/build-dynamic-context.ts", "renderScaffoldProtectedPathsBlock"), s(`${SECTIONS}/routing-and-tooling.ts`, "renderHydrationDeterminismBlock"), s(`${SECTIONS}/routing-and-tooling.ts`, "renderAppRouterModuleContractBlock"), s(`${SECTIONS}/routing-and-tooling.ts`, "renderRequiredImportsChecklistBlock")] },
  { id: "B9", area: "B", label: "Vägledning: bransch, struktur, rörelse, kvalitetsnivå, säsongsfärger", kind: "pr", risk: 3, view: "promptatlas",
    reason: "Texterna i guidance-resolvers.ts är innehåll. Urvalet mellan briefens värden och ordlistorna (resolveGuidanceBlocks), kontraktsraderna mot betalning och databas och branschernas id (DOMAIN_PROFILES) rörs inte. Kundens bortval stryker hela meningar som föreslår kontaktformulär, bokning eller butik, så sådana förslag står i egna meningar. Fältet briefHint i config/domain-rules.json läses inte av någon kod.", riskNote: "En frisör får restaurangsidor.",
    proseWarning: "Två meningar står på två ställen. «Go bold: …» finns i både resolveQualityBarGuidance och resolveQualityBarFromBrief. «Use a subject-led palette …» finns i resolveSeasonalPaletteGuidance och i briefens säsongsgren i resolveGuidanceBlocks: ändra den meningen likadant där, men inte logiken runt den.",
    sources: [s(GUIDANCE, "buildDomainStructureHints"), s(GUIDANCE, "MOTION_GUIDANCE"), s(GUIDANCE, "resolveMotionGuidance"), s(GUIDANCE, "QUALITY_BAR_GUIDANCE"), s(GUIDANCE, "CLEAN_QUALITY_GUIDANCE"), s(GUIDANCE, "resolveQualityBarGuidance"), s(GUIDANCE, "resolveQualityBarFromBrief"), s(GUIDANCE, "resolveSeasonalPaletteGuidance")],
    context: [s(GUIDANCE, "resolveGuidanceBlocks"), s(GUIDANCE, "buildDomainContractHints"), s(`${SECTIONS}/brief-visual-media.ts`, "renderGuidanceBlocks"), s("src/lib/builder/domain-inference.ts", "DOMAIN_PROFILES")],
    mustKeep: [
      { file: GUIDANCE, text: "only when confirmed.", why: "Inga påhittade kontaktuppgifter, priser eller öppettider; testet kräver meningen per bransch." },
      { file: GUIDANCE, text: "Do not introduce cart, checkout, product catalog, inventory, or payment-provider flows unless the user explicitly asks for online ordering.", why: "Ingen kassa och ingen betalleverantör som kunden inte bett om." },
      { file: GUIDANCE, text: "Honor the brief's content limit.", why: "Tak: briefens omfång gäller." },
      { file: GUIDANCE, text: "Include only sections supported by the order.", why: "Inga delar som beställningen inte bär." },
      { file: GUIDANCE, text: "only for a confirmed phone number", why: "Inga ring- eller mejllänkar till påhittade nummer och adresser." },
      { file: GUIDANCE, text: "Mention ROT/RUT deduction only when requested.", why: "Inga skatteavdrag som kunden inte nämnt." },
      { file: GUIDANCE, text: "Create clearly labelled sample stories only when the customer requests examples or a demo.", why: "Påhittade artiklar bara på begäran, och då märkta." },
      { file: GUIDANCE, text: "only when the order has images", why: "Foton föreslås bara när beställningen har bilder." },
      { file: GUIDANCE, text: "prefers-reduced-motion", why: "Sajten ska fungera utan animation." },
    ],
    guards: ["src/lib/gen/guidance-resolvers.test.ts"] },
  { id: "B10", area: "B", label: "Briefens innehåll i prompten (sidor, måsten, undvik, identitet, bilder, SEO)", kind: "visa", risk: 2, view: "promptatlas",
    reason: "Skrivs av briefen per bygge.",
    sources: [s(`${SECTIONS}/brief-visual-media.ts`, "renderBriefBlocks"), s(`${SECTIONS}/brief-visual-media.ts`, "renderImageryBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderSeoBlock")] },
  { id: "B11", area: "B", label: "Låsta färger, look och briefvärden i prompten", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Värdena kommer från looks och färgteman (F1–F3).",
    sources: [s(`${SECTIONS}/brief-visual-media.ts`, "renderBriefLockedDesignValuesBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderLockedColorPaletteBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderLockedLookBlock")] },
  { id: "B12", area: "B", label: "«Recurring failures on this site»", kind: "visa", risk: 2, localOnly: true,
    reason: "Bara i lokal utveckling.",
    sources: [s("src/lib/gen/system-prompt/recurring-failures.ts", "renderRecurringFailuresBlockLines"), s("src/lib/config.ts", "recurringPatternsInMainPrompt")] },
  { id: "B13", area: "B", label: "«Lessons from similar past builds» ur fel-loggen", kind: "visa", risk: 3,
    reason: "Skrivs automatiskt ur loggarna (tabellen error_log_events).", riskNote: "En dålig lärdom upprepas.",
    sources: [s("src/lib/gen/rag/error-log-retriever.ts", "### Lessons from similar past builds"), s("src/lib/config.ts", "useErrorLogRag")] },
  { id: "B14", area: "B", label: "Kontextbudget per läge och sektionernas prioritet", kind: "låst", risk: 4, view: "promptatlas",
    reason: "Styr vilka sektioner som får plats i prompten.", riskNote: "Sektioner faller bort utan varning.",
    sources: [s("src/lib/gen/build-spec/token-budgets.ts", "BASE_TOKEN_BUDGETS"), s("src/lib/gen/system-prompt/budget.ts", "resolveContextBlockPriority")] },
  { id: "B15", area: "B", label: "Standardtext i «Custom Instructions»", kind: "visa", risk: 2, view: "promptatlas",
    reason: "Kundens eget fält.",
    sources: [s("src/lib/builder/defaults.ts", "CORE_CUSTOM_INSTRUCTIONS"), s(`${SECTIONS}/session-contracts.ts`, "renderCustomInstructionsBlock")] },

  // C. Interpretation and intent
  { id: "C1", area: "C", label: "Kundtolkningens regler (customerIntent)", kind: "låst", risk: 4,
    reason: "Prövas av replay-fixtures och eval.", riskNote: "Fel funktioner byggs.",
    sources: [s("src/lib/builder/customer-intent.ts", "buildCustomerIntentGuidance")] },
  { id: "C2", area: "C", label: "Projektregler R1–R7 och policy per kapabilitet", kind: "låst", risk: 4,
    reason: "Risk 4: reglerna styr vilka funktioner som byggs på alla sajter. Pröva med eval före en ändring.", riskNote: "En ändrad R1 ger kontaktformulär överallt.",
    sources: [s("config/capability-policy.json", "\"projectRules\"")],
    guards: ["src/lib/builder/capability-policy.test.ts"] },
  { id: "C3", area: "C", label: "Matchningsläge per punkt (keyword, embedding, shadow, interpretation)", kind: "låst", risk: 4,
    reason: "Byts enligt plan, inte styckvis.", riskNote: "Byte före planen ger andra val.",
    sources: [s(MANIFEST, "\"matching\""), s("src/lib/ai-models/load-manifest.ts", "SAJTMASKIN_MATCH_")] },
  { id: "C4", area: "C", label: "Ordlistor och prompt-heuristik", kind: "visa", risk: 3,
    reason: "Ska bort enligt plan (PR-11).",
    sources: [s("config/prompt-heuristic-tokens.json", "\"requirements\""), s("src/lib/gen/orchestrate/resolve-base.ts", "keywordCapabilityCandidates")] },
  { id: "C5", area: "C", label: "Prompt-assist: rättar kundens utkast", kind: "visa", risk: 2,
    reason: "Logik runt ett modellanrop.",
    sources: [s("src/lib/builder/prompt-assist-pre-send.ts", "buildPromptAssistMessages")] },
  { id: "C6", area: "C", label: "Uppföljning: ändringsomfång och avsikt", kind: "visa", risk: 4,
    reason: "Mönster och klassificerare.", riskNote: "En liten ändring blir en omdesign.",
    sources: [s("src/lib/gen/build-spec/prompt-patterns.ts", "REDESIGN_PATTERNS"), s("src/lib/gen/build-spec/policy-inference.ts", "inferChangeScope"), s(MANIFEST, "\"match_classifier\"")] },
  { id: "C7", area: "C", label: "Sajtanalysens överlämning till bygget", kind: "visa", risk: 3,
    reason: "Härleds ur analysen.",
    sources: [s("src/lib/builder/audit-handoff.ts", "buildAuditCodegenPrompt"), s("src/lib/audit-prompts.ts", "AUDIT_SYSTEM_PROMPT")] },
  { id: "C8", area: "C", label: "Wizardens prompt och sidor per bransch", kind: "pr", risk: 3,
    reason: "Listor med sidnamn och promptens text. Spärren mot blandade branscher, som anropas i samma funktion, rörs inte.", riskNote: "Fel sidor för en bransch.",
    sources: [s(WIZARD, "INDUSTRY_PAGES"), s(WIZARD, "buildPromptFromWizardData")],
    context: [s(`${KF}/industry-conflict.ts`, "assertNoHospitalityGamingConflict")],
    mustKeep: [
      { file: WIZARD, text: "registerdata når aldrig den här funktionen", why: "Personuppgifter: profilen, chattranskript och rå registerdata når aldrig prompten, bara wizardens svar och bekräftade följdsvar." },
      { file: WIZARD, text: "assertNoHospitalityGamingConflict(industryId", why: "Spärren mot blandade branscher (L13) anropas här." },
      { file: WIZARD, text: "Follow the page count supplied separately as a strict constraint.", why: "Tak: sidantalet ägs av ruttplanen, sidlistan här är bara prioriteringar." },
      { file: WIZARD, text: "Sidantalet finns medvetet inte i prompt-API:t eller prompttexten", why: "Prompten får inte bli en andra sanning om antalet sidor." },
    ],
    guards: [`${KF}/index.test.ts`] },

  // D. Scaffolds
  { id: "D1", area: "D", label: "Val av scaffold: ordbanker, embedding, trösklar", kind: "visa", risk: 4, view: "grundval",
    reason: "Logik.", riskNote: "En blogg blir en app.",
    sources: [s("src/lib/gen/scaffolds/keyword-banks.ts", "LANDING_KEYWORDS"), s("src/lib/gen/scaffolds/matcher.ts", "export function matchScaffold"), s("config/env-policy.json", "SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH")] },
  { id: "D2", area: "D", label: "Scaffoldernas startkod", kind: "låst", risk: 5,
    reason: "Startkoden bär alla byggen på scaffolden.",
    sources: [s("src/lib/gen/scaffolds/landing-page/files/app/layout.tsx", "Inter")] },
  { id: "D3", area: "D", label: "Scaffoldens prompttips och kvalitetslista", kind: "pr", risk: 3, view: "promptatlas",
    reason: "Korta textlistor, en per scaffold (manifest.ts i scaffoldens mapp). Kvalitetslistan slås ihop med en genererad forskningsfil som inte ändras för hand.",
    proseWarning: "promptHints och kvalitetslistan ingår också i scaffoldens embeddingtext. En PR bygger inte om indexet: scaffoldvalet jämför med den gamla texten tills embeddings byggs om och läggs i Blob, och det kräver ett eget uppdrag.",
    sources: [s(LANDING_MANIFEST, "promptHints"), s(LANDING_MANIFEST, "qualityChecklist")],
    siblings: {
      pattern: "src/lib/gen/scaffolds/*/manifest.ts",
      noun: "scaffolds",
      choose: "Mappen är scaffoldens id (landing-page, blog …). Gäller önskan en annan scaffold: ändra promptHints och qualityChecklist i den mappens manifest.ts; nämner önskan ingen scaffold, fråga.",
    },
    context: [s("src/lib/gen/scaffolds/scaffold-embeddings-core.ts", "buildEmbeddingText"), s("src/lib/gen/scaffolds/scaffold-research.ts", "scaffold-research.generated.json")],
    mustKeep: [
      { file: LANDING_MANIFEST, text: "only when provided by the brief or verified sources", why: "Omdömen, betyg, kundlogor och certifikat bara när de finns." },
      { file: LANDING_MANIFEST, text: "never invent customer identities or quotes", why: "Inga påhittade kunder, omdömen eller citat." },
      { file: LANDING_MANIFEST, text: "never auto-redirect from a sub-route", why: "Undersidor står på egna ben; en omdirigering till startsidan bryter rutterna." },
      { file: LANDING_MANIFEST, text: "Replace placeholders with supplied facts and omit unsupported claims or excluded sections.", why: "Kvalitetslistan godkänner inga ogrundade påståenden." },
      { file: LANDING_MANIFEST, text: "Testimonials and names/roles are supplied or verified; otherwise omit the testimonial section.", why: "Inga påhittade omdömen eller personer." },
      { file: LANDING_MANIFEST, text: "only with numbers supplied by the brief or verified sources", why: "Inga påhittade siffror i statistikraden." },
    ],
    guards: ["src/lib/gen/scaffolds/scaffold-manifest-validation.test.ts"] },
  { id: "D4", area: "D", label: "Serialiseringsläge (inspiration eller struktur)", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Logik.",
    sources: [s("src/lib/gen/scaffolds/serialize.ts", "serializeScaffoldForPrompt"), s("src/lib/gen/scaffolds/serialize.ts", "PLACEHOLDER_REPLACEMENT_INSTRUCTIONS")] },
  { id: "D5", area: "D", label: "Baslinjefiler i varje projekt (layout, cn, hooks)", kind: "låst", risk: 5,
    reason: "Alla projekt bygger på dem.",
    sources: [s("src/lib/gen/export/project-scaffold.ts", "LAYOUT_TSX"), s("src/lib/gen/export/project-scaffold.ts", "LIB_UTILS")] },
  { id: "D6", area: "D", label: "Komponentbiblioteket som följer med", kind: "låst", risk: 5,
    reason: "Alla projekt bygger på det.",
    sources: [s("src/components/ui/button.tsx", "buttonVariants"), s("src/lib/gen/data/shadcn-components.ts", "SHADCN_COMPONENTS"), s("next.config.ts", "./src/components/ui/**")] },
  { id: "D7", area: "D", label: "Startkatalog för briefen", kind: "visa", risk: 3,
    reason: "Speglar scaffolderna.",
    sources: [s("src/lib/gen/scaffolds/starter.ts", "starterScaffolds"), s("src/lib/gen/scaffolds/starter.ts", "formatStarterCatalogForBrief")] },

  // E. Variants
  { id: "E1", area: "E", label: "Variantfilerna: färgtokens, typsnittspar, motiv, layouter, prompttips, nyckelord", kind: "reglage-senare", risk: 3, view: "promptatlas",
    reason: "Strukturerad designdata, en JSON-fil per variant under config/scaffold-variants/. Bara färgtokens och typsnitt kan bli reglage; resten ingår i embeddingtexten. Typsnitten måste finnas i den låsta typsnittslistan (F4).", riskNote: "Dålig kontrast på alla sajter med varianten.",
    proseWarning: VARIANT_PROSE_WARNING,
    sources: [s("config/scaffold-variants/landing-page/hero-fullbleed-bg.json", "\"themeTokens\""), s("config/scaffold-variants/landing-page/hero-fullbleed-bg.json", "\"fontPairings\"")],
    siblings: {
      pattern: "config/scaffold-variants/*/*.json",
      noun: "varianter",
      choose: "Mappen är scaffoldens id och filnamnet variantens id. Gäller önskan en annan variant: ändra themeTokens och fontPairings i filen vars \"id\" eller \"label\" önskan nämner; nämner den ingen variant, fråga.",
    },
    context: [s("src/lib/gen/scaffold-variants/registry.ts", "getVariantsForScaffold"), s("src/lib/gen/data/google-font-registry.ts", "GOOGLE_FONT_REGISTRY")],
    guards: ["src/lib/gen/scaffold-variants/variant-integrity.test.ts"] },
  { id: "E2", area: "E", label: "Variantval: ord, embedding, tröskel, hash", kind: "visa", risk: 3, view: "grundval",
    reason: "Logik.",
    sources: [s("src/lib/gen/scaffold-variants/matcher.ts", "VARIANT_EMBEDDING_MIN_SCORE"), s("src/lib/gen/scaffold-variants/matcher.ts", "pickScaffoldVariantWithReceipt")] },
  { id: "E3", area: "E", label: "Byggval «Stil»: vilken variant varje stil ger per scaffold", kind: "pr", risk: 2,
    reason: "En tabell från stil till variant-id. Id:t måste finnas bland scaffoldens varianter.",
    sources: [s("src/lib/gen/scaffold-variants/style-choice-variants.ts", "STYLE_CHOICE_VARIANTS")],
    guards: ["src/lib/gen/scaffold-variants/style-choice-variants.test.ts"] },
  { id: "E4", area: "E", label: "Variantens mallinspiration", kind: "visa", risk: 2, view: "promptatlas",
    reason: "För stor att ändra för hand.",
    sources: [s("config/variant-template-addenda.json", "\"templates\""), s("src/lib/gen/scaffold-variants/variant-template-addendum.ts", "resolveVariantTemplateAddendumEntry")] },
  { id: "E5", area: "E", label: "Looken ärver variantens ytor", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s("src/lib/gen/scaffold-variants/variant-look.ts", "inheritLookThemeTokens")] },

  // F. Looks, colours and typefaces
  { id: "F1", area: "F", label: "Looks: namn, stil, basfärg, typsnitt, färger", kind: "reglage-senare", risk: 2, view: "promptatlas",
    reason: "Ren data med fasta fält. Look-id:n (look-…) sparas i kundernas val och byts inte; typsnitten måste finnas i den låsta typsnittslistan (F4).", riskNote: "En look ser fel ut; kontrastfixern räddar knapparna.",
    sources: [s("src/lib/builder/design-looks.ts", "LOOK_DEFINITIONS")],
    context: [s("src/lib/gen/data/google-font-registry.ts", "GOOGLE_FONT_REGISTRY")],
    guards: ["src/lib/builder/design-looks.test.ts"] },
  { id: "F2", area: "F", label: "shadcn-stilar (radie, täthet) och basfärger", kind: "pr", risk: 2,
    reason: "Ren data, men delas av alla looks. Stilarnas och basfärgernas id byts inte.",
    sources: [s("src/lib/builder/design-looks.ts", "SHADCN_STYLES"), s("src/lib/builder/design-looks.ts", "LOOK_BASE_COLORS")],
    guards: ["src/lib/builder/design-looks.test.ts"] },
  { id: "F3", area: "F", label: "Färgteman i Byggval «Färg» och deras stämning", kind: "reglage-senare", risk: 2,
    reason: "Ren data: färger, namn och stämning. Id:n (blue, red …) sparas i kundernas val och byts inte.",
    sources: [s("src/lib/builder/theme-presets.ts", "THEME_PRESETS"), s("src/lib/builder/theme-presets.ts", "DESIGN_THEME_OPTIONS"), s("src/lib/builder/theme-presets.ts", "DESIGN_THEME_MOODS")],
    guards: ["src/lib/builder/theme-presets.test.ts"] },
  { id: "F4", area: "F", label: "Tillåtna Google-typsnitt", kind: "låst", risk: 4,
    reason: "Ett namn som inte finns får bygget att falla.",
    sources: [s("src/lib/gen/data/google-font-registry.ts", "GOOGLE_FONT_REGISTRY")] },
  { id: "F5", area: "F", label: "Typsnittsordning (kund, look, variant) och autofixens byte", kind: "visa", risk: 3, view: "promptatlas",
    reason: "Logik.",
    sources: [s("src/lib/gen/system-prompt/init-variant.ts", "customerDirectedTypography"), s("src/lib/gen/autofix/rules/font-import-fixer.ts", "fixFontImport")] },

  // G. Building blocks (dossiers)
  { id: "G1", area: "G", label: "Byggblockens instruktioner till kodmodellen", kind: "låst", risk: 4, view: "byggblock",
    reason: "Bevisas av dossierproven.", riskNote: "Fel import: blocket blir en tom stub.",
    sources: [s("data/dossiers/hard/stripe-checkout/instructions.md", "# How to integrate")] },
  { id: "G2", area: "G", label: "Byggblockens manifest: kapabilitet, filer, beroenden, krav", kind: "låst", risk: 5, view: "byggblock",
    reason: "Kontrakt med urvalet och dossierproven.",
    sources: [s("data/dossiers/hard/stripe-checkout/manifest.json", "\"capability\"")] },
  { id: "G3", area: "G", label: "Byggblockens komponentfiler", kind: "låst", risk: 5, view: "byggblock",
    reason: "Koden som hamnar i kundens sajt.",
    sources: [s("data/dossiers/hard/stripe-checkout/components/checkout-button.tsx", "CheckoutButton")] },
  { id: "G4", area: "G", label: "Urval av byggblock, avstängning i designläget, ordagrann kopia", kind: "visa", risk: 4, view: "byggblock",
    reason: "Logik.",
    sources: [s("src/lib/gen/dossiers/select.ts", "selectDossiersForRequest"), s("src/lib/gen/dossiers/f2-mute.ts", "getF2MutedIntegrationCapabilities"), s("src/lib/gen/dossiers/verbatim-policy.ts", "applyDossierVerbatimPolicy")] },
  { id: "G5", area: "G", label: "Leverantörsregler (mönster i manifestet)", kind: "låst", risk: 4, view: "byggblock",
    reason: "Ska bort enligt plan (PR-11).", riskNote: "Fel leverantör väljs, till exempel för betalning.",
    sources: [s(MANIFEST, "\"providerRules\"")] },
  { id: "G6", area: "G", label: "Byggplan för riktiga integrationer och SDK-spärren", kind: "låst", risk: 5, view: "byggblock",
    reason: "Säkerhet: nycklar och betalning.",
    sources: [s("src/lib/integrations/tier3-build-spec.ts", "deriveTier3BuildSpec"), s("config/integrations/tier3-sdk-deny.json", "\"categories\"")] },
  { id: "G7", area: "G", label: "Byggval: valda och uteslutna block", kind: "visa", risk: 2, view: "grundval",
    reason: "Kundens val.",
    sources: [s("src/lib/builder/init-build-choices.ts", "readInitCompositionChoices")] },

  // H. The brief
  { id: "H1", area: "H", label: "Briefens systemprompt med kapabilitetsregler", kind: "låst", risk: 4,
    reason: "Kopplad till schema och policy.", riskNote: "Schemafel, eller fel kapabiliteter på alla byggen.",
    sources: [s("src/lib/builder/site-brief-generation.ts", "BRIEF_SYSTEM_PROMPT")] },
  { id: "H2", area: "H", label: "Kompositionsval (bildledd, typledd, innehållsledd)", kind: "pr", risk: 3,
    reason: "Designvägledning till briefen. Fältnamnen (designCompositions, sectionNeeds) hör till briefens schema och byts inte. Regeln för designDecisions skickas bara med kundtolkningens regler (C1, låst) och ändras inte härifrån.",
    sources: [s("src/lib/builder/design-plan.ts", "COMPOSITION_OPTIONS_GUIDANCE")],
    context: [s("src/lib/builder/design-plan.ts", "DESIGN_DECISION_GUIDANCE"), s("src/lib/builder/customer-intent.ts", "buildCustomerIntentGuidance")],
    mustKeep: [
      { file: "src/lib/builder/design-plan.ts", text: "Keep customer facts, choices, exclusions", why: "Kundens fakta, val och bortval står fast i varje förslag." },
      { file: "src/lib/builder/design-plan.ts", text: "Never invent assets", why: "Inga påhittade bilder, siffror, påståenden, tjänster eller sektioner." },
      { file: "src/lib/builder/design-plan.ts", text: "without requesting extra capabilities, providers or packages", why: "Kompositionen lägger inte till funktioner, leverantörer eller paket." },
    ] },
  { id: "H3", area: "H", label: "Vägledning för öppningsbildens sökfråga", kind: "pr", risk: 3,
    reason: "Vägledning. Formatet kontrolleras av ett mönster i koden (OPENING_PHOTO_QUERY) som inte ändras; vägledningen får inte be om något mönstret avvisar.", riskNote: "Sämre fototräffar.",
    sources: [s(BRIEF, "OPENING_PHOTO_QUERY_GUIDANCE")],
    context: [s("src/lib/builder/design-plan.ts", "OPENING_PHOTO_QUERY")],
    mustKeep: [
      { file: BRIEF, text: "Never name or imply a specific person, brand, place or the company itself.", why: "Sökfrågan pekar inte ut en person, ett varumärke, en ort eller företaget." },
      { file: BRIEF, text: "describe a generic stand-in from the same trade", why: "Ett lagerfoto ges inte ut för att vara kundens egen bild." },
    ],
    guards: ["src/lib/builder/site-brief-generation.test.ts"] },
  { id: "H4", area: "H", label: "Utökning av korta beställningar", kind: "pr", risk: 3,
    reason: "Vägledning.",
    sources: [s(BRIEF, "BRIEF_EXPANSION_GUIDANCE")],
    mustKeep: [
      { file: BRIEF, text: "Add no `requestedCapabilities`, providers or packages because of this expansion.", why: "Utökningen lägger inte till funktioner, leverantörer eller paket." },
      { file: BRIEF, text: "deliberately minimal deliverable is binding", why: "Tak: kundens angivna omfång gäller, inget läggs till." },
      { file: BRIEF, text: "Use confirmed phone or email links", why: "Inga ring- eller mejllänkar till påhittade uppgifter." },
      { file: BRIEF, text: "Preserve image and form exclusions.", why: "Kundens bortval av bilder och formulär står fast." },
      { file: BRIEF, text: "limited to what the customer actually wrote", why: "Kundtolkningen hittar inte på önskemål." },
    ],
    guards: ["src/lib/builder/site-brief-generation.test.ts", "src/lib/builder/site-brief-generation-reasoning.test.ts"] },
  { id: "H5", area: "H", label: "Förenklad brief (reserv)", kind: "visa", risk: 3,
    reason: "Reservväg när den vanliga briefen fallerar.",
    sources: [s("src/lib/builder/site-brief-generation.ts", "BRIEF_SIMPLIFIED_SYSTEM_PROMPT")] },
  { id: "H6", area: "H", label: "Designplanen: sektionsordning, bortval, hero, bildbeslut", kind: "visa", risk: 4,
    reason: "Härleds per bygge.",
    sources: [s("src/lib/gen/build-spec/design-plan.ts", "resolveBuildDesignPlan"), s("src/lib/gen/build-spec/design-plan.ts", "formatVersionDesignPlan")] },
  { id: "H7", area: "H", label: "Planläge (planerarens prompt)", kind: "visa", risk: 3,
    reason: "Eget läge med egen prompt.",
    sources: [s("src/lib/gen/plan/prompt.ts", "PLAN_SYSTEM_PROMPT"), s("src/lib/gen/plan/prompt.ts", "buildPlannerSystemPrompt")] },

  // I. Quality and repair
  { id: "I1", area: "I", label: "Autofix-regler och fixer-registret", kind: "visa", risk: 5,
    reason: "Logik. Kan senare visas med träffstatistik.",
    sources: [s("src/lib/gen/autofix/fixer-registry.ts", "FIXER_REGISTRY"), s("src/lib/gen/autofix/rules/duplicate-import-binding-fixer.ts", "fixDuplicateImportBindings")] },
  { id: "I2", area: "I", label: "LLM-fixerns prompt", kind: "låst", risk: 4,
    reason: "Kontrakt med reparationsloopen.",
    sources: [s("src/lib/gen/autofix/fixer-prompt.ts", "FIXER_SYSTEM_PROMPT")] },
  { id: "I3", area: "I", label: "Verifierarens prompt", kind: "låst", risk: 4,
    reason: "Kontrakt med reparationen.", riskNote: "Falska fynd ger onödiga reparationer.",
    sources: [s("src/lib/gen/verify/verifier-pass.ts", "buildVerifierSystemPrompt")] },
  { id: "I4", area: "I", label: "Live-granskning av den publicerade sajten", kind: "låst", risk: 3,
    reason: "Bakom säkerhetsgrindar (OC_EDIT och beviljande per chatt).",
    sources: [s("src/lib/gen/verify/live-review.ts", "SYSTEM_PROMPT"), s(MANIFEST, "\"live_review\""), s("config/env-policy.json", "SAJTMASKIN_LIVE_REVIEW")] },
  { id: "I5", area: "I", label: "Kvalitetsgrindar (typecheck och build per läge)", kind: "låst", risk: 5,
    reason: "Stoppar trasiga versioner.", riskNote: "Trasiga versioner släpps.",
    sources: [s(MANIFEST, "\"qualityGateTiers\""), s("src/lib/gen/verify/quality-gate-checks.ts", "DESIGN_PREVIEW_QUALITY_GATE_CHECKS")] },
  { id: "I6", area: "I", label: "Antal reparationsvarv", kind: "låst", risk: 4,
    reason: "Kostnadstak.", riskNote: "Högre kostnad eller fler trasiga versioner.",
    sources: [s(MANIFEST, "\"repairPolicies\"")] },
  { id: "I7", area: "I", label: "Produktkontroll, visuell QA, innehållsgrind (på/av)", kind: "visa", risk: 3,
    reason: "Styrs av miljövariabler.",
    sources: [s("src/lib/config.ts", "f2ProductPostcheck"), s("src/lib/gen/verify/visual-qa.ts", "isVisualQAEnabled"), s("src/lib/gen/verify/content-revision.ts", "CONTENT_REVISION_GATE_ENV_KEY")] },
  { id: "I8", area: "I", label: "Kontrastgränser (text 4,5, knappar 3,0)", kind: "låst", risk: 3,
    reason: "Tillgänglighet.", riskNote: "Oläsbara knappar.",
    sources: [s("src/lib/gen/autofix/rules/color-contrast.ts", "WCAG_AA_NORMAL_TEXT"), s("src/lib/gen/autofix/rules/button-contrast-check.ts", "BUTTON_TEXT_MIN_CONTRAST")] },
  { id: "I9", area: "I", label: "Vald hero hålls på plats; herons mediakontroll", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s("src/lib/gen/autofix/rules/selected-hero-placement.ts", "repairSelectedHeroPlacement"), s("src/lib/gen/verify/hero-media-check.ts", "HERO_VIEWPORT_WIDTHS")] },
  { id: "I10", area: "I", label: "Degenerationsvakt och platshållarkontroll", kind: "visa", risk: 4,
    reason: "Logik.",
    sources: [s("src/lib/gen/verify/degeneracy-guard.ts", "DEFAULT_DEGENERACY_THRESHOLDS"), s("src/lib/gen/verify/bracket-placeholders.ts", "isScaffoldBracketPlaceholder")] },

  // J. Models and tiers
  { id: "J1", area: "J", label: "Kodmodell per kvalitetsnivå", kind: "låst", risk: 4, view: "grundval",
    reason: MODEL_LOCK_REASON, riskNote: "Fel id: bygget faller. Fel val: dyrare modell.",
    sources: [s(MANIFEST, "\"buildProfiles\""), s("config/env-policy.json", "SAJTMASKIN_MODEL_PREMIUM"), s("src/lib/models/catalog.ts", "canonicalModelIdToOwnModelId")],
    envKeys: [
      tierModelEnv("premium", "SAJTMASKIN_MODEL_PREMIUM"), tierModelEnv("pro", "SAJTMASKIN_MODEL_PRO"),
      tierModelEnv("max", "SAJTMASKIN_MODEL_MAX"), tierModelEnv("codex", "SAJTMASKIN_MODEL_CODEX"),
      tierModelEnv("anthropic", "SAJTMASKIN_MODEL_ANTHROPIC"), tierModelEnv("ultra", "SAJTMASKIN_MODEL_ULTRA"),
      tierModelEnv("ultra-opus", "SAJTMASKIN_MODEL_ULTRA_OPUS"), tierModelEnv("super", "SAJTMASKIN_MODEL_SUPER"),
    ],
    guards: ["src/lib/ai-models/manifest-parity.test.ts"] },
  { id: "J2", area: "J", label: "Modell per steg (planerare, generator, fixer, verifierare) och nivå", kind: "låst", risk: 4,
    reason: MODEL_LOCK_REASON,
    sources: [s(MANIFEST, "\"phaseRouting\""), s("src/lib/models/phase-routing.ts", "resolvePhaseModel")],
    guards: ["src/lib/models/phase-routing.test.ts"] },
  { id: "J3", area: "J", label: "Tänkande (reasoning) per nivå", kind: "reglage-senare", risk: 3,
    reason: "Val ur en lista (thinking och reasoningEffort per steg och nivå). Ligger i phaseRouting, vars modellval (J2) är låsta: ändra bara thinkingByTier.", riskNote: "Långsammare eller sämre byggen.",
    sources: [s(MANIFEST, "\"thinkingByTier\"")],
    guards: ["src/lib/models/phase-routing.test.ts"] },
  { id: "J4", area: "J", label: "Briefmodell", kind: "reglage-senare", risk: 3,
    reason: "Val ur en lista i manifestet; en modell som inte står i briefing.allowed byts mot reserven. Byggarens förval är briefing.defaults.assist och skickas med bygget. Skickar bygget ingen briefmodell väljer servern perTierBriefing för nivån, och sist briefing.defaults.serverAutoOpenAI (serverAutoAnthropic när OpenAI-nyckeln saknas).",
    sources: [s(MANIFEST, "\"briefing\""), s(MANIFEST, "\"perTierBriefing\"")],
    context: [s("src/lib/gen/defaults.ts", "ASSIST_MODEL"), s("src/lib/builder/site-brief-generation.ts", "resolveServerAutoBriefPreferredModel")],
    envKeys: [
      { key: "SAJTMASKIN_ASSIST_MODEL", scope: "Briefmodellen när servern själv tar fram förvalet, till exempel i modellspårningen. Når inte byggarens förval i webbläsaren, eftersom variabeln inte är NEXT_PUBLIC_: där gäller briefing.defaults.assist." },
      { key: "SAJTMASKIN_BRIEF_MODEL", scope: "Modellen i /api/ai/brief när anropet inte anger någon. Inte serverns auto-brief och inte byggarens förval." },
      { key: "SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI", scope: "Serverns auto-brief: går före perTierBriefing på nivåer med en OpenAI-modell när bygget inte skickar någon briefmodell, och ersätter en otillåten modell. Går inte före en tillåten briefmodell som bygget skickar." },
      { key: "SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC", scope: "Serverns auto-brief: går före perTierBriefing på nivåer med en Anthropic-modell när bygget inte skickar någon briefmodell, och tar över när OpenAI-nyckeln saknas. Går inte före en tillåten briefmodell som bygget skickar." },
    ] },
  { id: "J5", area: "J", label: "Övriga arbetslaster (kampanjtext, SEO-text med flera)", kind: "visa", risk: 3,
    reason: "Många små val; visas här.",
    sources: [s(MANIFEST, "\"workloads\"")] },
  { id: "J6", area: "J", label: "Tokenbudgetar, tidsgränser, orkestreringstak", kind: "låst", risk: 4,
    reason: "Bundna till plattformens maxtid.", riskNote: "Över Vercels maxtid: bygget avbryts.",
    sources: [s(MANIFEST, "\"tokenBudgets\""), s(MANIFEST, "\"promptOrchestration\"")] },
  { id: "J7", area: "J", label: "Embeddingmodeller", kind: "låst", risk: 4,
    reason: "Indexen måste byggas om vid byte.",
    sources: [s(MANIFEST, "\"embeddingModels\"")] },
  { id: "J8", area: "J", label: "Alinas modell (gateway-lanes)", kind: "visa", risk: 3,
    reason: "Styrs i Alinas gateway på Render.",
    sources: [s("src/lib/openclaw/model-routing.ts", "resolveOpenClawModelRoute"), s("src/lib/openclaw/model-routing.ts", "ALINA_INIT_ROUTE")] },

  // K. Images
  { id: "K1", area: "K", label: "Bildfasen: antal, Unsplash, samtidighet", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s("src/lib/gen/stream/finalize-version/image-phase.ts", "runDeepImageMaterialization"), s("src/lib/gen/post-process/image-materializer.ts", "DEFAULT_IMAGE_MATERIALIZATION_LIMIT")] },
  { id: "K2", area: "K", label: "Fotoundantag («utan personer», «inga bilder»)", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s("src/lib/gen/post-process/stock-photo-exclusions.ts", "OMIT")] },
  { id: "K3", area: "K", label: "Reservgrafik när fotot saknas", kind: "visa", risk: 3,
    reason: "Logik.", riskNote: "Trasig JSX.",
    sources: [s("src/lib/gen/post-process/stock-photo-sources.ts", "FALLBACK_GRAPHIC")] },
  { id: "K4", area: "K", label: "AI-bild i öppningen: på/av, kvalitet, tak per sajt", kind: "reglage-senare", risk: 3,
    reason: "Kvalitet och tak har standardvärden i koden och valideras. På/av finns bara som miljövariabel (standard av) och ändras i Vercel, inte i en PR.", riskNote: "Kostnad; taket är högst 1 000 kr.",
    sources: [s("src/lib/config.ts", "AI_OPENING_IMAGE_DEFAULT_QUALITY"), s("src/lib/config.ts", "AI_OPENING_IMAGE_DEFAULT_BUDGET_SEK")],
    context: [s("src/lib/config.ts", "AI_OPENING_IMAGE_MAX_BUDGET_SEK"), s("src/lib/config.ts", "resolveAiOpeningImageEnabled"), s("config/env-policy.json", "SAJTMASKIN_AI_OPENING_IMAGE")],
    envKeys: [
      { key: "SAJTMASKIN_AI_OPENING_IMAGE", scope: "Slår på AI-bilden. Utan variabeln, eller med ett okänt ord, är den av; koden har ingen på/av-standard att ändra." },
      { key: "SAJTMASKIN_AI_OPENING_IMAGE_QUALITY", scope: "Kvaliteten, low eller medium. Ett annat värde avvisas och kodens standard gäller." },
      { key: "SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK", scope: "Taket per sajt i kronor, 0 till 1 000 (0 stänger av bilderna). Ett annat värde avvisas och kodens standard gäller." },
    ],
    guards: ["src/lib/config-ai-opening-image.test.ts"] },
  { id: "K5", area: "K", label: "AI-bildens prompt (foto eller illustration)", kind: "pr", risk: 2,
    reason: "Prosa till bildmodellen. Används bara när AI-bilden är på (K4: SAJTMASKIN_AI_OPENING_IMAGE, av som standard); är den av har en ändring ingen verkan. Valet mellan foto och AI-bild (openingImagePreference) styr kostnaden och rörs inte.",
    sources: [s(AI_IMAGE, "buildOpeningImagePrompt")],
    context: [s(AI_IMAGE, "openingImagePreference"), s(AI_IMAGE, "createOpeningAiImageSession")],
    mustKeep: [
      { file: AI_IMAGE, text: "No faces, no portraits", why: "Inga ansikten och ingen person i fokus." },
      { file: AI_IMAGE, text: "No text, letters, signs, logos or brand names", why: "Ingen text och inga märken i bilden." },
      { file: AI_IMAGE, text: "These rules override the subject:", why: "Reglerna går före motivet, eftersom briefen kan styra motivet mot personer." },
      { file: AI_IMAGE, text: ".slice(0, 200)", why: "Tak: briefens motiv, stämning och undantag kortas till 200 tecken innan de når bildmodellen." },
    ],
    guards: ["src/lib/gen/post-process/ai-opening-image.test.ts"] },
  { id: "K6", area: "K", label: "Verifierade och prioriterade foton", kind: "visa", risk: 2,
    reason: "Logik.",
    sources: [s("src/lib/gen/post-process/verified-stock-photos.ts", "matchingVerifiedStockPhoto"), s("src/lib/gen/post-process/priority-stock-photo.ts", "resolvePriorityStockPhoto")] },
  { id: "K7", area: "K", label: "Skapa media: Alinas bild- och videoförslag", kind: "visa", risk: 2,
    reason: "Kunden beställer själv.",
    sources: [s("src/lib/openclaw/image-proposal.ts", "OPENCLAW_IMAGE_PROPOSAL_PROMPT"), s("src/lib/openclaw/video-proposal.ts", "OPENCLAW_VIDEO_PROPOSAL_PROMPT")] },

  // L. The free path (drafts and Alina's questions)
  { id: "L1", area: "L", label: "Utkastets tre fotomallar (layout, palett, CSS)", kind: "pr", risk: 3,
    reason: "Texter och färger, inte markup: mallarnas texter och färgvariablerna överst i stilarket. Mallarnas id (cafe, barber, wilderness) och markupen rörs inte.",
    sources: [s(`${KF}/quick-site.ts`, "const themes"), s(`${KF}/quick-site.ts`, "const offeringText"), s(`${KF}/quick-site-styles.ts`, "quickSiteStyles")],
    context: [s(`${KF}/quick-site.ts`, "type SiteTemplate"), s(`${KF}/quick-site.ts`, "renderQuickSiteHtml")],
    mustKeep: [STOCK_NOT_PREMISES],
    guards: [`${KF}/quick-site.test.ts`] },
  { id: "L2", area: "L", label: "Utkastens branschteman, deras sex utseenden och bransch till tema", kind: "reglage-senare", risk: 2,
    reason: "Data per tema, en fil per tema i quick-themes/themes/: namn, texter, paletter och branschord (match). Registrets ordning är branschreglernas prioritet. Id:n byts eller tas aldrig bort (sparade förslag och mejlens teman använder dem), och antalet utseenden är fast.",
    sources: [s(`${KF}/quick-themes/registry.ts`, "QUICK_THEME_REGISTRY"), s(`${KF}/quick-themes/themes/bygg.ts`, "palettes:")],
    siblings: {
      pattern: `${KF}/quick-themes/themes/*.ts`,
      noun: "teman",
      choose: "Filnamnet är temats id (bygg.ts är temat bygg); testfilerna bredvid är inga mål. Gäller önskan ett annat tema: ändra i den filen; nämner önskan inget tema, fråga.",
    },
    context: [s(`${KF}/quick-site-themes.ts`, "quickThemeForIndustry"), s(`${KF}/draft-look.ts`, "DRAFT_LOOK_COUNT")],
    mustKeep: [{ file: `${KF}/quick-themes/registry.ts`, text: "Ta aldrig bort eller döp om ett id", why: "Sparade förslag och mejlens teman använder id:na." }],
    guards: [`${KF}/quick-themes/contract.test.ts`] },
  { id: "L3", area: "L", label: "Bilder till utkasten", kind: "pr", risk: 2,
    reason: "Bildval med licens: sex bilder, två per mall. Bildens Unsplash-id i kommentaren i quick-site.ts och bildtexten (heroAlt, detailAlt i const themes) ska stämma med bilden.", riskNote: "Licens och kreditering måste stämma.",
    sources: [
      ...["cafe", "pastry", "barber", "salon", "forest", "cabin"].map((image) => s(`${KF}/quick-site-images.json`, `"${image}"`)),
      s(`${KF}/quick-site.ts`, "Source image IDs"), s(`${KF}/quick-site.ts`, "const themes"),
    ],
    mustKeep: [STOCK_NOT_PREMISES],
    guards: [`${KF}/quick-site.test.ts`] },
  { id: "L4", area: "L", label: "Snabbredigering av rubrik och ingress", kind: "låst", risk: 3,
    reason: "Skydd mot påhittade fakta.",
    sources: [s(`${KF}/quick-edit.ts`, "Du redigerar en svensk demosajts")] },
  { id: "L5", area: "L", label: "Alinas frågor per bransch", kind: "reglage-senare", risk: 2,
    reason: "Korta svenska texter och ett tak. Frågornas id (focus, action, edge) byts inte, så taket kan inte ge fler än tre frågor.",
    sources: [s(`${KF}/alina-questions.ts`, "ALINA_MAX_QUESTIONS"), s(`${KF}/alina-questions.ts`, "const BANKS")],
    guards: [`${KF}/alina-questions.test.ts`] },
  { id: "L6", area: "L", label: "Alinas byggplan: sektioner per tema och förval", kind: "reglage-senare", risk: 3,
    reason: "Texterna och förvalen kan ändras. Sektionernas id sparas i besökarens val och byts inte. Regeln mot påhitt (NO_INVENTION) är låst (L7), men katalogens hintar bär den själva: referensen och deras egna förbud står kvar.", riskNote: "Texterna blir bygginstruktioner.",
    sources: [s(`${KF}/alina-plan.ts`, "const CATALOG"), s(`${KF}/alina-plan.ts`, "const THEMES")],
    context: [s(`${KF}/alina-plan.ts`, "NO_INVENTION")],
    mustKeep: [
      { file: `${KF}/alina-plan.ts`, text: "${NO_INVENTION}", why: "Regeln mot påhitt (L7) kommer in i tjänster och om oss genom referensen." },
      { file: `${KF}/alina-plan.ts`, text: "Never invent", why: "Förbuden mot påhittade rätter, produkter, priser, objekt, projekt, kunder, tider och adresser." },
      { file: `${KF}/alina-plan.ts`, text: "no invented prices, times or guarantees", why: "Vanliga frågor får inga påhittade svar om pris, tid eller garanti." },
      { file: `${KF}/alina-plan.ts`, text: "never stated as facts", why: "Andra orter än den registrerade är platshållare, inte fakta." },
      { file: `${KF}/alina-plan.ts`, text: "clearly marked placeholder", why: "Platshållare där företaget själv fyller i." },
      { file: `${KF}/alina-plan.ts`, text: "a demo", why: "Formulären är en demo i designläget (B3)." },
    ],
    guards: [`${KF}/alina-plan.test.ts`] },
  { id: "L7", area: "L", label: "Första byggprompten, regeln mot påhitt och företagsdatans vitlista", kind: "låst", risk: 4,
    reason: "Integritet: inga personuppgifter och inga påhittade fakta om företaget i prompten.", riskNote: "Personuppgifter i prompten.",
    sources: [s(`${KF}/alina-start-prompt.ts`, "composeAlinaStartPrompt"), s(`${KF}/alina-start-prompt.ts`, "alinaCompanyFacts"), s(`${KF}/alina-plan.ts`, "NO_INVENTION")] },
  { id: "L8", area: "L", label: "Alinas råd under första bygget", kind: "reglage-senare", risk: 2,
    reason: "Korta svenska texter och ett tak. Nycklarna (svarens och sektionernas id) byts inte.",
    sources: [s(`${KF}/alina-build-guide.ts`, "const ACTION_TIPS"), s(`${KF}/alina-build-guide.ts`, "const SECTION_TIPS"), s(`${KF}/alina-build-guide.ts`, "const GOALS"), s(`${KF}/alina-build-guide.ts`, "ALINA_BUILD_TIP_MAX")],
    context: [s(`${KF}/alina-build-guide.ts`, "buildAlinaBuildGuide")],
    mustKeep: [
      { file: `${KF}/alina-build-guide.ts`, text: "Jag hittar aldrig på", why: "Alinas löfte stämmer med byggreglerna (L6, L7): inga påhittade rätter, produkter eller priser." },
      { file: `${KF}/alina-build-guide.ts`, text: "först när kunden har sagt ja", why: "Riktiga kundnamn och citat kräver kundens ja." },
      { file: `${KF}/alina-build-guide.ts`, text: "en demo tills ni kopplar in", why: "Bokning och formulär tar inte emot något förrän de kopplas in; texten lovar inte mer." },
    ],
    guards: [`${KF}/alina-build-guide.test.ts`] },
  { id: "L9", area: "L", label: "Kampanjens följdfrågor och rådgivningskvot", kind: "reglage-senare", risk: 2,
    reason: "Texter och ett tal. Rubriken som följdsvaren får i byggprompten rörs inte.",
    sources: [s(`${KF}/agent-followups.ts`, "FOLLOWUP_QUESTION"), s(`${KF}/agent-followups.ts`, "const FOLLOWUP_DIRECTIVE"), s(`${KF}/agent-campaign-script.ts`, "KOSTNADSFRI_ADVICE_ROUND_LIMIT")],
    context: [s(`${KF}/agent-followups.ts`, "KOSTNADSFRI_FOLLOWUP_PROMPT_HEADING")],
    guards: [`${KF}/agent-followups.test.ts`, `${KF}/agent-campaign-script.test.ts`] },
  { id: "L10", area: "L", label: "Alinas röstrepliker", kind: "visa", risk: 1,
    reason: "Delmängd av panelens text.",
    sources: [s(`${KF}/alina-voice-lines.ts`, "alinaVoiceScript"), s(`${KF}/alina-build-voice.ts`, "alinaBuildVoiceScript")] },
  { id: "L11", area: "L", label: "Alinas konfiguration per kampanjsida (roll, intro, startfrågor)", kind: "visa", risk: 2,
    reason: "Varje kampanjsidas roll, intro och startfrågor ligger i databasen (kostnadsfri_pages.extra_data) och skrivs av utskicksverktyget, så en PR ändrar ingen sidas konfiguration. Chattpanelen har reservtexter för roll, introrubrik och introtext (getKostnadsfriSurfaceContent) som bara syns när en sida saknar egna värden.",
    sources: [s("src/lib/db/schema.ts", "pgTable(\"kostnadsfri_pages\""), s(`${KF}/openclaw-config.ts`, "KostnadsfriOpenClawConfig"), s("src/components/openclaw/OpenClawChat.tsx", "getKostnadsfriSurfaceContent")] },
  { id: "L12", area: "L", label: "Bolagsprofilens vitlista", kind: "låst", risk: 4,
    reason: "Skydd mot personuppgifter.",
    sources: [s(`${KF}/company-profile.ts`, "findPersonalIdentityViolations")] },
  { id: "L13", area: "L", label: "Spärr mot blandade branscher", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s(`${KF}/industry-conflict.ts`, "assertNoHospitalityGamingConflict")] },
  { id: "L14", area: "L", label: "Alinas stilval till Byggval", kind: "visa", risk: 2,
    reason: "Logik.",
    sources: [s(`${KF}/alina-style.ts`, "ALINA_STYLES")] },

  // M. Alina in the builder
  { id: "M1", area: "M", label: "Alinas persona (identitet och ton)", kind: "pr", risk: 3,
    reason: "Prosa. Texten står först i chattens låsta systemprompt (M2) och i Alinas lästurer.",
    sources: [s("src/lib/openclaw/persona.ts", "OPENCLAW_PERSONA")],
    mustKeep: [
      { file: "src/lib/openclaw/persona.ts", text: "ärlig om vad du faktiskt har läst eller gjort", why: "Alina påstår inte att hon har läst eller gjort något hon inte har gjort." },
      { file: "src/lib/openclaw/persona.ts", text: "skilj mellan personen som beställer och verksamheten som sajten gäller", why: "Beställarens person blandas inte ihop med verksamheten." },
    ] },
  { id: "M2", area: "M", label: "Alinas chattregler och action-format", kind: "låst", risk: 4,
    reason: "Action-blocken läses av koden.", riskNote: "Action-blocken går inte att läsa.",
    sources: [s("src/app/api/openclaw/chat/route.ts", "const SYSTEM_PROMPT")] },
  { id: "M3", area: "M", label: "Alinas prompttips", kind: "pr", risk: 2,
    reason: "Prosa i en egen fil som chatten läser när den startar. Chattens regler i samma route.ts (M2) är låsta.",
    sources: [s("data/openclaw/builder-prompt-tips.md", "## Generella principer")],
    context: [s("src/app/api/openclaw/chat/route.ts", "builder-prompt-tips.md")],
    mustKeep: [{ file: "data/openclaw/builder-prompt-tips.md", text: "utan att avslöja interna", why: "Tipsen nämner inga interna namn på pipelines, byggblock eller scaffoldval." }],
    guards: ["src/app/api/openclaw/chat/route.test.ts"] },
  { id: "M4", area: "M", label: "Kapabilitetskatalog för start_build", kind: "visa", risk: 3,
    reason: "Genereras ur registret.",
    sources: [s("src/lib/openclaw/capability-catalog-prompt.ts", "buildAgentCapabilityCatalogPrompt")] },
  { id: "M5", area: "M", label: "Befogenheter och redigeringsprompt", kind: "låst", risk: 5,
    reason: "Säkerhet: agenten ändrar kundsajter.",
    sources: [s("src/lib/openclaw/powers.ts", "OPENCLAW_POWER_IDS"), s("src/lib/openclaw/edit-system-prompt.ts", "buildOpenClawEditSystemPrompt")] },
  { id: "M6", area: "M", label: "Blockförslag och community-register", kind: "låst", risk: 4,
    reason: "Extern kod.",
    sources: [s("src/lib/openclaw/component-proposal-prompt.ts", "buildComponentProposalSystemPrompt"), s("config/community-registries.json", "\"namespace\"")] },
  { id: "M7", area: "M", label: "Tips-rutten", kind: "pr", risk: 1,
    reason: "Prosa.",
    sources: [s(TIPS, "TIPS_SYSTEM_PROMPT")],
    mustKeep: [
      { file: TIPS, text: "Hitta ALDRIG på UI-ytor som inte uttryckligen finns i kontexten.", why: "Tipsen pekar bara på ytor som finns." },
      { file: TIPS, text: "beskriv handlingen utan att hitta på en plats", why: "Osäker plats ger en handling, inte en påhittad plats." },
      { file: TIPS, text: "Nämn aldrig intern infrastruktur eller leverantörer.", why: "Inga interna system eller leverantörer i tipsen." },
    ],
    guards: ["src/app/api/openclaw/tips/route.test.ts"] },

  // N. Other
  { id: "N1", area: "N", label: "SEO-standard: robots, sitemap, OG-bild", kind: "visa", risk: 3,
    reason: "Logik.",
    sources: [s("src/lib/gen/scaffolds/seo-defaults.ts", "applyScaffoldSeoDefaults")] },
  { id: "N2", area: "N", label: "SEO-texter vid publicering", kind: "visa", risk: 2,
    reason: "Skrivs av en modell per sajt.",
    sources: [s("src/lib/seo/llm-copy.ts", "improveSeoCopyWithLlm")] },
  { id: "N3", area: "N", label: "Kundens egna indata: prompt, Byggval, instruktioner, fakta, uppladdningar, referenser", kind: "visa", risk: 2,
    reason: "Kundens val.",
    sources: [s("src/lib/builder/init-build-choices.ts", "DEFAULT_INIT_BUILD_CHOICES"), s(`${SECTIONS}/business-facts.ts`, "renderBusinessFactsBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderDesignReferencesBlock"), s(`${SECTIONS}/brief-visual-media.ts`, "renderMediaCatalogBlock")] },
  { id: "N4", area: "N", label: "Promptdump för felsökning", kind: "visa", risk: 1, localOnly: true,
    reason: "Bara lokalt.",
    sources: [s(`${CORE}/_READ_ME_FIRST.md`, "SAJTMASKIN_PROMPT_DUMP")] },
];

export function getControlRow(id: string): ControlRow | null {
  return CONTROL_MAP.find((row) => row.id === id) ?? null;
}

/** The page's GET filter: `klass`, `omrade` and `q`. */
export type ControlKindFilter = "alla" | "andringsbar" | "last" | "visa";

export const CONTROL_KIND_FILTERS: ReadonlyArray<{ id: ControlKindFilter; label: string }> = [
  { id: "alla", label: "Alla" },
  { id: "andringsbar", label: "Ändringsbara" },
  { id: "last", label: "Låsta" },
  { id: "visa", label: "Bara visning" },
];

export interface ControlFilter {
  kind: ControlKindFilter;
  area: ControlAreaId | null;
  query: string;
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export function readControlFilter(params: Record<string, string | string[] | undefined>): ControlFilter {
  const kind = first(params.klass);
  const area = first(params.omrade).toUpperCase();
  return {
    kind: CONTROL_KIND_FILTERS.some(({ id }) => id === kind) ? (kind as ControlKindFilter) : "alla",
    area: Object.hasOwn(CONTROL_AREAS, area) ? (area as ControlAreaId) : null,
    query: first(params.q).slice(0, 100),
  };
}

function matchesKind(row: ControlRow, kind: ControlKindFilter): boolean {
  if (kind === "andringsbar") return isEditable(row);
  if (kind === "last") return row.kind === "låst";
  if (kind === "visa") return row.kind === "visa";
  return true;
}

export function filterControlRows(rows: readonly ControlRow[], filter: ControlFilter): ControlRow[] {
  const query = filter.query.toLocaleLowerCase("sv-SE");
  return rows.filter((row) => {
    if (!matchesKind(row, filter.kind)) return false;
    if (filter.area && row.area !== filter.area) return false;
    if (!query) return true;
    const haystack = [
      row.id,
      row.label,
      row.reason,
      row.riskNote ?? "",
      CONTROL_AREAS[row.area],
      ...[...row.sources, ...(row.context ?? [])].flatMap(({ file, symbol }) => [file, symbol]),
      ...(row.envKeys ?? []).map(({ key }) => key),
    ].join("\n").toLocaleLowerCase("sv-SE");
    return haystack.includes(query);
  });
}
