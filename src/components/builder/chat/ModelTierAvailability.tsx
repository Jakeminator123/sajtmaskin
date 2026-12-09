"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { CanonicalModelId } from "@/lib/models/catalog";

const NO_UNAVAILABLE_TIERS: readonly CanonicalModelId[] = [];

const ModelTierAvailabilityContext = createContext<readonly CanonicalModelId[]>(NO_UNAVAILABLE_TIERS);

/**
 * Nivåer som saknas i miljön (t.ex. Claude-nivåerna utan `ANTHROPIC_API_KEY`).
 * Builder-layouten räknar ut listan på servern; utan provider är allt tillgängligt.
 */
export function ModelTierAvailabilityProvider({
  unavailableTiers,
  children,
}: {
  unavailableTiers: readonly CanonicalModelId[];
  children: ReactNode;
}) {
  return (
    <ModelTierAvailabilityContext.Provider value={unavailableTiers}>
      {children}
    </ModelTierAvailabilityContext.Provider>
  );
}

export function useUnavailableModelTiers(): readonly CanonicalModelId[] {
  return useContext(ModelTierAvailabilityContext);
}
