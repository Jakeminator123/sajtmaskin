"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { APP_VIEWPORT_HEIGHT_CLASS } from "@/lib/app-viewport";
import type { AlinaStart } from "@/lib/kostnadsfri/alina-questions";
import {
  AlinaReturnButton,
  AlinaReturning,
  AlinaStartPanel,
  AlinaWaiting,
  alinaAnswerPayload,
  type AlinaAnswerDraft,
  type AlinaAnswerPayload,
} from "./alina-start-panel";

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

function greyStep(answered: number, total: number): string {
  const level = total > 0 ? Math.round((Math.min(answered, total) / total) * 3) : 3;
  return GREY_STEPS[level];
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
}: Props) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [verifying, setVerifying] = useState(0);
  const [canBuild, setCanBuild] = useState(false);
  const [canStart, setCanStart] = useState(false);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [answers, setAnswers] = useState<AlinaAnswerDraft[]>([]);
  const [peek, setPeek] = useState(false);
  const [alinaError, setAlinaError] = useState("");
  const [inBuilder, setInBuilder] = useState(false);
  const [switchAccount, setSwitchAccount] = useState(false);
  const [busy, setBusy] = useState<"builder" | "download" | null>(null);
  const [message, setMessage] = useState("");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [greeting, setGreeting] = useState(true);
  const initialized = useRef(false);
  const editKey = useRef<string | undefined>(undefined);
  const pendingStart = useRef<{ answers: AlinaAnswerPayload[] } | undefined>(undefined);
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

  useEffect(() => {
    const key = new URLSearchParams(window.location.hash.slice(1)).get("demo");
    editKey.current = key && /^[\w-]{43}$/.test(key) ? key : undefined;
    // Ett tillståndsanrop per sidvisning, när sidan syns. `firstLoad` låter
    // servern räkna visningen (och Alinas steg) utan cookie-samtycke, en gång.
    function visible() {
      if (document.visibilityState !== "visible" || initialized.current) return;
      initialized.current = true;
      void action({ kind: "state", editKey: editKey.current, firstLoad: true })
        .then(async (res) => {
          if (!res.ok) return;
          const state = await res.json();
          setCanBuild(Boolean(state.canEdit || state.canStart));
          setCanStart(Boolean(state.canStart));
          setInBuilder(Boolean(state.inBuilder));
          setRemaining(state.remaining);
          setVerifying(state.verifying ?? 0);
        })
        .catch(() => {})
        .finally(() => setStateLoaded(true));
    }
    visible();
    document.addEventListener("visibilitychange", visible);
    // Tillbaka från byggaren med bakåtknappen: sidan ur cachen får inte stå kvar i «Öppnar …».
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", restored);
    };
  }, [action]);

  const alinaPending = Boolean(alina) && !stateLoaded;
  const alinaQuestions = Boolean(alina) && stateLoaded && canStart && !inBuilder;
  const alinaReturning = Boolean(alina) && stateLoaded && canStart && inBuilder;
  const greyed = (alinaPending || alinaQuestions) && !peek;

  // `start` bär Alinas svar och skickas bara från hennes byggknapp; kontobytet
  // skickar samma svar igen.
  async function openBuilder(confirmSwitch = false, start?: { answers: AlinaAnswerPayload[] }) {
    pendingStart.current = start;
    const fromAlina = alinaQuestions || alinaReturning;
    let navigating = false;
    let lostAccess = false;
    setBusy("builder");
    setMessage("");
    setAlinaError("");
    try {
      const res = await action({
        kind: "builder",
        editKey: editKey.current,
        switchAccount: confirmSwitch,
        ...(start ? { start } : {}),
      });
      const result = await res.json();
      if (result.requiresAccountSwitch) {
        setSwitchAccount(true);
        setMessage(result.error);
        return;
      }
      const target =
        res.ok && typeof result.url === "string"
          ? new URL(result.url, window.location.origin)
          : null;
      if (!target || target.origin !== window.location.origin || target.pathname !== "/builder") {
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
      if (fromAlina && !lostAccess) setAlinaError(text);
      else setMessage(text);
    } finally {
      // Under navigeringen står Alinas «startar bygget» kvar.
      if (!navigating) setBusy(null);
    }
  }

  function answer(next: AlinaAnswerDraft) {
    setAnswers((previous) =>
      previous.some((item) => item.questionId === next.questionId) ? previous : [...previous, next],
    );
  }

  async function download() {
    setBusy("download");
    setMessage("");
    try {
      const res = await action({ kind: "download" });
      if (!res.ok) throw new Error("Sajtförslaget kunde inte laddas ned.");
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
          <p className="text-xs text-zinc-400 max-sm:sr-only">Privat sajtförslag från Sajtmaskin</p>
          <strong className="block truncate">Utformat för {companyName}</strong>
        </div>
        <div
          role="group"
          aria-label="Visa förslaget som"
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
            onClick={() => setDevice("mobile")}
          >
            Mobil
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canBuild && (
            <span className="text-xs text-zinc-300">
              {remaining === 1 ? "1 fri ändring kvar" : `${remaining} fria ändringar kvar`}
              {verifying > 0 && ` · ${verifying} verifieras`}
            </span>
          )}
          <button className={secondary} type="button" onClick={download} disabled={Boolean(busy)}>
            {inBuilder ? "Ladda ned ursprungsförslaget" : "Ladda ned"}
          </button>
          {canBuild && !switchAccount && !alinaQuestions && (
            <button
              className={`${primary}${greeting ? " max-sm:hidden" : ""}`}
              type="button"
              onClick={() => openBuilder()}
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
      {switchAccount && canBuild && (
        <div className="flex flex-wrap gap-2 px-4 pb-3">
          <button className={primary} onClick={() => openBuilder(true, pendingStart.current)} disabled={Boolean(busy)}>
            Byt till företagets demo
          </button>
          <button
            className={secondary}
            onClick={() => {
              setSwitchAccount(false);
              setMessage("");
            }}
            disabled={Boolean(busy)}
          >
            Stanna här
          </button>
        </div>
      )}
      <div className={`relative flex min-h-0 flex-1 justify-center bg-zinc-900${alina ? " overflow-hidden" : ""}`}>
        {/* Alina comes before the base page in the source, so Tab reaches her
            choices first; she is positioned on top, so the layout is the same. */}
        {alina && alinaPending && <AlinaWaiting />}
        {alina && alinaQuestions && !peek && (
          <AlinaStartPanel
            start={alina}
            answers={answers}
            building={busy === "builder"}
            error={alinaError || undefined}
            onAnswer={answer}
            onBuild={() => openBuilder(false, { answers: answers.map(alinaAnswerPayload) })}
            onPeek={() => setPeek(true)}
          />
        )}
        {alina && alinaQuestions && peek && <AlinaReturnButton onReturn={() => setPeek(false)} />}
        {alina && alinaReturning && greeting && (
          <AlinaReturning
            companyName={companyName}
            busy={busy === "builder"}
            error={alinaError || undefined}
            onContinue={() => openBuilder()}
            onDismiss={() => setGreeting(false)}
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
          title={`Sajtförslag för ${companyName}`}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={initialHtml}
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
            <span
              aria-hidden
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-teal font-semibold text-zinc-950 sm:h-10 sm:w-10"
            >
              A
            </span>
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
                        {`Det här är ett första förslag för ${companyName}. `}
                        <span className="max-sm:hidden">
                          Öppna det i byggaren och säg vad ni vill ändra – färger, text eller kontaktuppgifter.{" "}
                        </span>
                        {freeEditsPromise(remaining)}
                      </>
                    )
                  ) : (
                    `Det här är ett första förslag för ${companyName}. Öppna länken från mejlet för att göra det till ert eget.`
                  )}
                </span>
              </p>
              <div className="mt-2 flex flex-wrap gap-2 sm:mt-3">
                {canBuild && !switchAccount && (
                  <button
                    className={primary}
                    type="button"
                    onClick={() => openBuilder()}
                    disabled={Boolean(busy)}
                  >
                    {builderLabel("Gör den till er egen")}
                  </button>
                )}
                <button className={secondary} type="button" onClick={() => setGreeting(false)}>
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
