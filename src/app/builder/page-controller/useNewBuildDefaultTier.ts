"use client";

import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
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
  /**
   * Hämtar kontot igen (auth-storens `refreshAccount`). Ett tillfälligt fel får
   * inte logga ut kunden; förvalet räknas då på det senast kända kontot.
   */
  refreshAccount: () => Promise<void>;
  selectedModelTier: ModelTier;
  setSelectedModelTier: Dispatch<SetStateAction<ModelTier>>;
};

/**
 * Förvald nivå för ett nytt bygge (H19 D3; förvalet är Hög igen sedan
 * ägarbeslutet 2026-12-11).
 *
 * Så länge byggaren saknar chatt sätts nivån av `resolveNewBuildDefaultTier`
 * utifrån saldot och kontot som klienten redan har: Hög när kunden kan starta
 * på Hög, annars den högsta nivå saldot räcker till. En mall börjar med ett
 * fast drag, så då gäller den första ändringens startkrav efter mallens pris.
 *
 * Kundens eget val (`setCustomerModelTier`) ändras aldrig, och en befintlig
 * chatt behåller sin sparade nivå (`useBuilderGenerationPreferences`). Valet
 * glöms först när byggaren går tillbaka till ett nytt bygge, antingen för att
 * chatten släpps eller för att kunden trycker «Ny» (`resetNewBuildTier`).
 *
 * Auth-storen hämtar kontot när byggaren monteras och uppdateras inte efter
 * ett bygge. Saldot och kontots gratisversioner kan alltså vara inaktuella
 * när byggaren går tillbaka till ett nytt bygge, så kontot hämtas igen och
 * förvalet väntar på svaret. Misslyckas hämtningen (nätverksfel eller 5xx)
 * räknas förvalet på det senast kända kontot, eller Hög om inget konto är känt.
 * Servern är alltid grinden; det här är bara förvalet.
 *
 * Förvalet räknas med standardpriserna i `pricing.ts`, inte med en prislista
 * som admin satt; grinden räknar med den.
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
  refreshAccount,
  selectedModelTier,
  setSelectedModelTier,
}: Params) {
  const [previousChatId, setPreviousChatId] = useState(chatId);
  const [customerChose, setCustomerChose] = useState(false);
  // Varje gång byggaren går tillbaka till ett nytt bygge räknas `refreshRequest`
  // upp; kontot räknas som inaktuellt tills just den hämtningen är klar.
  const [refreshRequest, setRefreshRequest] = useState(0);
  const [refreshDone, setRefreshDone] = useState(0);
  if (previousChatId !== chatId) {
    setPreviousChatId(chatId);
    if (!chatId) {
      setCustomerChose(false);
      setRefreshRequest((request) => request + 1);
    }
  }

  useEffect(() => {
    if (refreshRequest === 0) return;
    let current = true;
    refreshAccount()
      .catch(() => {})
      .finally(() => {
        if (current) setRefreshDone(refreshRequest);
      });
    return () => {
      current = false;
    };
  }, [refreshRequest, refreshAccount]);

  const account = user ?? null;
  const accountKnown = (isAuthInitialized || account !== null) && refreshDone === refreshRequest;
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

  /** «Ny»: glöm kundens val och sätt förvalet igen från ett nyhämtat konto. */
  const resetNewBuildTier = useCallback(() => {
    setCustomerChose(false);
    setRefreshRequest((request) => request + 1);
  }, []);

  // Ett sparat konto i webbläsaren ger förvalet direkt, men ett bygge som
  // startar av sig självt väntar på det färska kontot från servern.
  const isNewBuildTierReady =
    Boolean(chatId) ||
    (isAuthInitialized && target !== null && (customerChose || selectedModelTier === target));

  return {
    setCustomerModelTier,
    resetNewBuildTier,
    isNewBuildTierReady,
    newBuildDefaultTier: target,
    /**
     * SM-144: the level the customer chose for a new build, or `null` while
     * it is the default. A saved draft keeps only this, so the default is
     * computed again from the account after login instead of being frozen.
     */
    customerModelTier: !chatId && customerChose ? selectedModelTier : null,
  };
}
