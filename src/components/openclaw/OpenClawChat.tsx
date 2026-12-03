"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { MessageCircle, Sparkles, X } from "lucide-react";
import { COOKIE_CONSENT_CHANGE_EVENT } from "@/lib/ads/fire-google-ads-conversion";
import { readStoredCookieConsent } from "@/components/landing-v2/lanyard-consent";
import {
  buildKostnadsfriHandoffIntro,
  decideKostnadsfriBuildStartedAnnounce,
  decideKostnadsfriHandoffOpen,
  shouldActivateCampaignScriptChrome,
  shouldAttachCampaignContext,
  KOSTNADSFRI_BUILD_STARTED_COPY,
  KOSTNADSFRI_BUILD_STARTED_ID,
  KOSTNADSFRI_HANDOFF_INTRO_ID,
  kostnadsfriSlugFromPathname,
} from "@/lib/kostnadsfri/agent-campaign-script";
import { selectKostnadsfriFollowups } from "@/lib/kostnadsfri/agent-followups";
import { companyNameFromSlug } from "@/lib/kostnadsfri/company-name";
import {
  normalizeKostnadsfriOpenClawConfig,
  type KostnadsfriOpenClawSurfaceContext,
} from "@/lib/kostnadsfri/openclaw-config";
import { cn } from "@/lib/utils";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { useAlinaAvatarEnabled } from "@/lib/avatar/use-alina-config";
import {
  DEFAULT_OPENCLAW_CHAT_PANEL_CONTENT,
  OpenClawChatPanel,
  type OpenClawChatPanelContent,
} from "./OpenClawChatPanel";

interface OpenClawSurfaceContent {
  panel: OpenClawChatPanelContent;
  teaserTitle: string;
  teaserBody: string;
  teaserTags: readonly string[];
  teaserCta: string;
  fabTitle: string;
  fabSubtitle: string;
  showTeaser: boolean;
}

declare global {
  interface Window {
    __SITEMASKIN_CONTEXT?: Record<string, unknown>;
  }
}

function safeDecodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function readKostnadsfriSurfaceContext(): KostnadsfriOpenClawSurfaceContext | null {
  if (typeof window === "undefined") return null;

  const context = window.__SITEMASKIN_CONTEXT;
  if (!context || context.page !== "kostnadsfri") return null;

  const rawSurface = context.openclawSurface;
  if (!rawSurface || typeof rawSurface !== "object") return null;

  const rawCompanyName = (rawSurface as Record<string, unknown>).companyName;
  const companyName = typeof rawCompanyName === "string" ? rawCompanyName.trim() : "";

  if (!companyName) return null;

  const config = normalizeKostnadsfriOpenClawConfig(rawSurface);
  return {
    companyName,
    ...(config ?? {}),
  };
}

function readOpenClawScopeKey(pathname: string): string {
  if (typeof window === "undefined") return pathname;
  const context = window.__SITEMASKIN_CONTEXT;
  const page = typeof context?.page === "string" ? context.page.trim() : "";
  const chatId = typeof context?.chatId === "string" ? context.chatId.trim() : "";
  return [pathname, page, chatId].filter(Boolean).join("::") || pathname;
}

function getKostnadsfriSurfaceContent(
  companyName: string,
  config?: KostnadsfriOpenClawSurfaceContext | null,
): OpenClawSurfaceContent {
  const roleLabel = config?.roleLabel || "en digital receptionist";
  const introTitle = config?.introTitle || `Hej! Jag kan bli ${companyName}s Sajtagent.`;
  const introBody =
    config?.introBody ||
    `Jag kan skissa på hur en Sajtagent för ${companyName} kan ta emot frågor, guida besökare och driva fler förfrågningar direkt på sajten.`;

  return {
    panel: {
      badgeLabel: "Förhandsvisning",
      assistantLabel: companyName,
      idleStatus: roleLabel,
      emptyTitle: introTitle,
      emptyBody: introBody,
      inputPlaceholder: `Fråga om agenten för ${companyName}...`,
    },
    teaserTitle: `Visa ${companyName} med ${roleLabel}`,
    teaserBody: introBody,
    teaserTags: ["Företagston", "FAQ", "Lead capture"],
    teaserCta: `Prova Sajtagenten för ${companyName}`,
    fabTitle: "Fråga Sajtagenten",
    fabSubtitle: `${companyName} · text eller avatar`,
    showTeaser: false,
  };
}

