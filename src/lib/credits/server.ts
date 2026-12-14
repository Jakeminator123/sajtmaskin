import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { createTransaction, getTransactionByIdempotency } from "@/lib/db/services/transactions";
import { resolvePricingSettings } from "@/lib/db/services/pricing-settings";
import { isTestUser } from "@/lib/db/services/users";
import type { User } from "@/lib/db/services/shared";
import {
  getKostnadsfriCampaignPolicy,
  type KostnadsfriCampaignBenefit,
  type KostnadsfriCampaignRequestedPhase,
} from "@/lib/db/services/kostnadsfri-campaign";
import {
  campaignAccountBlockedBody,
  isCampaignAccountProvider,
} from "@/lib/kostnadsfri/campaign-account";
import {
  getActionLabel,
  getCreditCost,
  getCreditDescription,
  getCreditStartRequirement,
  getCreditTransactionType,
  FREE_GENERATION_ACCOUNT_PROMISE,
  isFreeGenerationModelTier,
  type CreditAction,
  type CreditPriceOverrides,
  type PricingContext,
} from "./pricing";

const VERSION_SETTLED_GENERATION_ACTIONS = new Set<CreditAction>([
  "prompt.create",
  "prompt.refine",
]);

/** Hosting a site needs a saved account (kampanjkonto, ägarbeslut 2026-10-17). */
const CAMPAIGN_ACCOUNT_BLOCKED_ACTIONS = new Set<CreditAction>([
  "deploy.preview",
  "deploy.production",
]);

const AUTH_REQUIRED_MESSAGES: Partial<Record<CreditAction, string>> = {
  "prompt.create": `Skapa ett konto eller logga in för att generera. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
  "prompt.refine": `Logga in för att fortsätta bygga. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
  "prompt.template": "Skapa ett konto eller logga in för att använda templaten.",
  "prompt.registry": "Skapa ett konto eller logga in för att generera från komponenten.",
  "prompt.vercelTemplate": "Skapa ett konto eller logga in för att använda templaten.",
  "wizard.enrich": "Du måste vara inloggad för att använda wizard-läget.",
  "audit.basic": "Du måste vara inloggad för att använda audit-funktionen.",
  "audit.advanced": "Du måste vara inloggad för att använda audit-funktionen.",
  "deploy.preview": "Du måste vara inloggad för att deploya.",
  "deploy.production": "Du måste vara inloggad för att deploya.",
  "openclaw.tip": "Du måste vara inloggad för att använda AI-tips.",
};

/**
 * Saldo efter en debitering som servern redan har beslutat.
 * Klienten får inte räkna baklänges från sitt eget pris — det kan vara stale.
 */
export function remainingCreditsAfterCharge(input: {
  diamonds: number;
  cost: number;
  charged: boolean;
}): number {
  if (!input.charged) return input.diamonds;
  return Math.max(0, input.diamonds - input.cost);
}

export type CreditsEvaluation = {
  allowed: boolean;
  /** Fast pris som `commit` drar när åtgärden inte avräknas mot en version. */
  cost: number;
  /** Minsta saldo för att få börja; för generering och förfining startkravet (H03). */
  required: number;
  reason: string | null;
  user: User | null;
  isTest: boolean;
  usingFreeGeneration: boolean;
  /** Nivån tillåter kontots kostnadsfria versioner (Låg, Mellan och Hög; H03, H19, H25). */
  freeGenerationTierAllowed: boolean;
  campaignBenefit: KostnadsfriCampaignBenefit | null;
  campaignProject: boolean;
  usingExistingEntitlement: boolean;
  failureType?: "auth" | "insufficient" | "campaign_verifying";
  currentBalance?: number;
  /** Prislistan grinden räknade med (`resolvePricingSettings`), för samma tal utan en ny läsning. */
  creditActionPrices: CreditPriceOverrides;
};

/**
 * Grindens beslut: startkrav, gratisnivåer och spärren för negativt saldo.
 * `prepareCredits` och informationsrouten `/api/credits/check` delar det, så
 * reglerna definieras bara här.
 */
