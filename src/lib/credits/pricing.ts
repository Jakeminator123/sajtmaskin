export type CreditAction =
  | "prompt.create"
  | "prompt.refine"
  | "prompt.template"
  | "prompt.registry"
  | "prompt.vercelTemplate"
  | "wizard.enrich"
  | "deploy.preview"
  | "deploy.production"
  | "audit.basic"
  | "audit.advanced"
  | "openclaw.tip";

import {
  type CanonicalModelId,
  type QualityLevel,
  canonicalizeModelId,
  DEFAULT_MODEL_ID,
  LEGACY_FALLBACK_MODEL_ID,
  QUALITY_TO_MODEL,
  MODEL_LABELS,
} from "@/lib/models/catalog";

export type ModelTier = CanonicalModelId;
export type { QualityLevel };

export type PricingContext = {
  modelId?: string | null;
  quality?: QualityLevel | null;
  target?: "preview" | "production" | null;
  thinking?: boolean | null;
  imageGenerations?: boolean | null;
  attachmentsCount?: number | null;
};

// ─── Prompt costs by model tier ───────────────────────────────────
// 1 kr = 1 credit (`credit-packages.ts`). Fast pris för det som dras utan
// versionsavräkning: mallimport, planläge, motfråga och körning utan version.
// Ett bygge som ger en version debiteras i stället på uppmätta tokens vid
// avräkningen och kräver minst `GENERATION_START_CREDITS` i saldo.
// Extra hög och Super: ungefär halva det övre typiska värdet i
// `TYPICAL_GENERATION_CREDITS` som det var räknat på standardpris före
// 2026-12-11, avrundat till närmaste 5 (samma kvot som Låg, Mellan och Extra
// hög på Astra max hade, 0,47-0,52). De fasta priserna ändrades inte när
// avräkningen gick över till serverad nivå.
const PROMPT_CREATE_COSTS: Record<ModelTier, number> = {
  premium: 10,
  pro: 7,
  max: 10,
  codex: 10,
  anthropic: 10,
  ultra: 40,
  "ultra-opus": 20,
  super: 50,
};

const PROMPT_REFINE_COSTS: Record<ModelTier, number> = {
  premium: 6,
  pro: 4,
  max: 6,
  codex: 6,
  anthropic: 6,
  ultra: 25,
  "ultra-opus": 15,
  super: 30,
};

/**
 * Ägarbeslut E3 2026-12-06: ett bygge som redan levererats får dra saldot till
 * högst så här många credits under noll vid avräkningen. Resten skrivs av och
 * syns i admin som avskrivet. Ett negativt saldo stoppar nästa bygge i
 * `prepareCredits` tills kontot fyllts på. Nedladdning spärras aldrig av saldot.
 */
export const GENERATION_OVERDRAFT_CREDITS = 10;

/**
 * Startkrav: minsta saldo för att en generering eller förfining ska få börja
 * (H03, ägarbeslut E3 2026-12-06). Avräkningen får dra saldot till högst
 * `GENERATION_OVERDRAFT_CREDITS` (10) under noll, så startkravet ligger högst
 * 10 credits under det övre värdet i {@link TYPICAL_GENERATION_CREDITS}.
 * `typical-generation-cost.test.ts` låser det. Startkravet är aldrig lägre än
 * åtgärdens fasta pris, så ett adminsatt högre pris höjer också startkravet.
 * Låg, Mellan, Hög och Extra hög · Astra: övre typiska värdet minus
 * övertrasseringen, avrundat uppåt till närmaste 5, räknat på Fast-pris sedan
 * avräkningen tar betalt för serverad nivå (ägarbeslut 2026-12-11; före dess
 * Låg 10/6, Mellan 12/8, Hög 60/30 och Extra hög 75/40). Super (ägarbeslut
 * 2026-12-08): samma regel räknad på det övre värdets tokenprofil helt utan
 * cacheträffar, 130 − 10 → 120 för bygge och 88 − 10 → 80 för ändring; testet
 * räknar om båda. Claude-nivåerna har ingen OpenAI-nivå och är oförändrade.
 */