function seedAssistantMessage(id: string, content: string) {
  const { messages, addMessage } = useOpenClawStore.getState();
  if (messages.some((message) => message.id === id)) return;
  addMessage({
    id,
    role: "assistant",
    content,
    timestamp: Date.now(),
  });
}

/**
 * Handoff-triggern ägs här, där `__SITEMASKIN_CONTEXT` redan läses.
 * Efter mini-wizarden öppnas takeover med avatar så skärmbilden sitter
 * ovanför chatten — hälsningen säger uttryckligen «under min skärmbild».
 */
function applyKostnadsfriCampaignTriggers(pathname: string) {
  if (typeof window === "undefined") return;
  const context = window.__SITEMASKIN_CONTEXT;
  const store = useOpenClawStore.getState();

  const pathSlug = kostnadsfriSlugFromPathname(pathname);
  const existingScript = store.campaignScript;
  const attachExisting = shouldAttachCampaignContext({
    pathname,
    page: context?.page,
    buildMethod: context?.buildMethod,
    currentProjectId: typeof context?.projectId === "string" ? context.projectId : null,
    script: existingScript,
  });
  const hydrateSlug =
    pathSlug &&
    shouldActivateCampaignScriptChrome({
      pathname,
      context,
      script: existingScript,
    })
      ? pathSlug
      : attachExisting
        ? existingScript?.slug
        : null;
  if (hydrateSlug) {
    store.hydrateCampaignScript(hydrateSlug);
  }

  const script = useOpenClawStore.getState().campaignScript;
  const handoff = decideKostnadsfriHandoffOpen({
    pathname,
    context,
    script,
  });
  if (handoff.open) {
    store.markCampaignHandoffOpened(handoff.slug);
    const followups = selectKostnadsfriFollowups(handoff.brief);
    store.beginCampaignFollowups(followups.map((item) => item.id));
    store.open();
    store.setPanelPresentation("takeover");
    store.setAvatarMode(true);
    seedAssistantMessage(
      KOSTNADSFRI_HANDOFF_INTRO_ID,
      buildKostnadsfriHandoffIntro(handoff.brief, followups.length),
    );
    const first = followups[0];
    if (first) {
      seedAssistantMessage(`oc-kampanj-foljd-${first.id}`, first.question);
    }
    return;
  }

  const buildStarted = decideKostnadsfriBuildStartedAnnounce({
    pathname,
    context,
    script: useOpenClawStore.getState().campaignScript,
  });
  if (!buildStarted.announce) return;
  store.hydrateCampaignScript(buildStarted.slug);
  store.markCampaignBuildStartedAnnounced();
  seedAssistantMessage(KOSTNADSFRI_BUILD_STARTED_ID, KOSTNADSFRI_BUILD_STARTED_COPY);
}

function getSurfaceContent(
  pathname: string,
  contextSurface: KostnadsfriOpenClawSurfaceContext | null,
): OpenClawSurfaceContent {
  const kostnadsfriMatch = pathname.match(/^\/kostnadsfri\/([^/]+)/);
  if (kostnadsfriMatch) {
    const slug = safeDecodePathSegment(kostnadsfriMatch[1]);
    const companyName = contextSurface?.companyName || companyNameFromSlug(slug);
    return getKostnadsfriSurfaceContent(companyName, contextSurface);
  }

  return {
    panel: DEFAULT_OPENCLAW_CHAT_PANEL_CONTENT,
    teaserTitle: "Ge din sajt en digital receptionist",
    teaserBody:
      "Sajtagenten kan guida besökare, svara på vanliga frågor och visa hur hemsidan kan kännas mer levande direkt på sajten.",
    teaserTags: ["FAQ", "Lead capture", "SMB tone"],
    teaserCta: "Prova Sajtagenten",
    fabTitle: "Fråga Sajtagenten",
    fabSubtitle: "Text först · avatar vid behov",
    showTeaser: false,
  };
}

