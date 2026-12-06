"use client";

import type { Dispatch, SetStateAction } from "react";
import { useCallback, useLayoutEffect, useState } from "react";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import { getCreditCost, resolveNewBuildDefaultTier } from "@/lib/credits/pricing";
import type { ModelTier } from "@/lib/validations/chat-schemas";

type Params = {
  chatId: string | null;
  templateId: string | null;
  buildMethod: string | null;
  /** Kontot ur auth-storen; `null` för en gäst eller innan kontot är känt. */
  user?: { diamonds: number; freeGenerationAvailable?: boolean; isAdmin?: boolean } | null;
  isAuthInitialized: boolean;
  selectedModelTier: ModelTier;
  setSelectedModelTier: Dispatch<SetStateAction<ModelTier>>;
};

/**
 * Förvald nivå för ett nytt bygge (ägarbeslut 2026-12-06, H19 D3).
 *
 * Så länge byggaren saknar chatt sätts nivån av `resolveNewBuildDefaultTier`
 * utifrån saldot och kontot som klienten redan har: Hög när kunden kan starta
 * på Hög, annars den högsta nivå saldot räcker till. En mall börjar med ett
 * fast drag, så då gäller den första ändringens startkrav efter mallens pris.
 *
 * Kundens eget val (`setCustomerModelTier`) ändras aldrig, och en befintlig
 * chatt behåller sin sparade nivå (`useBuilderGenerationPreferences`). Valet
 * glöms först när byggaren går tillbaka till ett nytt bygge. Servern är alltid
 * grinden; det här är bara förvalet.
 *
 * `isNewBuildTierReady` är falskt tills förvalet hunnit sättas från det färska
 * kontot, så att mallimporten och det guidade bygget inte startar på en nivå
 * och sedan en gång till på en annan.
 */
export function useNewBuildDefaultTier({
  chatId,
  templateId,
  buildMethod,
  user,
  isAuthInitialized,
  selectedModelTier,
  setSelectedModelTier,
}: Params) {
  const [previousChatId, setPreviousChatId] = useState(chatId);
  const [customerChose, setCustomerChose] = useState(false);
  if (previousChatId !== chatId) {
    setPreviousChatId(chatId);
    if (!chatId) setCustomerChose(false);
  }

  const account = user ?? null;
  const accountKnown = isAuthInitialized || account !== null;
  const firstStep = templateId ? "prompt.refine" : "prompt.create";
  const templateCost = templateId
    ? getCreditCost("prompt.template", { modelId: DEFAULT_MODEL_TIER })
    : 0;
  const target =
    chatId || !accountKnown
      ? null
      : resolveNewBuildDefaultTier({
          action: firstStep,
          balance: account ? account.diamonds - templateCost : null,
          freeGenerationAvailable: account?.freeGenerationAvailable === true,
          campaign: buildMethod === "kostnadsfri",
          unlimited: account?.isAdmin === true,
        });

  useLayoutEffect(() => {
    if (!target || customerChose) return;
    setSelectedModelTier(target);
  }, [chatId, target, customerChose, setSelectedModelTier]);

  const setCustomerModelTier = useCallback<Dispatch<SetStateAction<ModelTier>>>(
    (value) => {
      setCustomerChose(true);
      setSelectedModelTier(value);
    },
    [setSelectedModelTier],
  );

  // Ett sparat konto i webbläsaren ger förvalet direkt, men ett bygge som
  // startar av sig självt väntar på det färska kontot från servern.
  const isNewBuildTierReady =
    Boolean(chatId) ||
    (isAuthInitialized && target !== null && (customerChose || selectedModelTier === target));

  return { setCustomerModelTier, isNewBuildTierReady, newBuildDefaultTier: target };
}