export const GENERATION_START_CREDITS: {
  promptCreate: Record<ModelTier, number>;
  promptRefine: Record<ModelTier, number>;
} = {
  promptCreate: {
    premium: 125,
    pro: 20,
    max: 35,
    codex: 35,
    anthropic: 45,
    ultra: 160,
    "ultra-opus": 35,
    super: 120,
  },
  promptRefine: {
    premium: 70,
    pro: 15,
    max: 15,
    codex: 15,
    anthropic: 25,
    ultra: 90,
    "ultra-opus": 15,
    super: 80,
  },
};

export type TypicalCreditRange = { low: number; high: number };

/**
 * Typisk slutkostnad i credits per nivå vid 1 kr per credit, påslag 2 och
 * USD/SEK 10,50. Räknad med tarifferna i `config/ai_models/pricing.json` på
 * den OpenAI-nivå byggets arbetslaster går på i preview och produktion (Fast),
 * samma pris som avräkningen tar sedan ägarbeslutet 2026-12-11, och
 * tokenprofilerna i `typical-generation-cost.ts` (ett test kräver att talen
 * stämmer). Det är en uppskattning, inte ett tak: avräkningen följer uppmätta tokens.
 */
export const TYPICAL_GENERATION_CREDITS: {
  promptCreate: Record<ModelTier, TypicalCreditRange>;
  promptRefine: Record<ModelTier, TypicalCreditRange>;
} = {
  promptCreate: {
    premium: { low: 60, high: 134 },
    pro: { low: 18, high: 30 },
    max: { low: 20, high: 42 },
    codex: { low: 20, high: 42 },
    anthropic: { low: 20, high: 42 },
    ultra: { low: 77, high: 168 },
    "ultra-opus": { low: 20, high: 42 },
    super: { low: 47, high: 102 },
  },
  promptRefine: {
    premium: { low: 35, high: 77 },
    pro: { low: 11, high: 21 },
    max: { low: 11, high: 25 },
    codex: { low: 11, high: 25 },
    anthropic: { low: 11, high: 25 },
    ultra: { low: 44, high: 98 },
    "ultra-opus": { low: 11, high: 25 },
    super: { low: 26, high: 57 },
  },
};

/**
 * Kontots kostnadsfria versioner gäller Låg, Mellan och Hög. Extra hög och
 * Super är undantagna (H03; Hög lades till av ägarbeslutet 2026-12-06, H19, så att
 * gratisbygget kan köras på förvalet). `codex` är den dolda
 * kompatibilitetsprofilen med samma modell och kostnad som Mellan.
 */
export const FREE_GENERATION_MODEL_TIERS: readonly ModelTier[] = ["pro", "max", "codex", "premium"];

/**
 * Antal färdiga versioner ett nytt konto får utan debitering (H25): i
 * praktiken ett bygge och två ändringar. Bygge och ändring räknas lika; varje
 * färdig version på en nivå i {@link FREE_GENERATION_MODEL_TIERS} som
 * avräknas gratis tar en plats. Ägarbeslut 2026-12-07 (H25, registrerat i
 * `docs/decisions/README.md`).
 *
 * Ingen ny kolumn: `settleGenerationBilling` räknar kontots rader med
 * `generation_billings.free_generation_applied` under användarens radlås och
 * låter `users.free_generation_available` stå kvar som true tills den sista
 * platsen är avräknad. Grinden och förvalet läser därför fortfarande bara
 * flaggan.
 */
export const FREE_GENERATION_VERSIONS = 3;

/**
 * Löftet i inloggnings- och kontobeskeden, samma regel som avräkningen.
 * `pricing.test.ts` låser att talet följer {@link FREE_GENERATION_VERSIONS}.
 */
export const FREE_GENERATION_ACCOUNT_PROMISE =
  "Ett nytt konto får sina tre första färdiga versioner gratis, till exempel ett bygge och två ändringar, upp till nivån Hög.";

