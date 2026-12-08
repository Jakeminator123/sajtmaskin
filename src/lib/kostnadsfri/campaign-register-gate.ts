"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { useAuthStore } from "@/lib/auth/auth-store";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import {
  isUnclaimedCampaignAccount,
  type CampaignRegisterIntent,
  type CampaignRegisterResume,
} from "./campaign-account";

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

/** Chatten och versionen som en återupptagen GitHub-export eller publicering gäller. */
export type CampaignRegisterTarget = { chatId: string; versionId: string | null };

/**
 * Trattmätningen (2026-12-08): byggaren fortsatte med åtgärden efter
 * registreringen. Servern skriver `/registrering-kampanj/aterupptagen/<åtgärd>`
 * när inbjudans kampanjkonto är sparat till den inloggade. Fel sväljs: mätningen
 * får aldrig störa åtgärden.
 */
export function reportCampaignRegisterResumed(intent: CampaignRegisterIntent): void {
  try {
    void fetch("/api/kostnadsfri/claim", {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resumed", intent }),
    }).catch(() => {});
  } catch {
    // fetch saknas (äldre miljö): inget att mäta.
  }
}

/**
 * Byggarens sida av återupptagandet: kör åtgärden kunden startade när
 * registreringen är klar. Alla tre åtgärderna bär chatten och versionen kunden
 * valde, eftersom versionen inte står i adressen: efter Google eller
 * e-postverifiering laddas byggaren om med den senaste versionen aktiv.
 * GitHub-exporten och publiceringen väntar tills byggaren har en chatt;
 * publiceringen gäller bara chatten som är öppen.
 */
export function useCampaignRegisterResume(input: {
  chatId: string | null;
  activeVersionId: string | null;
  /** Versionerna byggaren har läst in (`/versions`); ett okänt val nollas av byggaren. */
  knownVersionIds: ReadonlySet<string>;
  onGithub: (target: CampaignRegisterTarget) => void;
  onPublish: (target: CampaignRegisterTarget) => void;
}): void {
  const resume = useCampaignRegisterGate((state) => state.resume);
  const { chatId, activeVersionId, knownVersionIds, onGithub, onPublish } = input;
  useEffect(() => {
    if (!resume) return;
    if (resume.intent === "download") {
      const downloadChatId = resume.chatId ?? chatId;
      const downloadVersionId = resume.versionId ?? activeVersionId;
      if (!downloadChatId || !downloadVersionId) return;
      takeCampaignRegisterResume();
      startVersionZipDownload(downloadChatId, downloadVersionId);
      reportCampaignRegisterResumed("download");
      return;
    }
    if (!chatId) return;
    if (resume.intent === "github") {
      takeCampaignRegisterResume();
      onGithub({
        chatId: resume.chatId ?? chatId,
        versionId: resume.versionId ?? (resume.chatId && resume.chatId !== chatId ? null : activeVersionId),
      });
      reportCampaignRegisterResumed("github");
      return;
    }
    // En annan chatt i byggaren nu: publiceringen av den förra startas inte här.
    if (resume.chatId && resume.chatId !== chatId) {
      takeCampaignRegisterResume();
      return;
    }
    // Publiceringen jämför med den aktiva versionen, så den väntar tills
    // byggaren har läst in versionerna efter omladdningen. En annan version än
    // den aktiva väljs först när den finns i listan: byggaren nollar annars
    // valet, och rutan skulle publicera den senaste versionen.
    if (!activeVersionId) return;
    const versionId = resume.versionId ?? activeVersionId;
    if (versionId !== activeVersionId && !knownVersionIds.has(versionId)) return;
    takeCampaignRegisterResume();
    onPublish({ chatId, versionId });
    reportCampaignRegisterResumed("publish");
  }, [resume, chatId, activeVersionId, knownVersionIds, onGithub, onPublish]);
}
