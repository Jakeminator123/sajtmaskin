"use client";

import { useEffect, useRef, useState } from "react";
import { ListPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clearMissionAwaitingResult } from "@/lib/openclaw/agent-action-consent";
import type { BuilderViewModel } from "@/app/builder/useBuilderPageController";

type Item = { id: number; text: string };

export function StudioBuildQueue({
  busy,
  readyVersion,
  sendMessage,
}: {
  busy: boolean;
  /** Only the selected, usable latest version while the builder accepts a follow-up. */
  readyVersion: string | null;
  sendMessage: BuilderViewModel["sendMessage"];
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dispatching, setDispatching] = useState<number | null>(null);
  const sentFrom = useRef<string | null>(null);
  const inFlight = useRef(false);
  const lastUsableVersion = useRef<string | null>(null);
  const serial = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!busy && readyVersion) lastUsableVersion.current = readyVersion;
    const next = items[0];
    if (
      !next ||
      busy ||
      failed ||
      !readyVersion ||
      readyVersion === sentFrom.current ||
      inFlight.current
    )
      return;
    inFlight.current = true;
    sentFrom.current = readyVersion;
    setDispatching(next.id);
    async function deliver() {
      try {
        // A queued edit belongs to the user, including when an agent repair never started.
        clearMissionAwaitingResult();
        const outcome = await sendMessage(next.text);
        if (!mounted.current) return;
        if (outcome.status === "rejected") {
          if (outcome.turnRecorded) setItems((list) => list.filter((item) => item.id !== next.id));
          setFailed(true);
        } else if (outcome.status === "failed" || outcome.status === "aborted") {
          setFailed(true);
        } else {
          setItems((list) => list.filter((item) => item.id !== next.id));
        }
      } catch {
        if (mounted.current) setFailed(true);
      } finally {
        inFlight.current = false;
        if (mounted.current) setDispatching(null);
      }
    }
    void deliver();
  }, [items, busy, readyVersion, failed, sendMessage]);

  if (!busy && !items.length && !expanded) return null;
  return (
    <div className="bg-background relative z-10 shrink-0 border-b px-3 py-1 text-sm">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ListPlus /> Byggkö{items.length ? ` (${items.length})` : ""}
      </Button>
      {expanded && (
        <div className="max-h-48 max-w-3xl space-y-1 overflow-y-auto py-1">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text) return;
              if (!items.length && busy) sentFrom.current = lastUsableVersion.current;
              const item = { id: ++serial.current, text };
              setItems((list) => [...list, item]);
              setDraft("");
            }}
          >
            <input
              aria-label="Nästa byggändring"
              placeholder="Ändring att bygga efteråt…"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              className="min-w-0 flex-1 rounded-md border px-2"
            />
            <Button size="sm" disabled={!draft.trim()}>
              Lägg i kö
            </Button>
          </form>
          {items.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{item.text}</span>
              {dispatching === item.id ? (
                <span>Skickas…</span>
              ) : (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Ta bort ${item.text}`}
                  onClick={() => setItems((list) => list.filter((entry) => entry.id !== item.id))}
                >
                  <X />
                </Button>
              )}
            </div>
          ))}
          {failed && (
            <div role="alert">
              Byggkön pausades. Kontrollera senaste versionen.{" "}
              <Button
                variant="outline"
                size="sm"
                disabled={!readyVersion}
                onClick={() => {
                  sentFrom.current = null;
                  setFailed(false);
                }}
              >
                Fortsätt kön
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
