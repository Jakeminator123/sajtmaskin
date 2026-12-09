"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useSWRConfig } from "swr";
import { AuthModal } from "@/components/auth/auth-modal";
import { useAuthStore } from "@/lib/auth/auth-store";
import { currentBuilderReturnTo } from "@/lib/builder/pending-builder-draft";
import {
  campaignClaimCanComplete,
  isCampaignAccountProvider,
  isUnclaimedCampaignAccount,
  readCampaignClaimPending,
  writeCampaignClaimPending,
  type CampaignRegisterIntent,
  type CampaignRegisterResume,
} from "@/lib/kostnadsfri/campaign-account";
import {
  clearCampaignRegisterRequest,
  queueCampaignRegisterResume,
  useCampaignRegisterGate,
} from "@/lib/kostnadsfri/campaign-register-gate";
import type { KostnadsfriBuilderFunnelEvent } from "@/lib/kostnadsfri/funnel-events";
import { useFunnelTracker } from "@/lib/kostnadsfri/funnel-tracker";

type ClaimResult = { ok: boolean; status: number; error?: string; slug?: string };

async function postClaim(
  action: "start" | "complete",
  intent: CampaignRegisterIntent | null,
): Promise<ClaimResult> {
  const response = await fetch("/api/kostnadsfri/claim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(intent ? { action, intent } : { action }),
  });
  const data = (await response.json().catch(() => null)) as { error?: string; slug?: string } | null;
  return { ok: response.ok, status: response.status, error: data?.error, slug: data?.slug };
}

function isTransientClaimFailure(status: number): boolean {
  // 401: butiken tror att kunden är inloggad men cookien hann inte med.
  // Biljetten lever kvar, så registreringen ska gå att försöka igen.
  return status === 0 || status === 401 || status === 429 || status >= 500;
}

export const CAMPAIGN_REGISTER_COPY: Readonly<
  Record<CampaignRegisterIntent, { register: string; login: string; text: string }>
> = {
  download: {
    register: "Registrera dig för att ladda ner",
    login: "Logga in för att ladda ner",
    text: "Sajten flyttas till ditt eget konto. Sedan startar nedladdningen av sig själv.",
  },
  github: {
    register: "Registrera dig för att exportera",
    login: "Logga in för att exportera",
    text: "Sajten flyttas till ditt eget konto. Sedan öppnas exporten till GitHub.",
  },
  publish: {
    register: "Registrera dig för att publicera",
    login: "Logga in för att publicera",
    text: "Sajten flyttas till ditt eget konto. Sedan öppnas publiceringen.",
  },
};

const DONE_MESSAGE: Readonly<Record<CampaignRegisterIntent, string>> = {
  download: "Du är registrerad och sajten finns på ditt konto. Nedladdningen startar.",
  github: "Du är registrerad och sajten finns på ditt konto. Nu kan du exportera till GitHub.",
  publish: "Du är registrerad och sajten finns på ditt konto. Nu kan du publicera.",
};

/**
 * Registreringen av ett kampanjkonto i byggaren (ägarbeslut 2026-12-08:
 * «Ladda hem eller publicera – så ska man få regga sig som kund»).
 *
 * Ingen rad i byggaren längre: rutan öppnas först när kunden trycker på Ladda
 * ner, Exportera till GitHub eller Publicera (`requireCampaignRegistration`).
 * `start` sätter serverns biljett och sparar åtgärden i sparbegäran; efter
 * inloggningen (e-post, registrering + verifiering eller Google) flyttar
 * `complete` projekten till kundens eget konto, och åtgärden fortsätter
 * (`useCampaignRegisterResume`). Renderar inget utan öppen ruta.
 */
export function CampaignAccountBanner() {
  const user = useAuthStore((state) => state.user);
  const fetchUser = useAuthStore((state) => state.fetchUser);
  const { mutate } = useSWRConfig();
  const request = useCampaignRegisterGate((state) => state.request);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [authIntent, setAuthIntent] = useState<CampaignRegisterIntent>("download");
  const [completeAttempt, setCompleteAttempt] = useState(0);
  const completingRef = useRef(false);
  const startingRef = useRef(false);
  // Trattloggen (2026-12-08): time in the builder for an unsaved campaign
  // account. The server counts only builders opened from the mail's own link
  // and takes the mail id from the invitation, not from here. The registration
  // steps are written by `/api/kostnadsfri/claim` (`/registrering-kampanj/*`).
  const funnel = useFunnelTracker<KostnadsfriBuilderFunnelEvent>({
    enabled: isUnclaimedCampaignAccount(user),
    endpoint: "/api/kostnadsfri/steg",
    openEvent: "byggare-visad",
    timeEvent: "byggare-tid",
  });

  useEffect(() => {
    if (!user || isCampaignAccountProvider(user.provider) || completingRef.current) return;
    if (!campaignClaimCanComplete()) return;
    completingRef.current = true;
    // Läses före `complete`: en lyckad flytt rensar sparbegäran.
    const resume: CampaignRegisterResume | null = readCampaignClaimPending()?.resume ?? null;
    void (async () => {
      const result = await postClaim("complete", resume?.intent ?? null).catch(
        () => ({ ok: false, status: 0 }) as ClaimResult,
      );
      if (result.ok) {
        writeCampaignClaimPending(null);
        toast.success(
          resume ? DONE_MESSAGE[resume.intent] : "Kontot är sparat. Sajten finns nu på ditt konto.",
        );
        void mutate(() => true);
        void fetchUser();
        if (resume) queueCampaignRegisterResume(resume);
        return;
      }
      if (isTransientClaimFailure(result.status)) {
        // The customer's own account is signed in now, so the pending flag (and
        // the server ticket) is the only way to retry.
        completingRef.current = false;
        toast.error(result.error ?? "Kontot kunde inte sparas just nu.", {
          action: { label: "Försök igen", onClick: () => setCompleteAttempt((n) => n + 1) },
        });
        return;
      }
      writeCampaignClaimPending(null);
      toast.error(result.error ?? "Kontot kunde inte sparas.");
    })();
  }, [user, fetchUser, mutate, completeAttempt]);

  useEffect(() => {
    if (!request) return;
    clearCampaignRegisterRequest();
    if (!user || !isUnclaimedCampaignAccount(user) || startingRef.current) return;
    startingRef.current = true;
    const campaignUserId = user.id;
    void (async () => {
      try {
        const result = await postClaim("start", request.intent);
        if (!result.ok) {
          toast.error(result.error ?? "Kunde inte starta registreringen.");
          return;
        }
        // Den som redan registrerat sig och verifierat mejlet ska bara logga in.
        setAuthMode(readCampaignClaimPending() ? "login" : "register");
        if (result.slug) {
          writeCampaignClaimPending({ slug: result.slug, campaignUserId, resume: request });
        }
        // The time in the builder goes now, while the campaign account is
        // still signed in: a login in the box switches the session, and the
        // server takes the builder's events only from the campaign account.
        funnel.checkpoint();
        setAuthIntent(request.intent);
        setAuthOpen(true);
      } catch {
        toast.error("Kunde inte ansluta. Försök igen.");
      } finally {
        startingRef.current = false;
      }
    })();
  }, [request, user, funnel]);

  if (!authOpen) return null;

  return (
    <AuthModal
      isOpen
      onClose={() => setAuthOpen(false)}
      defaultMode={authMode}
      returnTo={currentBuilderReturnTo()}
      campaignProject
      purpose={CAMPAIGN_REGISTER_COPY[authIntent]}
    />
  );
}
