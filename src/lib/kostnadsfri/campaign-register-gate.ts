"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { useAuthStore } from "@/lib/auth/auth-store";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { isUnclaimedCampaignAccount, type CampaignRegisterResume } from "./campaign-account";

/**
 * Registrering vid nedladdning eller publicering (ägarbeslut 2026-12-08:
 * «Ladda hem eller publicera – så ska man få regga sig som kund»).
 *
 * Byggarens knappar frågar `requireCampaignRegistration` först. För ett osparat
 * kampanjkonto öppnar den registreringsrutan (värd: `CampaignAccountBanner`) i
 * stället för åtgärden. När projekten har flyttats till kundens eget konto
 * lägger värden åtgärden i `resume`, och byggaren kör den
 * (`useCampaignRegisterResume`). Över en omdirigering (Google, e-postverifiering)
 * bärs åtgärden av sparbegäran i localStorage (`CampaignClaimPending.resume`).
 */
type CampaignRegisterGateState = {
  /** Kunden tryckte på en spärrad knapp; värden öppnar registreringen. */
  request: CampaignRegisterResume | null;
  /** Registreringen är klar; byggaren fortsätter med åtgärden. */
  resume: CampaignRegisterResume | null;
};

export const useCampaignRegisterGate = create<CampaignRegisterGateState>(() => ({
  request: null,
  resume: null,
}));

/** Gäller den inloggade besökaren registreringskravet (osparat kampanjkonto)? */
export function campaignRegistrationRequired(): boolean {
  return isUnclaimedCampaignAccount(useAuthStore.getState().user);
}

/**
 * `true` när åtgärden ska vänta på registrering (registreringsrutan öppnas);
 * `false` för vanliga konton, admin och gäster, som fortsätter som förut.
 */
export function requireCampaignRegistration(resume: CampaignRegisterResume): boolean {
  if (!campaignRegistrationRequired()) return false;
  useCampaignRegisterGate.setState({ request: resume });
  return true;
}

export function clearCampaignRegisterRequest(): void {
  useCampaignRegisterGate.setState({ request: null });
}

export function queueCampaignRegisterResume(resume: CampaignRegisterResume): void {
  useCampaignRegisterGate.setState({ resume });
}

export function takeCampaignRegisterResume(): CampaignRegisterResume | null {
  const { resume } = useCampaignRegisterGate.getState();
  if (resume) useCampaignRegisterGate.setState({ resume: null });
  return resume;
}

export function versionZipDownloadUrl(chatId: string, versionId: string): string {
  return `${engineChatBaseUrl(chatId)}/versions/${encodeURIComponent(versionId)}/download?format=zip`;
}

/**
 * Startar ZIP-nedladdningen utan ny flik. Efter en registrering finns ingen
 * klickhändelse kvar, så `window.open` skulle stoppas av popup-spärren; svaret
 * är en bilaga och sidan ligger kvar.
 */
export function startVersionZipDownload(chatId: string, versionId: string): void {
  const link = document.createElement("a");
  link.href = versionZipDownloadUrl(chatId, versionId);
  link.download = "";
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Byggarens sida av återupptagandet: kör åtgärden kunden startade när
 * registreringen är klar. Nedladdningen bär sin egen chatt och version;
 * GitHub-exporten och publiceringen väntar tills byggaren har en chatt.
 */
export function useCampaignRegisterResume(input: {
  chatId: string | null;
  activeVersionId: string | null;
  onGithub: () => void;
  onPublish: () => void;
}): void {
  const resume = useCampaignRegisterGate((state) => state.resume);
  const { chatId, activeVersionId, onGithub, onPublish } = input;
  useEffect(() => {
    if (!resume) return;
    if (resume.intent === "download") {
      const downloadChatId = resume.chatId ?? chatId;
      const downloadVersionId = resume.versionId ?? activeVersionId;
      if (!downloadChatId || !downloadVersionId) return;
      takeCampaignRegisterResume();
      startVersionZipDownload(downloadChatId, downloadVersionId);
      return;
    }
    if (!chatId) return;
    takeCampaignRegisterResume();
    if (resume.intent === "github") onGithub();
    else onPublish();
  }, [resume, chatId, activeVersionId, onGithub, onPublish]);
}