export async function evaluateCredits(
  req: Request,
  action: CreditAction,
  context: PricingContext = {},
  options: {
    sessionId?: string | null;
    allowFreeGeneration?: boolean;
    idempotencyKey?: string | null;
    campaignProjectId?: string | null;
    campaignPhase?: KostnadsfriCampaignRequestedPhase;
    campaignChatId?: string | null;
    /**
     * Körningen drar bara det fasta priset och avräknas aldrig mot en version
     * (planläget). Grinden kräver då det fasta priset, inte byggets startkrav.
     */
    fixedPriceOnly?: boolean;
    /**
     * Körningen är en av de två bokade gratis reparationerna av en version
     * med undantag (ägarbeslut 2026-12-12, «ja 2»; bokningen svarade `free`).
     * Den kräver inget saldo, som i den manuella reparationsrutten, och
     * `commit` drar aldrig det fasta priset, inte heller när turen slutar
     * utan version (granskarbeslut 2026-12-12 på Jakobs uttryckliga
     * delegation, antaget av Jakob samma dag). Inloggning, kontolåset och
     * kampanjens prövning står kvar. Ingen annan körning får sätta den.
     */
    startRequirementWaived?: boolean;
  } = {},
): Promise<CreditsEvaluation> {
  const pricing = await resolvePricingSettings();
  const cost = getCreditCost(action, context, pricing.creditActionPrices);
  const required = options.fixedPriceOnly
    ? cost
    : getCreditStartRequirement(action, context, pricing.creditActionPrices);
  const user = await getCurrentUser(req);

  if (user) {
    const isTest = isTestUser(user);
    const campaignPolicy =
      !isTest && options.campaignProjectId && options.campaignPhase
        ? await getKostnadsfriCampaignPolicy({
            projectId: options.campaignProjectId,
            userId: user.id,
            sessionId: options.sessionId,
            phase: options.campaignPhase,
            chatId: options.campaignChatId,
            // Kampanjens gratisbyggen gäller bara Låg, Mellan och Hög, på alla
            // vägar (ägarbeslut 2026-12-07). Extra hög och Super prissätts som vanligt.
            modelTier: context.modelId,
          })
        : null;
    const campaignBenefit = campaignPolicy?.benefit ?? null;
    const idempotencyKey = options.idempotencyKey?.trim() || null;
    const usingExistingEntitlement = idempotencyKey
      ? Boolean(
          await getTransactionByIdempotency(
            user.id,
            getCreditTransactionType(action),
            idempotencyKey,
          ),
        )
      : false;
    // This is a preliminary request gate, not the authoritative entitlement
    // claim. Version settlement locks the user row and grants the entitlement
    // to at most FREE_GENERATION_VERSIONS completed versions (H25); the flag
    // stays true until the last of them is settled, so a change right after
    // the free build still passes here on a zero balance. A paid version whose
    // usage exceeds the locked balance is charged down to
    // -GENERATION_OVERDRAFT_CREDITS and the rest is written off (ägarbeslut E3
    // 2026-12-06).
    const freeGenerationTierAllowed = isFreeGenerationModelTier(context);
    const usingFreeGeneration =
      !isTest &&
      options.allowFreeGeneration === true &&
      !campaignPolicy &&
      VERSION_SETTLED_GENERATION_ACTIONS.has(action) &&
      freeGenerationTierAllowed &&
      user.free_generation_available;
    // Ett saldo under noll kommer från ett bygge som gick klart över saldot.
    // Inget nytt drag får börja förrän kontot fyllts på; ett återförsök av en
    // redan betald begäran (idempotensnyckel) räknas inte som nytt. En bokad
    // gratis reparation kräver inget saldo, alltså inte heller ett positivt.
    const startRequirementWaived = options.startRequirementWaived === true;
    const negativeBalance =
      !isTest &&
      !startRequirementWaived &&
      !usingExistingEntitlement &&
      user.diamonds < 0 &&
      (required > 0 || VERSION_SETTLED_GENERATION_ACTIONS.has(action));
    const canProceed =
      !negativeBalance &&
      (isTest ||
        startRequirementWaived ||
        Boolean(campaignBenefit) ||
        usingFreeGeneration ||
        usingExistingEntitlement ||
        user.diamonds >= required);
    const awaitingCampaignVerification = (campaignPolicy?.quickVerifying ?? 0) > 0;
    const freeTierHint =
      VERSION_SETTLED_GENERATION_ACTIONS.has(action) &&
      options.allowFreeGeneration === true &&
      !campaignPolicy &&
      !freeGenerationTierAllowed &&
      user.free_generation_available
        ? " Kontots kostnadsfria versioner gäller nivåerna Låg, Mellan och Hög."
        : "";
    return {
      allowed: canProceed,
      cost,
      required,
      reason: canProceed
        ? null
        : negativeBalance
          ? `Ditt saldo är ${user.diamonds} credits efter förra bygget. Fyll på för att fortsätta.`
          : awaitingCampaignVerification
            ? "Ett pågående byggförslag verifieras. Försök igen när det är klart."
            : `Du behöver minst ${required} credits för ${getActionLabel(action)}. Du har ${user.diamonds} credits.${freeTierHint}`,
      user,
      isTest,
      usingFreeGeneration,
      freeGenerationTierAllowed,
      campaignBenefit,
      campaignProject: Boolean(campaignPolicy),
      usingExistingEntitlement,
      failureType: canProceed ? undefined : awaitingCampaignVerification ? "campaign_verifying" : "insufficient",
      currentBalance: user.diamonds,
      creditActionPrices: pricing.creditActionPrices,
    };
  }

  return {
    allowed: false,
    cost,
    required,
    reason: AUTH_REQUIRED_MESSAGES[action] || "Du måste vara inloggad för att fortsätta.",
    user: null,
    isTest: false,
    usingFreeGeneration: false,
    freeGenerationTierAllowed: isFreeGenerationModelTier(context),
    campaignBenefit: null,
    campaignProject: false,
    usingExistingEntitlement: false,
    failureType: "auth",
    creditActionPrices: pricing.creditActionPrices,
  };
}