/** Kostnadsfria versioner kvar, ur flaggan och antalet redan gratisavräknade versioner. */
export function remainingFreeGenerationVersions(input: {
  available: boolean;
  used: number;
}): number {
  if (!input.available) return 0;
  const used = Number.isFinite(input.used) ? Math.max(0, Math.trunc(input.used)) : 0;
  return Math.max(0, FREE_GENERATION_VERSIONS - used);
}

/** Fullt upplöst prislista — ett tal per debiterbar åtgärd. */
export type CreditActionPrices = {
  promptCreate: Record<ModelTier, number>;
  promptRefine: Record<ModelTier, number>;
  wizard: number;
  auditBasic: number;
  auditAdvanced: number;
  deployPreview: number;
  deployProduction: number;
  openclawTip: number;
};

/**
 * Delmängd av {@link CreditActionPrices}, formen `pricing_settings` lagrar.
 * Varje utelämnat eller ogiltigt fält faller tillbaka på konstanten nedan, så
 * en halvtrasig DB-rad aldrig kan ge `undefined` credits i en debitering.
 */
export type CreditPriceOverrides = {
  [K in keyof CreditActionPrices]?: CreditActionPrices[K] extends number
    ? number | null
    : Partial<Record<ModelTier, number>> | null;
};

// QUALITY_TO_MODEL, MODEL_LABELS, and legacy alias mapping are
// imported from @/lib/models/catalog (single source of truth).

// ─── Feature costs ────────────────────────────────────────────────
const WIZARD_COST = 11;

export const AUDIT_COSTS = {
  basic: 15,
  advanced: 25,
} as const;

const DEPLOY_COSTS = {
  preview: 20,
  production: 20,
} as const;

const OPENCLAW_TIP_COST = 2;

/**
 * Defaultprislistan. Kanonisk ägare av det faktiskt debiterade priset är
 * `pricing_settings` i databasen — den här tabellen är seed vid en tom databas
 * och fallback när raden saknas eller inte går att läsa.
 */
export const DEFAULT_CREDIT_ACTION_PRICES: CreditActionPrices = {
  promptCreate: PROMPT_CREATE_COSTS,
  promptRefine: PROMPT_REFINE_COSTS,
  wizard: WIZARD_COST,
  auditBasic: AUDIT_COSTS.basic,
  auditAdvanced: AUDIT_COSTS.advanced,
  deployPreview: DEPLOY_COSTS.preview,
  deployProduction: DEPLOY_COSTS.production,
  openclawTip: OPENCLAW_TIP_COST,
};

/** Ett pris är bara användbart om det är ett icke-negativt heltal. */
export function isValidCreditPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function price(value: unknown, fallback: number): number {
  return isValidCreditPrice(value) ? value : fallback;
}

function tierPrice(
  overrides: Partial<Record<ModelTier, number>> | null | undefined,
  tier: ModelTier,
  defaults: Record<ModelTier, number>,
): number {
  return price(overrides?.[tier], defaults[tier]);
}

/**
 * Dokumenterad fallback för publika ytor när GET /api/pricing inte svarar.
 *
 * Speglar kodkonstanterna i {@link DEFAULT_CREDIT_ACTION_PRICES} — inte den
 * live-prislista som `pricing_settings` kan ha satt. Debiteringen går via
 * `getCreditCost` + resolvern; den här tabellen får bara visas om anropet
 * fallerar.
 */
