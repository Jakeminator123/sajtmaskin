"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  hasAcceptedCookieConsent,
  subscribeCookieConsent,
} from "@/lib/ads/fire-google-ads-conversion";
import { cookieStripPending } from "@/components/layout/cookie-banner";
import { APP_VIEWPORT_HEIGHT_CLASS } from "@/lib/app-viewport";
import { forgetAlinaAvatarConfig, readAlinaAvatarEnabled } from "@/lib/avatar/use-alina-config";
import type { AlinaQuestionId, AlinaStart } from "@/lib/kostnadsfri/alina-questions";
import type { AlinaStyleId } from "@/lib/kostnadsfri/alina-style";
import { withDraftLook, type DraftLookId, type DraftLooks } from "@/lib/kostnadsfri/draft-look";
import type { KostnadsfriPageFunnelEvent } from "@/lib/kostnadsfri/funnel-events";
import { useFunnelTracker } from "@/lib/kostnadsfri/funnel-tracker";
import type { ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import {
  AlinaCube,
  DraftLookPicker,
  alinaAnswerPayload,
  alinaChosenSections,
  type AlinaAnswerDraft,
  type AlinaAnswerPayload,
  type AlinaDraftLooks,
  type AlinaPlanToggles,
} from "./alina-cube";
import { AlinaPortrait } from "./alina-portrait";
import { AlinaReturnButton, AlinaReturning, AlinaWaiting } from "./alina-start-panel";

interface Props {
  slug: string;
  companyName: string;
  viewKey: string;
  mailId?: string;
  variant?: "rent" | "animated";
  initialHtml: string;
  initialRemaining: number;
  /** Alinas frågor. Bara mejlets korta länk får dem (se sidan). */
  alina?: AlinaStart;
  /** Utkastets sex utseenden (`draft-look.ts`). Bara med Alinas frågor och ett branschtemat utkast. */
  draftLooks?: DraftLooks<ThemedQuickSite>;
}

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
// 44 px tryckyta på mobil; datorn behåller knapparnas egen höjd.
const tap = "max-sm:min-h-11";
const secondary = `rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const primary = `rounded-full bg-brand-teal px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${tap} ${focus}`;
const toggle = (active: boolean) =>
  `rounded-full px-3 py-1 text-xs font-medium ${active ? "bg-zinc-100 text-zinc-950" : "text-zinc-300 hover:text-white"} ${focus}`;

// Grundsidan blir lite mer levande för varje svar: grått och dämpat först,
// i full färg när frågorna är klara. Hela klassnamn, så Tailwind ser dem.
const GREY_STEPS = [
  "grayscale opacity-40",
  "grayscale-[66%] opacity-60",
  "grayscale-[33%] opacity-80",
  "grayscale-0 opacity-100",
] as const;

/**
 * Alina's scene is shown only when the area her sheet stands in is at least this
 * tall. Measured in a real browser (2026-12-07): at 547 px the question and every
 * answer button are visible below the scene; at 443 px (a 360×640 phone with the
 * cookie strip) the question is hidden.
 */
export const ALINA_SCENE_MIN_AREA_PX = 540;

function greyStep(answered: number, total: number): string {
  const level = total > 0 ? Math.round((Math.min(answered, total) / total) * 3) : 3;
  return GREY_STEPS[level];
}

/** The builder's address from a `builder` answer, only on this host's `/builder`. */
function builderTarget(res: Response, result: { url?: unknown }): URL | null {
  const target = res.ok && typeof result.url === "string" ? new URL(result.url, window.location.origin) : null;
  return target && target.origin === window.location.origin && target.pathname === "/builder" ? target : null;
}

/** Alinas löfte följer räknaren: hon lovar aldrig fler fria ändringar än som finns kvar. */
function freeEditsPromise(remaining: number): string {
  if (remaining >= 3) return "Tre ändringar ingår utan kostnad.";
  if (remaining === 2) return "Två ändringar ingår utan kostnad.";
  if (remaining === 1) return "En ändring ingår utan kostnad.";
  return "De fria ändringarna är använda.";
}

export function QuickDemoPage({
  slug,
  companyName,
  viewKey,
  mailId,
  variant,
  initialHtml,
  initialRemaining,
  alina,
  draftLooks,
}: Props) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [verifying, setVerifying] = useState(0);
  const [canBuild, setCanBuild] = useState(false);
  const [canStart, setCanStart] = useState(false);
  const [stateLoaded, setStateLoaded] = useState(false);
  /** The state call failed (network, 429, 503): the page does not know what the link allows. */
  const [stateFailed, setStateFailed] = useState(false);
  const [answers, setAnswers] = useState<AlinaAnswerDraft[]>([]);
  /** The visitor's changes to Alina's plan (see `alina-plan.ts`). */
  const [planToggles, setPlanToggles] = useState<AlinaPlanToggles>({});
  /** The style chosen on the cube's style side. Undefined: the draft's look leads. */
  const [style, setStyle] = useState<AlinaStyleId | undefined>(undefined);
  /** The plan's tick «Bara en sida, som utkastet». Unticked: the builder's Auto. */
  const [onePage, setOnePage] = useState(false);
  /** The functions ticked in the blueprint's function row (`alina-functions.ts`). None until the visitor ticks one. */
  const [functions, setFunctions] = useState<string[]>([]);
  /** The draft's look picked on the cube. Undefined: the draft's own (`draft-look.ts`). */
  const [look, setLook] = useState<DraftLookId | undefined>(undefined);
  /** The draft as the page shows it: redrawn in the picked look. */
  const [html, setHtml] = useState(initialHtml);
  /** Only the latest pick may redraw the draft. */
  const lookPick = useRef(0);
  const [peek, setPeek] = useState(false);
  /** Alina's panel is shown again after «Titta på skissen först». */
  const [returning, setReturning] = useState(false);
  const [alinaError, setAlinaError] = useState("");
  const [inBuilder, setInBuilder] = useState(false);
  /**
   * Återbesök (ägarbeslut 2026-12-10): the state said the first build has begun
   * or is done, and the page is on its way to the builder. At most once per page
   * load (`autoOpened`); a refusal shows the page as before, with the reason.
   */
  const [autoOpening, setAutoOpening] = useState(false);
  const autoOpened = useRef(false);
  /**
   * The server's `canEdit`: this browser holds the session key that only the
   * response to its own `start` or `builder` call sets. Alina says «Välkommen
   * tillbaka» only then; the builder marker belongs to the page, not the visitor.
   */
  const [knownBrowser, setKnownBrowser] = useState(false);
  /** False past the proposal's time limit (återinträde): the server gives no download then. */
  const [live, setLive] = useState(true);
  const [busy, setBusy] = useState<"builder" | "download" | null>(null);
  const [message, setMessage] = useState("");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [greeting, setGreeting] = useState(true);
  /** H30 PR B: the state call offered Alina's voice (it set the page's pass). */
  const [voiceOffered, setVoiceOffered] = useState(false);
  /** `/api/alina/config` answered on for that pass: the scene is in her panel. */
  const [voiceOn, setVoiceOn] = useState(false);
  /**
   * The visitor turned the voice off, or the scene could not speak: no scene
   * until the page is loaded again, also after the back button's new state call.
   */
  const voiceDropped = useRef(false);
  /**
   * The area Alina's sheet stands in (the window minus the header and the phone
   * cookie strip) is tall enough for her scene above the question and the
   * answers. On a small phone that is first true once the cookie strip is gone;
   * until then the page is in text, as without voice.
   */
  const areaRef = useRef<HTMLDivElement>(null);
  const [sceneFits, setSceneFits] = useState(true);
  const withAlina = Boolean(alina);
  const viewed = useRef(false);
  const initialized = useRef(false);
  const editKey = useRef<string | undefined>(undefined);
  // Trattloggen (2026-12-08): only the mail token's page (the one with Alina)
  // reports; the server takes the mail id from the token. Nothing is stored in
  // the browser. See src/lib/kostnadsfri/funnel-events.ts.
  const funnel = useFunnelTracker<KostnadsfriPageFunnelEvent>({
    enabled: withAlina,
    endpoint: `/api/kostnadsfri/${slug}/steg`,
    headers: { "x-quick-view": viewKey },
    openEvent: "sidvisning",
    timeEvent: "sidtid",
  });
  /** When each question position was first shown, for the time to answer. */
  const questionShownAt = useRef(new Map<number, number>());
  const action = useCallback(
    (data: object) =>
      fetch(`/api/kostnadsfri/${slug}/demo`, {
        method: "POST",
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          "x-quick-view": viewKey,
          ...(mailId ? { "x-mail-id": mailId } : {}),
          ...(variant ? { "x-mail-variant": variant } : {}),
        },
        body: JSON.stringify(data),
      }),
    [slug, viewKey, mailId, variant],
  );

  // Återbesök (ägarbeslut 2026-12-10): the same `builder` call as «Fortsätt där ni
  // slutade», without a start, so the server's checks are the same and no new
  // build starts. `replace` keeps this page out of the history: the back button
  // from the builder does not lead here and on to the builder again.
  const openBuiltSite = useCallback(async () => {
    setAutoOpening(true);
    setBusy("builder");
    funnel.flush();
    let text = "Byggaren kunde inte öppnas.";
    let lostAccess = false;
    try {
      const res = await action({ kind: "builder", editKey: editKey.current });
      const result = await res.json();
      const target = builderTarget(res, result);
      if (target) {
        window.location.replace(target.href);
        return;
      }
      lostAccess = res.status === 403;
      if (typeof result.error === "string" && result.error) text = result.error;
    } catch (error) {
      if (error instanceof Error && error.message) text = error.message;
    }
    setAutoOpening(false);
    setBusy(null);
    if (lostAccess) {
      setCanBuild(false);
      setCanStart(false);
      setMessage(text);
    } else {
      setAlinaError(text);
    }
  }, [action, funnel]);

  const loadState = useCallback(
    (data: { kind: "view" | "state"; editKey?: string; firstLoad?: true }) =>
      action(data)
        .then(async (res) => {
          if (!res.ok) {
            // 403: the link gives no right here. Anything else may pass on a reload.
            setStateFailed(res.status !== 403);
            return;
          }
          const state = await res.json();
          setStateFailed(false);
          setCanBuild(Boolean(state.canEdit || state.canStart));
          setCanStart(Boolean(state.canStart));
          setInBuilder(Boolean(state.inBuilder));
          setKnownBrowser(state.canEdit === true);
          setLive(state.live !== false);
          setRemaining(state.remaining);
          setVerifying(state.verifying ?? 0);
          setVoiceOffered(state.voice === true && !voiceDropped.current);
          // Återbesök: only the mail link's page, only where the link may open the
          // builder, and only once per page load (not again after the back button).
          if (withAlina && state.canStart === true && state.inBuilder === true && state.built === true &&
              !autoOpened.current) {
            autoOpened.current = true;
            void openBuiltSite();
          }
        })
        .catch(() => setStateFailed(true))
        .finally(() => setStateLoaded(true)),
    [action, withAlina, openBuiltSite],
  );

  useEffect(() => {
    const key = new URLSearchParams(window.location.hash.slice(1)).get("demo");
    editKey.current = key && /^[\w-]{43}$/.test(key) ? key : undefined;
    function visible() {
      if (document.visibilityState !== "visible") return;
      if (withAlina) {
        // The mail token's page: one state call per page load. `firstLoad` lets
        // the server count the view and Alina's step without consent (D6), once.
        if (initialized.current) return;
        initialized.current = true;
        void loadState({ kind: "state", editKey: editKey.current, firstLoad: true });
        return;
      }
      // Every other page (the classic path's long key) is counted exactly as
      // before 2026-12-07: "view" only after cookie consent, otherwise "state".
      const measured = hasAcceptedCookieConsent() && !viewed.current;
      if (initialized.current && !measured) return;
      initialized.current = true;
      if (measured) viewed.current = true;
      void loadState({ kind: measured ? "view" : "state", editKey: editKey.current });
    }
    visible();
    document.addEventListener("visibilitychange", visible);
    const unsubscribe = withAlina ? undefined : subscribeCookieConsent(visible);
    // Back from the builder through the browser cache: the page must not stay in
    // «Öppnar …». Alina's page also forgets the old answers and asks the server
    // again (no `firstLoad`, so nothing is counted twice); once the builder
    // exists that shows «Fortsätt där ni slutade» instead of a stale build button.
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(null);
      if (!withAlina) return;
      setAnswers([]);
      setPlanToggles({});
      setOnePage(false);
      setFunctions([]);
      setStyle(undefined);
      lookPick.current += 1;
      setLook(undefined);
      setHtml(initialHtml);
      setPeek(false);
      setAlinaError("");
      setMessage("");
      setGreeting(true);
      setReturning(false);
      setVoiceOffered(false);
      setVoiceOn(false);
      // Forget what the link allowed before: if the new state call fails, the page
      // shows the reload card, not the old question flow.
      setCanStart(false);
      setCanBuild(false);
      setInBuilder(false);
      // `autoOpened` stays set: the page goes on to the builder once per page load.
      setAutoOpening(false);
      setKnownBrowser(false);
      setStateFailed(false);
      setStateLoaded(false);
      void loadState({ kind: "state", editKey: editKey.current });
    };
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      unsubscribe?.();
      window.removeEventListener("pageshow", restored);
    };
  }, [loadState, withAlina, initialHtml]);

  // Asked only after the state call, which sets the pass the config reads. The key
  // keeps this answer apart from the one cached for a signed-in visitor.
  useEffect(() => {
    if (!alina || !voiceOffered) return;
    let active = true;
    void readAlinaAvatarEnabled("campaign:" + slug).then((enabled) => {
      if (active) setVoiceOn(enabled);
    });
    return () => {
      active = false;
    };
  }, [alina, voiceOffered, slug]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area || !withAlina || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const height = entries.at(-1)?.contentRect.height;
      // The phone cookie strip comes a moment after the page and takes its
      // height from the area: no scene before it is there, or it would come,
      // say the greeting and go away again.
      if (typeof height === "number") setSceneFits(height >= ALINA_SCENE_MIN_AREA_PX && !cookieStripPending());
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [withAlina]);

  // The scene cannot speak (cap, talserver error), or the visitor chose «Stäng av
  // rösten»: text for the rest of the visit.
  const dropVoice = useCallback(() => {
    voiceDropped.current = true;
    forgetAlinaAvatarConfig();
    setVoiceOffered(false);
    setVoiceOn(false);
  }, []);

  const alinaPending = Boolean(alina) && !stateLoaded;
  const alinaQuestions = Boolean(alina) && stateLoaded && canStart && !inBuilder;
  const alinaReturning = Boolean(alina) && stateLoaded && canStart && inBuilder;
  /** On the way to the builder (återbesök): the page keeps its waiting look, no greeting. */
  const alinaOpening = Boolean(alina) && autoOpening;
  const greyed = (alinaPending || alinaQuestions || alinaOpening) && !peek;

  // The cube reports the questions on screen (positions 1–3): every question at
  // once from 640 px, the side in view on a phone. Once per question and page load.
  const questionsShown = useCallback(
    (positions: readonly number[]) => {
      for (const position of positions) {
        if (position < 1 || position > 3) continue;
        if (!questionShownAt.current.has(position)) questionShownAt.current.set(position, funnel.sinceStart());
        funnel.trackOnce(`fraga${position as 1 | 2 | 3}-visad`);
      }
    },
    [funnel],
  );

  // Alina's scene with her voice is on screen: once per page load.
  const voicePlaying = alinaQuestions && !peek && voiceOffered && voiceOn && sceneFits;
  useEffect(() => {
    if (voicePlaying) funnel.trackOnce("alina-rost");
  }, [voicePlaying, funnel]);

  // Utkastet ritas om i webbläsaren med samma rendrare som servern använder; den
  // laddas vid första valet. Valet gäller först när utkastet visar det, så det som
  // skickas med bygget är alltid det kunden ser.
  function pickLook(next: DraftLookId) {
    if (!draftLooks) return;
    const pick = ++lookPick.current;
    setAlinaError("");
    if (next === draftLooks.site.look) {
      setLook(undefined);
      setHtml(initialHtml);
      return;
    }
    import("@/lib/kostnadsfri/quick-site-themed")
      .then(({ renderThemedQuickSiteHtml }) => {
        if (pick !== lookPick.current) return;
        setHtml(renderThemedQuickSiteHtml(withDraftLook(draftLooks.site, next)));
        setLook(next);
      })
      .catch(() => {
        if (pick === lookPick.current) setAlinaError("Skissen kunde inte ritas om just nu. Försök igen.");
      });
  }
  // Like the style, the look is a wish for the build: offered only when one will start.
  const looks: AlinaDraftLooks | undefined =
    draftLooks && remaining >= 1
      ? { options: draftLooks.options, current: look ?? (draftLooks.site.look as DraftLookId), own: draftLooks.site.look as DraftLookId, onPick: pickLook }
      : undefined;

  // `start` bär Alinas svar och skickas bara från hennes byggknapp. Den som är
  // inloggad med ett annat konto byts till inbjudans konto av servern, utan steg
  // (ägarbeslut 2026-12-08).
  async function openBuilder(start?: {
    answers: AlinaAnswerPayload[]; sections?: string[]; style?: AlinaStyleId; look?: DraftLookId; onePage?: true; functions?: string[];
  }) {
    const fromAlina = alinaQuestions || alinaReturning;
    // Sent before the request: the page navigates away on success. Once per
    // page load: a retry after `bygg-fel` must not replace the time to the
    // first press (the log keeps the largest value per visit).
    if (start) funnel.trackOnce("bygg-klick", funnel.sinceStart());
    funnel.flush();
    let navigating = false;
    let lostAccess = false;
    setBusy("builder");
    setMessage("");
    setAlinaError("");
    try {
      const res = await action({
        kind: "builder",
        editKey: editKey.current,
        ...(start ? { start } : {}),
      });
      const result = await res.json();
      const target = builderTarget(res, result);
      if (!target) {
        if (res.status === 403) {
          lostAccess = true;
          setCanBuild(false);
          setCanStart(false);
        }
        throw new Error(result.error || "Byggaren kunde inte öppnas.");
      }
      navigating = true;
      window.location.assign(target.href);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Försök igen.";
      funnel.track("bygg-fel");
      if (fromAlina && !lostAccess) setAlinaError(text);
      else setMessage(text);
    } finally {
      // Under navigeringen står Alinas «startar bygget» kvar.
      if (!navigating) setBusy(null);
    }
  }

  // One answer per question. A question answered again keeps its place.
  function answer(next: AlinaAnswerDraft) {
    const position = (alina?.questions.findIndex((question) => question.id === next.questionId) ?? -1) + 1;
    if (position >= 1 && position <= 3) {
      const shownAt = questionShownAt.current.get(position);
      const outcome = next.skipped ? "hopp" : "svar";
      // Once per question and page load: an answer changed later keeps its first outcome.
      funnel.trackOnce(`fraga${position as 1 | 2 | 3}-${outcome}`,
        shownAt === undefined ? undefined : funnel.sinceStart() - shownAt, `fraga${position}-utfall`);
    }
    setAnswers((previous) =>
      previous.some((item) => item.questionId === next.questionId)
        ? previous.map((item) => (item.questionId === next.questionId ? next : item))
        : [...previous, next],
    );
  }

  function reopen(questionId: AlinaQuestionId) {
    setAnswers((previous) => previous.filter((item) => item.questionId !== questionId));
  }

  // Undantag från registreringen vid nedladdning (docs/decisions 2026-12-08,
  // punkt 6): förslagets HTML-fil finns före byggaren och kampanjkontot.
  async function download() {
    funnel.track("cta-ladda-ned");
    setBusy("download");
    setMessage("");
    try {
      const res = await action({ kind: "download" });
      if (!res.ok) throw new Error("Skissen kunde inte laddas ned.");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = slug + ".html";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 20_000);
      setMessage("HTML-filen kan öppnas direkt på din dator.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Försök igen.");
    } finally {
      setBusy(null);
    }
  }

  // The plan as it stands, when a build will start. The cube shows it from the
  // first view, so the build can start before every question has an answer.
  const plannedIds =
    alina && alinaQuestions && remaining >= 1
      ? alinaChosenSections(alina, answers, planToggles).filter((section) => section.selected).map((section) => section.id)
      : [];
  // The server takes the answers in the questions' own order.
  const orderedAnswers = alina
    ? alina.questions.flatMap((question) => answers.filter((item) => item.questionId === question.id))
    : [];

  // Rubrikraden använder produktens vanliga ord. Alinas kort säger vad det ger.
  const builderLabel = (start: string) =>
    busy === "builder" ? "Öppnar byggaren …" : inBuilder ? "Fortsätt i byggaren" : start;

  // På mobil är rubrikraden kort och Alinas kort litet, så att förslaget syns.
  // Medan Alina visas erbjuder hennes kort byggaren, så rubrikradens likadana
  // knapp väntar på mobil tills hon stängs.
  return (
    // The page height leaves room for the phone cookie strip (`--cookie-banner-h`),
    // so the strip never covers Alina's sheet or its buttons on a first visit.
    <main className={`flex ${APP_VIEWPORT_HEIGHT_CLASS} min-h-96 flex-col bg-zinc-950 text-zinc-100`}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-zinc-800 px-4 py-2 sm:py-2.5">
        <div className="min-w-0">
          <p className="text-xs text-zinc-400 max-sm:sr-only">Privat skiss från Sajtmaskin</p>
          <strong className="block truncate">Utformat för {companyName}</strong>
        </div>
        <div
          role="group"
          aria-label="Visa skissen som"
          className="hidden items-center gap-1 rounded-full border border-zinc-700 p-1 sm:flex"
        >
          <button
            type="button"
            className={toggle(device === "desktop")}
            aria-pressed={device === "desktop"}
            onClick={() => setDevice("desktop")}
          >
            Dator
          </button>
          <button
            type="button"
            className={toggle(device === "mobile")}
            aria-pressed={device === "mobile"}
            onClick={() => {
              setDevice("mobile");
              funnel.trackOnce("visa-mobil");
            }}
          >
            Mobil
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* While Alina asks, her panel says what the first build uses, so the
              counter (which drops once that build runs) waits until she is done. */}
          {canBuild && !alinaQuestions && (
            <span className="text-xs text-zinc-300">
              {remaining === 1 ? "1 fri ändring kvar" : `${remaining} fria ändringar kvar`}
              {verifying > 0 && ` · ${verifying} verifieras`}
            </span>
          )}
          {live && (
            <button className={secondary} type="button" onClick={download} disabled={Boolean(busy)}>
              {inBuilder ? "Ladda ned skissen" : "Ladda ned"}
            </button>
          )}
          {canBuild && !alinaQuestions && (
            <button
              className={`${primary}${greeting ? " max-sm:hidden" : ""}`}
              type="button"
              onClick={() => {
                funnel.track(inBuilder ? "cta-fortsatt" : "cta-byggaren");
                void openBuilder();
              }}
              disabled={Boolean(busy)}
            >
              {builderLabel("Öppna i byggaren")}
            </button>
          )}
        </div>
      </header>
      <div role="status" aria-live="polite" className={message ? "px-4 py-2 text-sm" : "sr-only"}>
        {message}
      </div>
      <div ref={areaRef} className={`relative flex min-h-0 flex-1 justify-center bg-zinc-900${alina ? " overflow-hidden" : ""}`}>
        {/* Alina comes before the base page in the source, so Tab reaches her
            choices first; she is positioned on top, so the layout is the same. */}
        {alina && (alinaPending || alinaOpening) && (
          <AlinaWaiting text={alinaOpening ? "Öppnar byggaren …" : undefined} />
        )}
        {alina && alinaQuestions && !peek && (
          <AlinaCube
            start={alina}
            companyName={companyName}
            answers={answers}
            remaining={remaining}
            building={busy === "builder"}
            error={alinaError || undefined}
            onAnswer={answer}
            onReopen={reopen}
            onQuestionsShown={questionsShown}
            onBuild={() =>
              openBuilder({
                answers: orderedAnswers.map(alinaAnswerPayload),
                ...(plannedIds.length > 0 ? { sections: plannedIds } : {}),
                ...(style && remaining >= 1 ? { style } : {}),
                ...(look !== undefined && looks ? { look } : {}),
                ...(onePage && remaining >= 1 ? { onePage: true as const } : {}),
                ...(functions.length > 0 && remaining >= 1 ? { functions } : {}),
              })
            }
            onPeek={() => {
              funnel.track("alina-titta");
              setPeek(true);
            }}
            planToggles={planToggles}
            onPlanToggle={(id, selected) => setPlanToggles((previous) => ({ ...previous, [id]: selected }))}
            style={style}
            onStyle={setStyle}
            onePage={onePage}
            onOnePage={setOnePage}
            functions={functions}
            onFunctionToggle={(id, chosen) =>
              setFunctions((previous) => (chosen ? [...previous.filter((item) => item !== id), id] : previous.filter((item) => item !== id)))
            }
            looks={looks}
            returning={returning}
            voice={voicePlaying}
            onVoiceUnavailable={() => {
              funnel.trackOnce("alina-rost-fel");
              dropVoice();
            }}
            onVoiceOff={() => {
              funnel.trackOnce("alina-rost-av");
              dropVoice();
            }}
          />
        )}
        {alina && alinaQuestions && peek && looks && (
          // Beside the draft in full colour the looks are easiest to compare. On a
          // phone the card stands above the way back to Alina.
          <div className="fx-fade-in absolute inset-x-3 bottom-20 z-10 rounded-2xl border border-zinc-700 bg-zinc-950 p-3 text-zinc-100 shadow-2xl sm:inset-x-auto sm:bottom-4 sm:left-4 sm:w-80">
            <DraftLookPicker looks={looks} />
          </div>
        )}
        {alina && alinaQuestions && peek && (
          <AlinaReturnButton
            onReturn={() => {
              funnel.track("alina-tillbaka");
              setReturning(true);
              setPeek(false);
            }}
          />
        )}
        {alina && alinaReturning && greeting && !alinaOpening && (
          <AlinaReturning
            companyName={companyName}
            knownBrowser={knownBrowser}
            busy={busy === "builder"}
            error={alinaError || undefined}
            onContinue={() => {
              funnel.track("cta-fortsatt");
              void openBuilder();
            }}
            onDismiss={() => {
              funnel.track("cta-titta-forst");
              setGreeting(false);
            }}
          />
        )}
        <iframe
          // While the page is greyed it is being "created": keep it out of the Tab order.
          tabIndex={greyed ? -1 : undefined}
          className={`${
            device === "mobile"
              ? "my-4 min-h-0 w-[390px] max-w-full rounded-[28px] border border-zinc-700 bg-white shadow-2xl"
              : "min-h-0 w-full border-0 bg-white"
          }${
            alina
              ? ` transition-[filter,opacity] duration-700 ease-out motion-reduce:transition-none ${
                  greyed ? greyStep(answers.length, alina.questions.length) : GREY_STEPS[3]
                }`
              : ""
          }`}
          title={`Skiss för ${companyName}`}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={html}
        />
        {greyed && (
          // Byggarens rörelselager (globals.css): skannerlinje och kantljus, så
          // att sidan ser ut att skapas. Stillas av prefers-reduced-motion.
          <div
            aria-hidden="true"
            data-testid="alina-fx"
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div className="fx-scan" />
            <div className="fx-edge-pulse" />
          </div>
        )}
        {greeting && !alinaPending && !alinaQuestions && !alinaReturning && (
          <aside
            aria-label="Alina, Sajtmaskins sajtagent"
            className="absolute right-2 bottom-2 left-2 flex max-w-sm gap-3 rounded-2xl border border-zinc-700 bg-zinc-950 p-3 shadow-2xl sm:right-4 sm:bottom-4 sm:left-auto sm:p-4"
          >
            <AlinaPortrait />
            <div className="min-w-0 text-sm">
              {/* På mobil löper hälsningen och texten ihop och detaljerna om vad
                  som kan ändras faller bort; löftet om fria ändringar står kvar. */}
              <p>
                <strong className="font-semibold sm:block">Hej, jag är Alina.</strong>{" "}
                <span className="text-zinc-300 sm:mt-1 sm:block">
                  {canBuild ? (
                    inBuilder ? (
                      `Sajten för ${companyName} ligger i byggaren. Fortsätt där och säg vad som ska ändras.`
                    ) : (
                      <>
                        {`Det här är en första skiss för ${companyName}. `}
                        <span className="max-sm:hidden">
                          Öppna den i byggaren och säg vad ni vill ändra – färger, text eller kontaktuppgifter.{" "}
                        </span>
                        {freeEditsPromise(remaining)}
                      </>
                    )
                  ) : alina && stateFailed ? (
                    // The mail link was opened and the draft is on screen, but the page could
                    // not ask the server what the link allows.
                    "Jag kunde inte hämta allt som behövs för att fortsätta just nu. Ladda om sidan så försöker jag igen."
                  ) : alina ? (
                    // The server answered: this link may not start (the campaign account is
                    // saved to an own account, or the invitation belongs elsewhere).
                    `Det här är en första skiss för ${companyName}, men länken kan inte längre starta ett bygge. Har sajten redan sparats till ett eget konto finns den under Projekt när ni har loggat in.`
                  ) : (
                    `Det här är en första skiss för ${companyName}. Öppna länken från mejlet för att göra den till er egen.`
                  )}
                </span>
              </p>
              <div className="mt-2 flex flex-wrap gap-2 sm:mt-3">
                {canBuild && (
                  <button
                    className={primary}
                    type="button"
                    onClick={() => {
                      funnel.track(inBuilder ? "cta-fortsatt" : "cta-byggaren");
                      void openBuilder();
                    }}
                    disabled={Boolean(busy)}
                  >
                    {builderLabel("Gör den till er egen")}
                  </button>
                )}
                {!canBuild && alina && stateFailed && (
                  <button className={primary} type="button" onClick={() => window.location.reload()}>
                    Ladda om sidan
                  </button>
                )}
                {!canBuild && alina && !stateFailed && (
                  <Link
                    className={`${primary} inline-flex items-center`}
                    href="/projects"
                    onClick={() => {
                      funnel.track("cta-projekt");
                      funnel.flush();
                    }}
                  >
                    Gå till Projekt
                  </Link>
                )}
                <button
                  className={secondary}
                  type="button"
                  onClick={() => {
                    funnel.track("cta-titta-forst");
                    setGreeting(false);
                  }}
                >
                  {canBuild ? "Titta först" : "Stäng"}
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>
    </main>
  );
}
