import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ModelTierAvailabilityProvider } from "@/components/builder/chat/ModelTierAvailability";
import { getUnavailableModelTiers } from "@/lib/models/tier-availability";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function BuilderLayout({ children }: { children: ReactNode }) {
  // Bara nivå-id:n når klienten, aldrig nyckeln.
  return (
    <ModelTierAvailabilityProvider unavailableTiers={getUnavailableModelTiers()}>
      {children}
    </ModelTierAvailabilityProvider>
  );
}
