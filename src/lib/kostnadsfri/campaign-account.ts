/**
 * Kampanjkonto (ägarbeslut 2026-10-17, `docs/decisions/README.md`): ett korrekt
 * lösenord från en kostnadsfri-länk loggar in i ett konto som hör till sidan.
 * Samma lösenord når samma konto tills kunden sparar det med egen e-post eller
 * Google; då flyttas projekten och lösenordet slutar logga in.
 *
 * Klientsäker modul: inga server- eller Node-beroenden.
 */

export const KOSTNADSFRI_CAMPAIGN_PROVIDER = "kostnadsfri";
export const KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER = "kostnadsfri_claimed";
export const CAMPAIGN_ACCOUNT_UNCLAIMED_CODE = "campaign_account_unclaimed";

/**
 * Pågående registrering av ett kampanjkonto i den här webbläsaren, bundet till
 * inbjudans slug. Bär också åtgärden kunden startade (ladda ner, exportera
 * till GitHub eller publicera) så att den fortsätter efter inloggningen.
 */
export const CAMPAIGN_CLAIM_PENDING_STORAGE_KEY = "sajtmaskin:kampanjkonto-spara";
/**
 * Läsbar markör som servern sätter tillsammans med biljetten. localStorage kan
 * saknas; markören säger åt klienten att anropa `complete`, och biljetten är
 * fortfarande det som ger rätt att flytta projekten.
 */
export const CAMPAIGN_CLAIM_MARKER_COOKIE = "sajtmaskin_kampanjkonto_spar";

/**
 * Åtgärderna som kräver att kampanjkontot registreras (ägarbeslut 2026-12-08:
 * «Ladda hem eller publicera – så ska man få regga sig som kund»).
 */
export const CAMPAIGN_REGISTER_INTENTS = ["download", "github", "publish"] as const;
export type CampaignRegisterIntent = (typeof CAMPAIGN_REGISTER_INTENTS)[number];

export function isCampaignRegisterIntent(value: unknown): value is CampaignRegisterIntent {
  return typeof value === "string" && (CAMPAIGN_REGISTER_INTENTS as readonly string[]).includes(value);
}

/** Det kunden tryckte på, med chatt och version, för att fortsätta efter registreringen. */
export type CampaignRegisterResume = {
  intent: CampaignRegisterIntent;
  chatId: string | null;
  versionId: string | null;
};

export type CampaignClaimPending = {
  slug: string;
  campaignUserId: string;
  resume?: CampaignRegisterResume;
};

const MAX_RESUME_ID_CHARS = 200;

function readResumeId(value: unknown): string | null {
  return typeof value === "string" && value && value.length <= MAX_RESUME_ID_CHARS ? value : null;
}

function readCampaignRegisterResume(value: unknown): CampaignRegisterResume | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (!isCampaignRegisterIntent(raw.intent)) return undefined;
  return { intent: raw.intent, chatId: readResumeId(raw.chatId), versionId: readResumeId(raw.versionId) };
}

function pendingStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readCampaignClaimPending(): CampaignClaimPending | null {
  const storage = pendingStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(CAMPAIGN_CLAIM_PENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<keyof CampaignClaimPending, unknown>>;
    if (
      typeof parsed.slug === "string" &&
      parsed.slug &&
      typeof parsed.campaignUserId === "string" &&
      parsed.campaignUserId
    ) {
      const resume = readCampaignRegisterResume(parsed.resume);
      return resume
        ? { slug: parsed.slug, campaignUserId: parsed.campaignUserId, resume }
        : { slug: parsed.slug, campaignUserId: parsed.campaignUserId };
    }
  } catch {
    // Ogiltig flagga räknas som ingen sparbegäran.
  }
  storage.removeItem(CAMPAIGN_CLAIM_PENDING_STORAGE_KEY);
  return null;
}

export function hasCampaignClaimMarker(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie
    .split(";")
    .some((part) => part.trim().startsWith(`${CAMPAIGN_CLAIM_MARKER_COOKIE}=`));
}

export function clearCampaignClaimMarker(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${CAMPAIGN_CLAIM_MARKER_COOKIE}=; Max-Age=0; path=/; SameSite=Lax`;
}

/** Finns en sparbegäran, antingen i localStorage eller i serverns markörcookie. */
export function campaignClaimCanComplete(): boolean {
  return readCampaignClaimPending() !== null || hasCampaignClaimMarker();
}

export function writeCampaignClaimPending(pending: CampaignClaimPending | null): void {
  if (!pending) clearCampaignClaimMarker();
  const storage = pendingStorage();
  if (!storage) return;
  try {
    if (!pending) storage.removeItem(CAMPAIGN_CLAIM_PENDING_STORAGE_KEY);
    else storage.setItem(CAMPAIGN_CLAIM_PENDING_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // Saknas localStorage räcker serverns markörcookie för att anropa complete.
  }
}

export function clearCampaignClaimPendingIfSlugDiffers(slug: string): void {
  const pending = readCampaignClaimPending();
  if (pending && pending.slug !== slug) writeCampaignClaimPending(null);
}

/**
 * Vad lösenordssteget gjorde med inloggningen:
 * - `existing`: besökaren var redan inloggad med ett eget konto, som används.
 * - `campaign`: sidans kampanjkonto är nu inloggat.
 * - `claimed`: inbjudan är redan sparad till ett konto; kunden loggar in som vanligt.
 * - `unavailable`: kontot kunde inte skapas (t.ex. databasen nere); vanlig inloggning.
 */
export type CampaignAccountStatus = "existing" | "campaign" | "claimed" | "unavailable";

/** Både osparade och sparade kampanjkonton — inget av dem får betala, publicera, ladda ner eller köpa domän. */
export function isCampaignAccountProvider(provider: string | null | undefined): boolean {
  return (
    provider === KOSTNADSFRI_CAMPAIGN_PROVIDER || provider === KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER
  );
}

export function isUnclaimedCampaignAccount(
  user: { provider?: string | null } | null | undefined,
): boolean {
  return user?.provider === KOSTNADSFRI_CAMPAIGN_PROVIDER;
}

export type CampaignAccountBlockedAction = "publish" | "download" | "payment" | "domain";

const BLOCKED_MESSAGES: Record<CampaignAccountBlockedAction, string> = {
  publish: "Registrera dig med din e-post eller Google för att kunna publicera sajten.",
  download: "Registrera dig med din e-post eller Google för att ladda ner sajten.",
  payment: "Registrera dig med din e-post eller Google innan du köper credits.",
  domain: "Registrera dig med din e-post eller Google innan du köper en domän.",
};

export function campaignAccountBlockedBody(action: CampaignAccountBlockedAction): {
  success: false;
  error: string;
  code: typeof CAMPAIGN_ACCOUNT_UNCLAIMED_CODE;
} {
  return { success: false, error: BLOCKED_MESSAGES[action], code: CAMPAIGN_ACCOUNT_UNCLAIMED_CODE };
}