export const CREDIT_COST_BREAKDOWN = {
  generatePremium: DEFAULT_CREDIT_ACTION_PRICES.promptCreate.premium,
  generatePro: DEFAULT_CREDIT_ACTION_PRICES.promptCreate.pro,
  generateMax: DEFAULT_CREDIT_ACTION_PRICES.promptCreate.max,
  generateUltra: DEFAULT_CREDIT_ACTION_PRICES.promptCreate.ultra,
  generateUltraOpus: DEFAULT_CREDIT_ACTION_PRICES.promptCreate["ultra-opus"],
  generateSuper: DEFAULT_CREDIT_ACTION_PRICES.promptCreate.super,
  refinePremium: DEFAULT_CREDIT_ACTION_PRICES.promptRefine.premium,
  refinePro: DEFAULT_CREDIT_ACTION_PRICES.promptRefine.pro,
  refineMax: DEFAULT_CREDIT_ACTION_PRICES.promptRefine.max,
  refineUltra: DEFAULT_CREDIT_ACTION_PRICES.promptRefine.ultra,
  refineUltraOpus: DEFAULT_CREDIT_ACTION_PRICES.promptRefine["ultra-opus"],
  refineSuper: DEFAULT_CREDIT_ACTION_PRICES.promptRefine.super,
  wizard: DEFAULT_CREDIT_ACTION_PRICES.wizard,
  auditBasic: DEFAULT_CREDIT_ACTION_PRICES.auditBasic,
  auditAdvanced: DEFAULT_CREDIT_ACTION_PRICES.auditAdvanced,
  deploy: DEFAULT_CREDIT_ACTION_PRICES.deployProduction,
};

export type CreditCostBreakdown = {
  generatePremium: number;
  generatePro: number;
  generateMax: number;
  generateUltra: number;
  generateUltraOpus: number;
  generateSuper: number;
  refinePremium: number;
  refinePro: number;
  refineMax: number;
  refineUltra: number;
  refineUltraOpus: number;
  refineSuper: number;
  wizard: number;
  auditBasic: number;
  auditAdvanced: number;
  deploy: number;
};

const MODEL_TIERS = [
  "premium",
  "pro",
  "max",
  "codex",
  "anthropic",
  "ultra",
  "ultra-opus",
  "super",
] as const satisfies readonly ModelTier[];

/**
 * Fullt upplöst prislista: varje åtgärd/tier är det tal `getCreditCost` skulle
 * debitera med de här overriden. Saknad override ger kodkonstanten.
 */
export function resolveCreditActionPrices(
  overrides?: CreditPriceOverrides | null,
): CreditActionPrices {
  const promptCreate = {} as Record<ModelTier, number>;
  const promptRefine = {} as Record<ModelTier, number>;
  for (const tier of MODEL_TIERS) {
    promptCreate[tier] = getCreditCost("prompt.create", { modelId: tier }, overrides);
    promptRefine[tier] = getCreditCost("prompt.refine", { modelId: tier }, overrides);
  }
  return {
    promptCreate,
    promptRefine,
    wizard: getCreditCost("wizard.enrich", {}, overrides),
    auditBasic: getCreditCost("audit.basic", {}, overrides),
    auditAdvanced: getCreditCost("audit.advanced", {}, overrides),
    deployPreview: getCreditCost("deploy.preview", {}, overrides),
    deployProduction: getCreditCost("deploy.production", {}, overrides),
    openclawTip: getCreditCost("openclaw.tip", {}, overrides),
  };
}

/** Platt tabellform för köpsidan — samma tal som {@link resolveCreditActionPrices}. */
export function toCreditCostBreakdown(prices: CreditActionPrices): CreditCostBreakdown {
  return {
    generatePremium: prices.promptCreate.premium,
    generatePro: prices.promptCreate.pro,
    generateMax: prices.promptCreate.max,
    generateUltra: prices.promptCreate.ultra,
    generateUltraOpus: prices.promptCreate["ultra-opus"],
    generateSuper: prices.promptCreate.super,
    refinePremium: prices.promptRefine.premium,
    refinePro: prices.promptRefine.pro,
    refineMax: prices.promptRefine.max,
    refineUltra: prices.promptRefine.ultra,
    refineUltraOpus: prices.promptRefine["ultra-opus"],
    refineSuper: prices.promptRefine.super,
    wizard: prices.wizard,
    auditBasic: prices.auditBasic,
    auditAdvanced: prices.auditAdvanced,
    deploy: prices.deployProduction,
  };
}

// ─── Action classification ────────────────────────────────────────
const PROMPT_CREATE_ACTIONS = new Set<CreditAction>([
  "prompt.create",
  "prompt.template",
  "prompt.registry",
  "prompt.vercelTemplate",
]);

