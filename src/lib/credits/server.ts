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
  getCreditTransactionType,
  type CreditAction,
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
  "prompt.create":
    "Skapa ett konto eller logga in för att generera. Ditt konto får en kostnadsfri första generering.",
  "prompt.refine":
    "Logga in för att fortsätta bygga. Ditt konto får en kostnadsfri första generering.",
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
  cost: number;
  reason: string | null;
  user: User | null;
  isTest: boolean;
  usingFreeGeneration: boolean;
  campaignBenefit: KostnadsfriCampaignBenefit | null;
  campaignProject: boolean;
  usingExistingEntitlement: boolean;
  failureType?: "auth" | "insufficient" | "campaign_verifying";
  currentBalance?: number;
};

async function evaluateCredits(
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
  } = {},
): Promise<CreditsEvaluation> {
  const pricing = await resolvePricingSettings();
  const cost = getCreditCost(action, context, pricing.creditActionPrices);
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
    // claim. Version settlement locks the user row, grants the entitlement to
    // at most one completed version, and rejects a concurrent paid loser when
    // the freshly locked balance cannot cover its calculated usage.
    const usingFreeGeneration =
      !isTest &&
      options.allowFreeGeneration === true &&
      !campaignPolicy &&
      VERSION_SETTLED_GENERATION_ACTIONS.has(action) &&
      user.free_generation_available;
    const canProceed =
      isTest ||
      Boolean(campaignBenefit) ||
      usingFreeGeneration ||
      usingExistingEntitlement ||
      user.diamonds >= cost;
    const awaitingCampaignVerification = (campaignPolicy?.quickVerifying ?? 0) > 0;
    return {
      allowed: canProceed,
      cost,
      reason: canProceed
        ? null
        : awaitingCampaignVerification
          ? "Ett pågående byggförslag verifieras. Försök igen när det är klart."
          : `Du behöver minst ${cost} credits för ${getActionLabel(action)}. Du har ${user.diamonds} credits.`,
      user,
      isTest,
      usingFreeGeneration,
      campaignBenefit,
      campaignProject: Boolean(campaignPolicy),
      usingExistingEntitlement,
      failureType: canProceed ? undefined : awaitingCampaignVerification ? "campaign_verifying" : "insufficient",
      currentBalance: user.diamonds,
    };
  }

  return {
    allowed: false,
    cost,
    reason: AUTH_REQUIRED_MESSAGES[action] || "Du måste vara inloggad för att fortsätta.",
    user: null,
    isTest: false,
    usingFreeGeneration: false,
    campaignBenefit: null,
    campaignProject: false,
    usingExistingEntitlement: false,
    failureType: "auth",
  };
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
      campaignBenefit: KostnadsfriCampaignBenefit | null;
      campaignProject: boolean;
      usingExistingEntitlement: boolean;
      /**
       * Charge the credits. Pass `{ rejectIfNegative: true }` from charge-FIRST
       * call sites so a raced/insufficient debit throws `InsufficientCreditsError`
       * (before anything is delivered) instead of writing a negative balance.
       * Charge-AFTER call sites should omit it (overdraft-tolerant, so an
       * already-delivered charge is never silently dropped).
       */
      commit: (options?: { rejectIfNegative?: boolean }) => Promise<void>;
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
    const response = NextResponse.json(
      {
        success: false,
        error: evaluation.reason || "Du kan inte fortsätta.",
        requiresAuth: evaluation.failureType === "auth",
        insufficientCredits: evaluation.failureType === "insufficient",
        required: evaluation.failureType === "insufficient" ? evaluation.cost : undefined,
        current: evaluation.currentBalance,
      },
      { status },
    );
    return { ok: false, cost: evaluation.cost, response };
  }

  const commit = async (commitOptions?: { rejectIfNegative?: boolean }) => {
    if (
      evaluation.isTest ||
      evaluation.campaignBenefit ||
      evaluation.usingFreeGeneration ||
      evaluation.usingExistingEntitlement ||
      evaluation.cost <= 0
    )
      return;
    await createTransaction(
      evaluation.user!.id,
      getCreditTransactionType(action),
      -evaluation.cost,
      getCreditDescription(action, context),
      undefined,
      undefined,
      {
        ...commitOptions,
        idempotencyKey: options.idempotencyKey,
      },
    );
  };

  const refund = async () => {
    if (
      evaluation.isTest ||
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
    campaignBenefit: evaluation.campaignBenefit,
    campaignProject: evaluation.campaignProject,
    usingExistingEntitlement: evaluation.usingExistingEntitlement,
    commit,
    refund,
  };
}
