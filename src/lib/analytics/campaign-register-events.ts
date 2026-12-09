/**
 * Registrering av kampanjkonton som händelser i `page_views` (ägarbeslut
 * 2026-12-08: kunden registrerar sig när hen laddar ner eller publicerar).
 *
 * Samma mönster som nedladdningarna (`site-download-events.ts`): servern
 * skriver en rad med en reserverad sökväg, och webbläsarens sidvisningsbeacon
 * (`POST /api/analytics`) får aldrig skriva dem. `visad` skrivs när
 * registreringsrutan öppnas från en nedladdning, GitHub-export eller
 * publicering; `klar` när projekten har flyttats till kundens eget konto;
 * `aterupptagen` när byggaren har fortsatt med åtgärden efter registreringen.
 *
 * Radens `user_id` är alltid kampanjkontot som registreras, i alla tre steg
 * (trattloggen 2026-12-08). Kampanjkontots e-post pekar ut inbjudan
 * (`kostnadsfriCampaignEmail`), så admins tratt kan knyta raden till mejlet.
 *
 * Inga Node- eller serverberoenden: säker att importera överallt.
 */
import {
  CAMPAIGN_REGISTER_INTENTS,
  type CampaignRegisterIntent,
} from "@/lib/kostnadsfri/campaign-account";

export const CAMPAIGN_REGISTER_PATH_PREFIX = "/registrering-kampanj";

const INTENT_SEGMENT: Readonly<Record<CampaignRegisterIntent, string>> = {
  download: "ladda-ner",
  github: "github",
  publish: "publicera",
};

export const CAMPAIGN_REGISTER_STAGES = ["visad", "klar", "aterupptagen"] as const;
export type CampaignRegisterStage = (typeof CAMPAIGN_REGISTER_STAGES)[number];

/** T.ex. `/registrering-kampanj/visad/ladda-ner`; `klar` utan åtgärd när den är okänd. */
export function campaignRegisterEventPath(
  stage: CampaignRegisterStage,
  intent: CampaignRegisterIntent | null,
): string {
  const base = `${CAMPAIGN_REGISTER_PATH_PREFIX}/${stage}`;
  return intent ? `${base}/${INTENT_SEGMENT[intent]}` : base;
}

/** Läser tillbaka en sparad sökväg; null för allt som inte är ett känt steg. */
export function parseCampaignRegisterEventPath(
  path: string,
): { stage: CampaignRegisterStage; intent: CampaignRegisterIntent | null } | null {
  const [empty, prefix, stage, segment, ...rest] = path.split("/");
  if (empty !== "" || `/${prefix}` !== CAMPAIGN_REGISTER_PATH_PREFIX || rest.length > 0) return null;
  if (!(CAMPAIGN_REGISTER_STAGES as readonly string[]).includes(stage)) return null;
  if (segment === undefined || segment === "") {
    return { stage: stage as CampaignRegisterStage, intent: null };
  }
  const intent = CAMPAIGN_REGISTER_INTENTS.find((candidate) => INTENT_SEGMENT[candidate] === segment);
  return intent ? { stage: stage as CampaignRegisterStage, intent } : null;
}

/** Reserverad för servern: hela `/registrering-kampanj`-trädet. */
export function isReservedCampaignRegisterPath(path: string): boolean {
  return (
    path === CAMPAIGN_REGISTER_PATH_PREFIX || path.startsWith(`${CAMPAIGN_REGISTER_PATH_PREFIX}/`)
  );
}
