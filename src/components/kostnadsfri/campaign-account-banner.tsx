"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useSWRConfig } from "swr";
import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/lib/auth/auth-store";
import { currentBuilderReturnTo } from "@/lib/builder/pending-builder-draft";
import {
  campaignClaimCanComplete,
  isCampaignAccountProvider,
  isUnclaimedCampaignAccount,
  readCampaignClaimPending,
  writeCampaignClaimPending,
} from "@/lib/kostnadsfri/campaign-account";
import type { KostnadsfriBuilderFunnelEvent } from "@/lib/kostnadsfri/funnel-events";
import { useFunnelTracker } from "@/lib/kostnadsfri/funnel-tracker";

type ClaimResult = { ok: boolean; status: number; error?: string; slug?: string };

async function postClaim(action: "start" | "complete"): Promise<ClaimResult> {
  const response = await fetch("/api/kostnadsfri/claim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  const data = (await response.json().catch(() => null)) as { error?: string; slug?: string } | null;
  return { ok: response.ok, status: response.status, error: data?.error, slug: data?.slug };
}

function isTransientClaimFailure(status: number): boolean {
  // 401: butiken tror att kunden är inloggad men cookien hann inte med.
  // Biljetten lever kvar, så sparandet ska gå att försöka igen.
  return status === 0 || status === 401 || status === 429 || status >= 500;
}

/**
 * «Spara kontot» för ett kampanjkonto i buildern. `start` sätter serverns
 * biljett; efter inloggningen (e-post, registrering + verifiering eller Google)
 * flyttar `complete` projekten till kundens eget konto. Renderar inget för
 * vanliga konton utan pågående sparande.
 */
export function CampaignAccountBanner() {
  const user = useAuthStore((state) => state.user);
  const fetchUser = useAuthStore((state) => state.fetchUser);
  const { mutate } = useSWRConfig();
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [completeAttempt, setCompleteAttempt] = useState(0);
  const completingRef = useRef(false);
  // Trattloggen (2026-12-08): time in the builder and the save-account choice for
  // an unsaved campaign account. The server counts only builders opened from the
  // mail's own link and takes the mail id from the invitation, not from here.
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
    void (async () => {
      const result = await postClaim("complete").catch(() => ({ ok: false, status: 0 }) as ClaimResult);
      if (result.ok) {
        writeCampaignClaimPending(null);
        toast.success("Kontot är sparat. Sajten finns nu på ditt konto.");
        void mutate(() => true);
        void fetchUser();
        return;
      }
      if (isTransientClaimFailure(result.status)) {
        // The banner is gone once the customer's own account is signed in, so
        // the pending flag (and the server ticket) is the only way to retry.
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

  if (!isUnclaimedCampaignAccount(user) || dismissed) return null;

  const handleStart = async () => {
    funnel.track("cta-spara-konto");
    funnel.flush();
    setStarting(true);
    setError(null);
    try {
      const result = await postClaim("start");
      if (!result.ok) {
        setError(result.error ?? "Kunde inte starta sparandet.");
        return;
      }
      // Den som redan registrerat sig och verifierat mejlet ska bara logga in.
      setAuthMode(readCampaignClaimPending() ? "login" : "register");
      if (result.slug && user?.id) {
        writeCampaignClaimPending({ slug: result.slug, campaignUserId: user.id });
      }
      setAuthOpen(true);
    } catch {
      setError("Kunde inte ansluta. Försök igen.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="Spara kontot"
        className="border-border bg-card flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5"
      >
        <p className="text-card-foreground min-w-0 flex-1 text-sm">
          Ni bygger med kontot från inbjudan. Spara det med er e-post eller Google för att kunna
          publicera sajten.
        </p>
        {error ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}
        <div className="flex shrink-0 gap-2">
          <Button size="sm" onClick={() => void handleStart()} disabled={starting}>
            Spara kontot
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              funnel.track("cta-senare");
              setDismissed(true);
            }}
          >
            Senare
          </Button>
        </div>
      </div>
      <AuthModal
        isOpen={authOpen}
        onClose={() => setAuthOpen(false)}
        defaultMode={authMode}
        returnTo={currentBuilderReturnTo()}
        campaignProject
      />
    </>
  );
}
