"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  hasAcceptedCookieConsent,
  subscribeCookieConsent,
} from "@/lib/ads/fire-google-ads-conversion";

interface Props {
  slug: string;
  companyName: string;
  viewKey: string;
  mailId?: string;
  variant?: "rent" | "animated";
  initialHtml: string;
  initialRemaining: number;
}

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
// 44 px tryckyta på mobil; datorn behåller knapparnas egen höjd.
const tap = "max-sm:min-h-11";
const secondary = `rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const primary = `rounded-full bg-brand-teal px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${tap} ${focus}`;
const toggle = (active: boolean) =>
  `rounded-full px-3 py-1 text-xs font-medium ${active ? "bg-zinc-100 text-zinc-950" : "text-zinc-300 hover:text-white"} ${focus}`;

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
}: Props) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [verifying, setVerifying] = useState(0);
  const [canBuild, setCanBuild] = useState(false);
  const [inBuilder, setInBuilder] = useState(false);
  const [switchAccount, setSwitchAccount] = useState(false);
  const [busy, setBusy] = useState<"builder" | "download" | null>(null);
  const [message, setMessage] = useState("");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [greeting, setGreeting] = useState(true);
  const viewed = useRef(false);
  const initialized = useRef(false);
  const editKey = useRef<string | undefined>(undefined);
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
    function visible() {
      if (document.visibilityState !== "visible") return;
      const measured = hasAcceptedCookieConsent() && !viewed.current;
      if (initialized.current && !measured) return;
      initialized.current = true;
      if (measured) viewed.current = true;
      void action({ kind: measured ? "view" : "state", editKey: editKey.current })
        .then(async (res) => {
          if (!res.ok) return;
          const state = await res.json();
          setCanBuild(Boolean(state.canEdit || state.canStart));
          setInBuilder(Boolean(state.inBuilder));
          setRemaining(state.remaining);
            setVerifying(state.verifying ?? 0);
        })
        .catch(() => {});
    }
    visible();
    document.addEventListener("visibilitychange", visible);
    const unsubscribe = subscribeCookieConsent(visible);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      unsubscribe();
    };
  }, [action]);

  async function openBuilder(confirmSwitch = false) {
    setBusy("builder");
    setMessage("");
    try {
      const res = await action({
        kind: "builder",
        editKey: editKey.current,
        switchAccount: confirmSwitch,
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
        if (res.status === 403) setCanBuild(false);
        throw new Error(result.error || "Byggaren kunde inte öppnas.");
      }
      window.location.assign(target.href);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Försök igen.");
    } finally {
      setBusy(null);
    }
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
    <main className="flex h-dvh min-h-96 flex-col bg-zinc-950 text-zinc-100">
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
          {canBuild && !switchAccount && (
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
          <button className={primary} onClick={() => openBuilder(true)} disabled={Boolean(busy)}>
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
      <div className="relative flex min-h-0 flex-1 justify-center bg-zinc-900">
        <iframe
          className={
            device === "mobile"
              ? "my-4 min-h-0 w-[390px] max-w-full rounded-[28px] border border-zinc-700 bg-white shadow-2xl"
              : "min-h-0 w-full border-0 bg-white"
          }
          title={`Sajtförslag för ${companyName}`}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={initialHtml}
        />
        {greeting && (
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
