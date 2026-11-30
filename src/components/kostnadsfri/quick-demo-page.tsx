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

const secondary =
  "rounded-md border border-zinc-600 px-3 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50";
const primary =
  "rounded-md bg-white px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-zinc-200 disabled:opacity-60";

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

  return (
    <main className="flex h-dvh min-h-96 flex-col bg-zinc-950 text-zinc-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-700 px-4 py-2">
        <div>
          <p className="text-xs text-zinc-400">Privat sajtförslag från Sajtmaskin</p>
          <strong>Utformat för {companyName}</strong>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canBuild && (
            <span className="text-xs text-zinc-300">
              {remaining === 1 ? "1 fri kodändring kvar" : `${remaining} fria kodändringar kvar`}
              {verifying > 0 && ` · ${verifying} verifieras`}
            </span>
          )}
          <button className={secondary} type="button" onClick={download} disabled={Boolean(busy)}>
            {inBuilder ? "Ladda ned ursprungsförslaget" : "Ladda ned sajt"}
          </button>
          {canBuild && !switchAccount && (
            <button
              className={primary}
              type="button"
              onClick={() => openBuilder()}
              disabled={Boolean(busy)}
            >
              {busy === "builder"
                ? "Öppnar byggaren …"
                : inBuilder
                  ? "Fortsätt i byggaren"
                  : "Öppna i byggaren"}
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
      <iframe
        className="min-h-0 w-full flex-1 border-0 bg-white"
        title={`Sajtförslag för ${companyName}`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={initialHtml}
      />
    </main>
  );
}
