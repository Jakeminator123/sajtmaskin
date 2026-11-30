"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { hasAcceptedCookieConsent, subscribeCookieConsent } from "@/lib/ads/fire-google-ads-conversion";

interface Props {
  slug: string;
  companyName: string;
  viewKey: string;
  mailId?: string;
  variant?: "rent" | "animated";
  initialHtml: string;
  initialRemaining: number;
  initialPaused: boolean;
}
const button = "rounded-md border border-zinc-600 px-3 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50";

export function QuickDemoPage({ slug, companyName, viewKey, mailId, variant, initialHtml, initialRemaining, initialPaused }: Props) {
  const [html, setHtml] = useState(initialHtml);
  const [remaining, setRemaining] = useState(initialRemaining);
  const [paused, setPaused] = useState(initialPaused);
  const [canEdit, setCanEdit] = useState(false);
  const [canStart, setCanStart] = useState(false);
  const [ready, setReady] = useState(false);
  const [editKey, setEditKey] = useState("");
  const [open, setOpen] = useState(false);
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const viewed = useRef(false);
  const initialized = useRef(false);
  const retry = useRef<{ wish: string; id: string } | null>(null);
  const action = useCallback(async (data: object) => {
    const response = await fetch(`/api/kostnadsfri/${slug}/demo`, {
      method: "POST", credentials: "same-origin", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json", "x-quick-view": viewKey,
        ...(mailId ? { "x-mail-id": mailId } : {}), ...(variant ? { "x-mail-variant": variant } : {}) },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      if (response.status === 403) { setCanEdit(false); setCanStart(false); setOpen(false); }
      if (error?.paused) { setPaused(true); setOpen(false); }
      throw new Error(error?.error || "Sajtmaskin kunde inte slutföra begäran.");
    }
    return response;
  }, [slug, viewKey, mailId, variant]);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const fragment = hash.get("demo");
    const key = fragment && /^[\w-]{43}$/.test(fragment) ? fragment : undefined;
    if (key) setEditKey(key);
    function visible() {
      if (document.visibilityState !== "visible") return;
      const measured = hasAcceptedCookieConsent() && !viewed.current;
      if (initialized.current && !measured) return;
      initialized.current = true;
      if (measured) viewed.current = true;
      void action({ kind: measured ? "view" : "state", editKey: key }).then(res => res.json()).then(state => {
        setCanEdit(state.canEdit);
        setCanStart(state.canStart);
        setRemaining(state.remaining);
        setPaused(state.paused);
      }).catch(() => {}).finally(() => setReady(true));
    }
    visible();
    document.addEventListener("visibilitychange", visible);
    const unsubscribe = subscribeCookieConsent(visible);
    return () => { document.removeEventListener("visibilitychange", visible); unsubscribe(); };
  }, [action]);

  async function run(operation: () => Promise<void>) {
    setBusy(true); setMessage("");
    try { await operation(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Försök igen."); }
    finally { setBusy(false); }
  }

  async function edit() {
    if (canEdit) { setOpen(!open); return; }
    await run(async () => {
      const state = await (await action({ kind: "start", editKey })).json();
      setCanEdit(true); setCanStart(false); setRemaining(state.remaining); setPaused(state.paused); setOpen(!state.paused);
      const url = new URL(window.location.href);
      url.hash = "";
      window.history.replaceState(window.history.state, "", url);
      setEditKey("");
    });
  }

  async function download() {
    await run(async () => {
      const blob = await (await action({ kind: "download" })).blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download = slug + ".html"; link.href = url; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 20_000);
      setMessage("HTML-filen kan öppnas direkt på din dator.");
    });
  }

  async function applyWish() {
    await run(async () => {
      if (!retry.current || retry.current.wish !== wish) retry.current = { wish, id: crypto.randomUUID() };
      const state = await (await action({ kind: "edit", ...retry.current })).json();
      setRemaining(state.remaining); setPaused(state.paused); setHtml(state.html); setWish(""); retry.current = null;
      setMessage("Din nya text är sparad."); setOpen(false);
    });
  }

  return <main className="flex h-dvh min-h-96 flex-col bg-zinc-950 text-zinc-100">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-700 px-4 py-2">
      <div><p className="text-xs text-zinc-400">Privat sajtförslag från Sajtmaskin</p><strong>{companyName}</strong></div>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" onClick={download} disabled={busy}>Ladda ned sajt</button>
        {(canStart || canEdit) && <button type="button" className={button} onClick={edit} disabled={busy || !ready || paused || !remaining} aria-expanded={open}>
          {paused ? "Textredigering pausad" : `Redigera text · ${remaining} kvar`}</button>}
      </div>
    </header>
    {open && <form className="flex flex-wrap items-end gap-3 border-b border-zinc-700 px-4 py-3"
      onSubmit={event => { event.preventDefault(); void applyWish(); }}>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">Vad vill du ändra i rubriken eller inledningen?
        <textarea className="min-h-14 rounded-md border border-zinc-600 bg-zinc-900 p-2" maxLength={800}
          value={wish} onChange={event => setWish(event.target.value)} disabled={busy || !remaining} /></label>
      <button className={button} type="submit" disabled={busy || wish.trim().length < 2 || !remaining}>{busy ? "Arbetar …" : "Spara gratisändring"}</button>
    </form>}
    <div role="status" aria-live="polite" className={message ? "px-4 py-2 text-sm" : "sr-only"}>{message}</div>
    <iframe className="min-h-0 w-full flex-1 border-0 bg-white" title={`Sajtförslag för ${companyName}`}
      sandbox="" referrerPolicy="no-referrer" srcDoc={html} />
  </main>;
}