/**
 * Om ett kreditavslag gäller ett kampanjprojekt, för en körning som inte
 * prövades mot kampanjen. En ren läsning som bara styr fältet i 402-svaret:
 * går den inte att göra står avslaget kvar utan fältet.
 */
async function isRefusalInCampaignProject(
  projectId: string | null | undefined,
  user: User | null,
): Promise<boolean> {
  if (!projectId || !user) return false;
  try {
    const { isKostnadsfriCampaignProject } = await import(
      "@/lib/db/services/kostnadsfri-campaign-project"
    );
    return await isKostnadsfriCampaignProject(projectId, user.id);
  } catch (error) {
    console.error("[credits] Kunde inte läsa om avslaget gäller ett kampanjprojekt:", error);
    return false;
  }
}

export type PreparedCredits =
  | {
      ok: true;
      cost: number;
      action: CreditAction;
      context: PricingContext;
      user: User;
      isTest: boolean;
      usingFreeGeneration: boolean;
      /** False på Extra hög och Super: versionen får inte ta någon av kontots gratisversioner. */
      freeGenerationTierAllowed: boolean;
      campaignBenefit: KostnadsfriCampaignBenefit | null;
      campaignProject: boolean;
      usingExistingEntitlement: boolean;
      /** Prislistan grinden räknade med; skicka den vidare i stället för att läsa den igen. */
      creditActionPrices: CreditPriceOverrides;
      /**
       * Charge the fixed price. Pass `{ rejectIfNegative: true }` so a
       * raced/insufficient debit throws `InsufficientCreditsError` instead of
       * writing a negative balance: fixed charges never overdraw (H03, ägarbeslut
       * 2026-12-06). Only version settlement may go below zero, by at most
       * `GENERATION_OVERDRAFT_CREDITS`. Omitting the option keeps the old
       * overdraft-tolerant debit.
       *
       * `idempotencyKey` ties this one charge to its order when the key is
       * not known until after the gate (a build order's receipt): the same
       * key is charged once. The gate's own `idempotencyKey` takes precedence.
       */
      commit: (options?: { rejectIfNegative?: boolean; idempotencyKey?: string | null }) => Promise<void>;
      /** Reverse a previously committed fixed charge. */
      refund: () => Promise<void>;
    }
  | { ok: false; cost: number; response: Response };