const PROMPT_REFINE_ACTIONS = new Set<CreditAction>(["prompt.refine"]);

function resolveModelTier(context: PricingContext = {}): ModelTier {
  const canonical = canonicalizeModelId(context.modelId);
  if (canonical) return canonical;
  if (context.quality && QUALITY_TO_MODEL[context.quality]) {
    return QUALITY_TO_MODEL[context.quality];
  }
  // Utan tolkbar nivå (t.ex. ett konkret modell-id) prissätts åtgärden som
  // förut på Mellan (reservnivån), aldrig på det nya byggets förval. Reparationsvägen
  // skickar nivån för modellen fixern kör (`repair-tier.ts`), inte `chat.model`.
  return LEGACY_FALLBACK_MODEL_ID;
}

/** Får nivån i `context` använda kontots kostnadsfria versioner? */
export function isFreeGenerationModelTier(context: PricingContext = {}): boolean {
  return FREE_GENERATION_MODEL_TIERS.includes(resolveModelTier(context));
}

/** Nivåerna förvalet sänks till, i ordning, när kunden inte kan starta på förvalet Hög. */
const NEW_BUILD_FALLBACK_TIERS = ["max", "pro"] as const satisfies readonly ModelTier[];

/**
 * Förvald nivå för ett nytt bygge (H19 D3; förvalet är Hög igen sedan
 * ägarbeslutet 2026-12-11).
 *
 * Förvalet ({@link DEFAULT_MODEL_ID}, Hög) när kunden kan starta där:
 * saldot når Högs startkrav, kontot har kostnadsfria versioner kvar (H25: upp
 * till {@link FREE_GENERATION_VERSIONS}, flaggan står kvar tills den sista är
 * avräknad) och de gäller Hög,
 * kampanjbygget ingår i inbjudan, kontot är ett testkonto eller saldot är
 * okänt. Annars den högsta nivå saldot räcker till (Mellan, sedan Låg). Räcker
 * saldot inte till någon nivå blir det Hög, och den vanliga saldospärren
 * visar vad som krävs.
 *
 * Bara ett förval: ett uttryckligt val och en befintlig chatts sparade nivå
 * ändras aldrig av regeln, och grinden (`evaluateCredits`) avgör alltid.
 * `action` är det första debiterbara steget: `prompt.create` för ett nytt
 * bygge, `prompt.refine` när chatten redan har en version (import, snabbsajt).
 */
export function resolveNewBuildDefaultTier(input: {
  action?: "prompt.create" | "prompt.refine";
  balance?: number | null;
  freeGenerationAvailable?: boolean;
  campaign?: boolean;
  unlimited?: boolean;
  overrides?: CreditPriceOverrides | null;
}): ModelTier {
  const preferred = DEFAULT_MODEL_ID;
  if (input.campaign || input.unlimited) return preferred;
  if (input.freeGenerationAvailable && isFreeGenerationModelTier({ modelId: preferred })) {
    return preferred;
  }
  const balance = input.balance;
  if (typeof balance !== "number" || !Number.isFinite(balance)) return preferred;
  const action = input.action ?? "prompt.create";
  for (const tier of [preferred, ...NEW_BUILD_FALLBACK_TIERS]) {
    if (balance >= getCreditStartRequirement(action, { modelId: tier }, input.overrides)) {
      return tier;
    }
  }
  return preferred;
}

/**
 * Minsta saldo för att åtgärden ska få börja. För generering och förfining
 * (`prompt.create`, `prompt.refine`) är det startkravet, aldrig lägre än det
 * fasta priset. Övriga åtgärder kräver sitt fasta pris.
 */
export function getCreditStartRequirement(
  action: CreditAction,
  context: PricingContext = {},
  overrides?: CreditPriceOverrides | null,
): number {
  const cost = getCreditCost(action, context, overrides);
  const tier = resolveModelTier(context);
  if (action === "prompt.create") return Math.max(cost, GENERATION_START_CREDITS.promptCreate[tier]);
  if (action === "prompt.refine") return Math.max(cost, GENERATION_START_CREDITS.promptRefine[tier]);
  return cost;
}

