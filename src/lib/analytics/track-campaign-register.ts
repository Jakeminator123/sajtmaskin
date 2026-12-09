import { after } from "next/server";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import { recordPageView } from "@/lib/db/services/analytics";
import type { CampaignRegisterIntent } from "@/lib/kostnadsfri/campaign-account";
import { campaignRegisterEventPath, type CampaignRegisterStage } from "./campaign-register-events";

/**
 * Registrerar ett steg i kampanjkontots registrering (se
 * `campaign-register-events.ts`). Skrivningen körs med `after()` när svaret är
 * skickat och alla fel fångas här, så mätningen aldrig stör registreringen.
 * Bara sökväg, gästsession och kampanjkontots id sparas.
 */
export function trackCampaignRegister(
  request: Request,
  stage: CampaignRegisterStage,
  intent: CampaignRegisterIntent | null,
  campaignUserId: string,
): void {
  try {
    const sessionId = getSessionIdFromRequest(request) ?? undefined;
    const path = campaignRegisterEventPath(stage, intent);
    after(async () => {
      try {
        await recordPageView(path, sessionId, campaignUserId);
      } catch (error) {
        console.warn(
          "[campaign-register] Kunde inte registrera steget:",
          stage,
          error instanceof Error ? error.name : "unknown",
        );
      }
    });
  } catch (error) {
    // `after()` kastar utanför en request (t.ex. i tester).
    console.warn(
      "[campaign-register] Steget mättes inte:",
      stage,
      error instanceof Error ? error.name : "unknown",
    );
  }
}
