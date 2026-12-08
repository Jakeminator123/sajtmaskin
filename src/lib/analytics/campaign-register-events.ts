/**
 * Registrering av kampanjkonton som händelser i `page_views` (ägarbeslut
 * 2026-12-08: kunden registrerar sig när hen laddar ner eller publicerar).
 *
 * Samma mönster som nedladdningarna (`site-download-events.ts`): servern
 * skriver en rad med en reserverad sökväg, och webbläsarens sidvisningsbeacon
 * (`POST /api/analytics`) får aldrig skriva dem. `visad` skrivs när
 * registreringsrutan öppnas från en nedladdning, GitHub-export eller
 * publicering; `klar` när projekten har flyttats till kundens eget konto.
 *
 * Inga Node- eller serverberoenden: säker att importera överallt.
 */
import type { CampaignRegisterIntent } from "@/lib/kostnadsfri/campaign-account";

export const CAMPAIGN_REGISTER_PATH_PREFIX = "/registrering-kampanj";

const INTENT_SEGMENT: Readonly<Record<CampaignRegisterIntent, string>> = {
  download: "ladda-ner",
  github: "github",
  publish: "publicera",
};

export type CampaignRegisterStage = "visad" | "klar";

/** T.ex. `/registrering-kampanj/visad/ladda-ner`; `klar` utan åtgärd när den är okänd. */
export function campaignRegisterEventPath(
  stage: CampaignRegisterStage,
  intent: CampaignRegisterIntent | null,
): string {
  const base = `${CAMPAIGN_REGISTER_PATH_PREFIX}/${stage}`;
  return intent ? `${base}/${INTENT_SEGMENT[intent]}` : base;
}

/** Reserverad för servern: hela `/registrering-kampanj`-trädet. */
export function isReservedCampaignRegisterPath(path: string): boolean {
  return (
    path === CAMPAIGN_REGISTER_PATH_PREFIX || path.startsWith(`${CAMPAIGN_REGISTER_PATH_PREFIX}/`)
  );
}