/**
 * Priset för en åtgärd i credits.
 *
 * Ren och synkron med flit: `overrides` är redan upplösta inställningar, så
 * varje debiteringsväg kan räkna ut sitt pris utan att först nå databasen.
 * Utelämnad `overrides` ger dagens konstanter.
 */
export function getCreditCost(
  action: CreditAction,
  context: PricingContext = {},
  overrides?: CreditPriceOverrides | null,
): number {
  if (PROMPT_CREATE_ACTIONS.has(action)) {
    return tierPrice(overrides?.promptCreate, resolveModelTier(context), PROMPT_CREATE_COSTS);
  }
  if (PROMPT_REFINE_ACTIONS.has(action)) {
    return tierPrice(overrides?.promptRefine, resolveModelTier(context), PROMPT_REFINE_COSTS);
  }
  switch (action) {
    case "wizard.enrich":
      return price(overrides?.wizard, WIZARD_COST);
    case "deploy.preview":
      return price(overrides?.deployPreview, DEPLOY_COSTS.preview);
    case "deploy.production":
      return price(overrides?.deployProduction, DEPLOY_COSTS.production);
    case "audit.basic":
      return price(overrides?.auditBasic, AUDIT_COSTS.basic);
    case "audit.advanced":
      return price(overrides?.auditAdvanced, AUDIT_COSTS.advanced);
    case "openclaw.tip":
      return price(overrides?.openclawTip, OPENCLAW_TIP_COST);
    default:
      return 0;
  }
}

export function getCreditTransactionType(action: CreditAction): string {
  switch (action) {
    case "prompt.create":
      return "prompt_create";
    case "prompt.refine":
      return "prompt_refine";
    case "prompt.template":
      return "prompt_template";
    case "prompt.registry":
      return "prompt_registry";
    case "prompt.vercelTemplate":
      return "prompt_vercel_template";
    case "wizard.enrich":
      return "wizard_enrich";
    case "deploy.preview":
      return "deploy_preview";
    case "deploy.production":
      return "deploy_production";
    case "audit.basic":
      return "audit_basic";
    case "audit.advanced":
      return "audit_advanced";
    case "openclaw.tip":
      return "openclaw_tip";
    default:
      return "credit_charge";
  }
}

export function getCreditDescription(action: CreditAction, context: PricingContext = {}): string {
  const model = resolveModelTier(context);
  const modelLabel = MODEL_LABELS[model];
  switch (action) {
    case "prompt.create":
      return `Generering (${modelLabel})`;
    case "prompt.refine":
      return `Förfining (${modelLabel})`;
    case "prompt.template":
      return `Template (${modelLabel})`;
    case "prompt.registry":
      return `Registry (${modelLabel})`;
    case "prompt.vercelTemplate":
      return `Vercel-template (${modelLabel})`;
    case "wizard.enrich":
      return "Wizard-analys";
    case "deploy.preview":
      return "Deploy (preview)";
    case "deploy.production":
      return "Deploy (produktion)";
    case "audit.basic":
      return "Audit (basic)";
    case "audit.advanced":
      return "Audit (advanced)";
    case "openclaw.tip":
      return "AI-tip (Alina)";
    default:
      return "Kreditdrag";
  }
}

export function getActionLabel(action: CreditAction): string {
  switch (action) {
    case "prompt.create":
    case "prompt.template":
    case "prompt.registry":
    case "prompt.vercelTemplate":
      return "en generering";
    case "prompt.refine":
      return "en förfining";
    case "wizard.enrich":
      return "en wizard-analys";
    case "deploy.preview":
      return "en preview-deploy";
    case "deploy.production":
      return "en production-deploy";
    case "audit.basic":
    case "audit.advanced":
      return "en audit";
    case "openclaw.tip":
      return "ett AI-tips";
    default:
      return "denna åtgärd";
  }
}