export async function prepareCredits(
  req: Request,
  action: CreditAction,
  context: PricingContext = {},
  options: {
    sessionId?: string | null;
    allowFreeGeneration?: boolean;
    idempotencyKey?: string | null;
    campaignProjectId?: string | null;
    campaignPhase?: KostnadsfriCampaignRequestedPhase;
    campaignChatId?: string | null;
    fixedPriceOnly?: boolean;
    /**
     * Projektet för en körning som medvetet inte prövas mot kampanjen
     * (planläget skickar inget `campaignProjectId`). Används bara för att
     * märka ett kreditavslag med `campaignProject`; det påverkar aldrig om
     * körningen får börja eller vad den kostar.
     */
    campaignRefusalProjectId?: string | null;
    /** Se `evaluateCredits`: bara en bokad gratis reparation av en version med undantag. */
    startRequirementWaived?: boolean;
  } = {},
): Promise<PreparedCredits> {
  const evaluation = await evaluateCredits(req, action, context, options);

  if (
    evaluation.user &&
    CAMPAIGN_ACCOUNT_BLOCKED_ACTIONS.has(action) &&
    isCampaignAccountProvider(evaluation.user.provider)
  ) {
    return {
      ok: false,
      cost: evaluation.cost,
      response: NextResponse.json(campaignAccountBlockedBody("publish"), { status: 403 }),
    };
  }

  if (!evaluation.allowed) {
    const status = evaluation.failureType === "auth" ? 401 : evaluation.failureType === "campaign_verifying" ? 409 : 402;
    const refusedInCampaignProject =
      evaluation.failureType === "insufficient" &&
      (evaluation.campaignProject ||
        (await isRefusalInCampaignProject(options.campaignRefusalProjectId, evaluation.user)));
    const response = NextResponse.json(
      {
        success: false,
        error: evaluation.reason || "Du kan inte fortsätta.",
        requiresAuth: evaluation.failureType === "auth",
        insufficientCredits: evaluation.failureType === "insufficient",
        required: evaluation.failureType === "insufficient" ? evaluation.required : undefined,
        current: evaluation.currentBalance,
        // H25: byggaren öppnar köpvägen på ett kreditavslag. I ett
        // kampanjprojekt ska avslaget visas som före H25 (bara beskedet), så
        // svaret säger att det gäller ett sådant. Fältet saknas annars.
        campaignProject: refusedInCampaignProject ? true : undefined,
      },
      { status },
    );
    return { ok: false, cost: evaluation.cost, response };
  }

  // Återbetalningen bär samma nyckel som debiteringen den lämnar tillbaka
  // (typen skiljer dem i det unika indexet). Ett nytt försök efter ett fel
  // ger då samma rad, aldrig en andra återbetalning (G10, bugglistan F-11).
  let committedIdempotencyKey: string | null = null;

  // En bokad gratis reparation kostar alltid 0, också utan version; den
  // gamla fasta regeln för `prompt.refine` (H20) gäller inte den.
  const freeRepair = options.startRequirementWaived === true;
  const commit = async (commitOptions?: { rejectIfNegative?: boolean; idempotencyKey?: string | null }) => {
    if (
      evaluation.isTest ||
      freeRepair ||
      evaluation.campaignBenefit ||
      evaluation.usingFreeGeneration ||
      evaluation.usingExistingEntitlement ||
      evaluation.cost <= 0
    )
      return;
    const idempotencyKey = options.idempotencyKey ?? commitOptions?.idempotencyKey;
    await createTransaction(
      evaluation.user!.id,
      getCreditTransactionType(action),
      -evaluation.cost,
      getCreditDescription(action, context),
      undefined,
      undefined,
      {
        ...commitOptions,
        idempotencyKey,
      },
    );
    committedIdempotencyKey = idempotencyKey?.trim() || null;
  };

  const refund = async () => {
    if (
      evaluation.isTest ||
      freeRepair ||
      evaluation.campaignBenefit ||
      evaluation.usingFreeGeneration ||
      evaluation.usingExistingEntitlement ||
      evaluation.cost <= 0
    )
      return;
    await createTransaction(
      evaluation.user!.id,
      `${getCreditTransactionType(action)}_refund`,
      evaluation.cost,
      `Återbetalning: ${getCreditDescription(action, context)}`,
      undefined,
      undefined,
      { idempotencyKey: committedIdempotencyKey },
    );
  };

  return {
    ok: true,
    cost: evaluation.cost,
    action,
    context,
    user: evaluation.user!,
    isTest: evaluation.isTest,
    usingFreeGeneration: evaluation.usingFreeGeneration,
    freeGenerationTierAllowed: evaluation.freeGenerationTierAllowed,
    campaignBenefit: evaluation.campaignBenefit,
    campaignProject: evaluation.campaignProject,
    usingExistingEntitlement: evaluation.usingExistingEntitlement,
    creditActionPrices: evaluation.creditActionPrices,
    commit,
    refund,
  };
}