export function OpenClawChat() {
  const pathname = usePathname();
  const { isOpen, open, close, setScope, setAvatarMode, panelPresentation } = useOpenClawStore();
  const isTakeover = isOpen && panelPresentation === "takeover";
  const [showTeaser, setShowTeaser] = useState(true);
  // `/api/alina/config` decides whether Alina's stage exists here; without a
  // talserver the panel is plain text.
  const localAlina = useAlinaAvatarEnabled();
  useEffect(() => {
    // The automatic welcome on the landing page opens the chat by itself. It
    // stays a local-studio feature: in production Alina greets nobody
    // unasked, she answers in the builder and in the chat when opened.
    if (process.env.NODE_ENV !== "development" || !localAlina) return;
    const controller = new AbortController();
    let landingVisible = Boolean(readStoredCookieConsent());
    let greeted = false;
    function welcomeOnLanding() {
      if (!landingVisible || pathname !== "/" || greeted) return;
      try {
        if (sessionStorage.getItem("alina.welcomed")) return;
        sessionStorage.setItem("alina.welcomed", "1");
      } catch {
        // The current visit still gets its welcome with browser storage disabled.
      }
      greeted = true;
      setAvatarMode(true);
      open();
    }
    function onBannerClosed() {
      landingVisible = true;
      welcomeOnLanding();
    }
    window.addEventListener(COOKIE_CONSENT_CHANGE_EVENT, onBannerClosed, { signal: controller.signal });
    welcomeOnLanding();
    return () => controller.abort();
  }, [localAlina, pathname, open, setAvatarMode]);
  const [contextSurface, setContextSurface] = useState<KostnadsfriOpenClawSurfaceContext | null>(
    null,
  );
  const [scopeKey, setScopeKey] = useState(pathname);
  const content = useMemo(
    () => getSurfaceContent(pathname, contextSurface),
    [pathname, contextSurface],
  );
  const showRouteTeaser = content.showTeaser && !isOpen && showTeaser;

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      setShowTeaser(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setShowTeaser(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  useEffect(() => {
    const syncContext = () => {
      setContextSurface(readKostnadsfriSurfaceContext());
      const nextScope = readOpenClawScopeKey(pathname);
      setScopeKey(nextScope);
      // Scope oförändrat: wizard → handoff fyrar här, inte via setScope-effekten.
      if (nextScope === scopeKey) applyKostnadsfriCampaignTriggers(pathname);
    };

    syncContext();
    window.addEventListener("sajtmaskin:context-updated", syncContext);
    return () => {
      window.removeEventListener("sajtmaskin:context-updated", syncContext);
    };
  }, [pathname, scopeKey]);

  useEffect(() => {
    setScope(scopeKey);
  }, [scopeKey, setScope]);

  useEffect(() => {
    const expected = readOpenClawScopeKey(pathname);
    if (scopeKey !== expected) return;
    applyKostnadsfriCampaignTriggers(pathname);
  }, [pathname, scopeKey]);

  const handleOpen = () => {
    setShowTeaser(false);
    setAvatarMode(localAlina);
    open();
  };

  // Extra befogenheter kan bara agera där builderns composer/versioner finns.
  const isBuilderSurface = pathname?.startsWith("/builder") ?? false;
  // Buildern har en chatinput i skärmens nederkant på mobil (knappraden wrappar
  // dit vid riktig mobilbredd). Bubblan måste sitta ovanför den, annars täcker
  // den Skicka.
  const sharesBottomEdgeWithInput = isBuilderSurface;

  // Plan 2026-10-22 «En chatt»: i buildern bor Sajtagenten i builderchatten
  // (`SajtagentProvider`), så den flytande bubblan renderas inte där. Hooks
  // ovan körs fortfarande — scope-synken och kampanjtriggarna äger storen
  // oavsett yta.
  if (isBuilderSurface) return null;

  return (
    <div
      className={cn(
        "pointer-events-none fixed z-50 flex flex-col",
        // z-50: samma lager som bubblan — över builderns preview-overlays
        // (z-10–z-40) men under kampanjens mini-wizard (z-[60]), så wizarden
        // fortsätter täcka takeover.
        isTakeover
          ? "inset-4 items-stretch"
          : cn(
              "inset-x-3 items-stretch gap-3 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:items-end",
              // Buildern äger nederkanten på mobil: chatinputens Skicka-knapp
              // ligger längst ned till höger och låg tidigare under bubblan.
              sharesBottomEdgeWithInput ? "bottom-28" : "bottom-3",
            ),
      )}
    >
      {showRouteTeaser ? (
        <div className="pointer-events-auto hidden w-full max-w-88 self-end overflow-hidden rounded-[1.75rem] border border-cyan-400/20 bg-slate-950/90 text-slate-50 shadow-2xl shadow-cyan-950/30 backdrop-blur-xl sm:block">
          <div className="bg-[radial-gradient(circle_at_top_left,rgba(34,211,238,0.26),transparent_42%),radial-gradient(circle_at_bottom_right,rgba(168,85,247,0.22),transparent_38%)] px-4 py-4">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-medium tracking-[0.2em] text-cyan-200 uppercase">
                  <Sparkles className="h-3.5 w-3.5" />
                  {content.panel.badgeLabel}
                </div>
                <p className="text-sm font-semibold text-white">{content.teaserTitle}</p>
                <p className="mt-1 text-xs leading-5 text-slate-300">{content.teaserBody}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowTeaser(false)}
                className="rounded-full border border-white/10 bg-white/5 p-1.5 text-slate-300 transition-colors hover:text-white"
                aria-label="Dölj Sajtagenten-intro"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 flex flex-wrap gap-2 text-[11px] text-slate-200/90">
              {content.teaserTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1"
                >
                  {tag}
                </span>
              ))}
            </div>

            <button
              type="button"
              onClick={handleOpen}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-white px-4 py-3 text-sm font-semibold text-slate-950 transition-transform hover:scale-[1.01]"
            >
              <MessageCircle className="h-4 w-4" />
              {content.teaserCta}
            </button>
          </div>
        </div>
      ) : null}

      {/* Chat panel */}
      <div
        className={cn(
          "overflow-hidden transition-all duration-200 ease-out",
          isTakeover
            ? "pointer-events-auto h-full w-full self-stretch"
            : cn(
                "origin-bottom-right self-end",
                isOpen
                  ? "pointer-events-auto scale-100 opacity-100"
                  : "max-h-0 scale-95 opacity-0",
                // Panelen får aldrig växa förbi skärmen — den lyfta bubblan
                // äter extra höjd i buildern på mobil.
                isOpen && sharesBottomEdgeWithInput
                  ? "max-h-[min(640px,calc(100vh-13rem))] sm:max-h-[min(640px,calc(100vh-5rem))]"
                  : isOpen
                    ? "max-h-[min(640px,calc(100vh-5rem))]"
                    : null,
              ),
        )}
      >
        <OpenClawChatPanel
          onClose={close}
          content={content.panel}
          isOpen={isOpen}
          localAlina={localAlina}
          powersAvailable={isBuilderSurface}
        />
      </div>

      {/* En enda tydlig ingång. När chatten är öppen äger headern stängningen,
          så ingen extra "Stäng"-bubbla ligger bakom panelen. */}
      {!isOpen ? (
        <button
          type="button"
          onClick={handleOpen}
          className="group pointer-events-auto relative flex items-center gap-0 self-end overflow-hidden rounded-full border border-cyan-400/30 bg-slate-950 px-3 py-2.5 text-slate-50 shadow-lg shadow-cyan-950/40 transition-all duration-200 hover:-translate-y-0.5 sm:gap-3 sm:px-4 sm:py-3"
          aria-label="Fråga Sajtagenten — öppna chattrutan"
        >
          <span className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(34,211,238,0.24),transparent_45%),radial-gradient(circle_at_bottom_right,rgba(168,85,247,0.18),transparent_38%)]" />
          <MessageCircle className="relative h-5 w-5" />
          <span className="relative hidden flex-col items-start leading-none sm:flex">
            <span className="text-sm font-semibold">{content.fabTitle}</span>
            <span className="text-[11px] text-cyan-200/90">{content.fabSubtitle}</span>
          </span>
          <span className="relative ml-1 hidden h-2.5 w-2.5 rounded-full bg-cyan-300 shadow-[0_0_16px_rgba(103,232,249,0.85)] sm:block" />
        </button>
      ) : null}
    </div>
  );
}
