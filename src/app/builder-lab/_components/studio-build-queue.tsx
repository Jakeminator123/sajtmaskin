"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { ListPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clearMissionAwaitingResult } from "@/lib/openclaw/agent-action-consent";
import type { BuilderViewModel } from "@/app/builder/useBuilderPageController";

type BuildOptions = Parameters<BuilderViewModel["sendMessage"]>[1];
type Item = { id: number; text: string; options?: BuildOptions };

export interface StudioQueueHandle {
  chatId: string;
  add(text: string, options?: BuildOptions): boolean;
}

export function StudioBuildQueue({
  chatId,
  queueRef,
  readOnly = false,
  busy,
  readyVersion,
  sendMessage,
}: {
  chatId: string;
  queueRef: Ref<StudioQueueHandle>;
  readOnly?: boolean;
  busy: boolean;
  /** Only the selected, usable latest version while the builder accepts a follow-up. */
  readyVersion: string | null;
  sendMessage: BuilderViewModel["sendMessage"];
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [expanded, setExpanded] = useState(true);
  const [failed, setFailed] = useState(false);
  const [dispatching, setDispatching] = useState<number | null>(null);
  const [sentFrom, setSentFrom] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lastUsableVersion = useRef<string | null>(null);
  const serial = useRef(0);
  const mounted = useRef(false);

  useImperativeHandle(queueRef, () => ({
    chatId,
    add(text, options) {
      if (readOnly || (!busy && !readyVersion) || !text.trim()) return false;
      if (!items.length) {
        setFailed(false);
        setSentFrom(busy ? lastUsableVersion.current : null);
      }
      const item = { id: ++serial.current, text, options };
      setItems((current) => [...current, item]);
      setExpanded(true);
      return true;
    },
  }), [busy, chatId, items.length, readOnly, readyVersion]);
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
      readOnly ||
      busy ||
      failed ||
      !readyVersion ||
      readyVersion === sentFrom ||
      inFlight.current
    )
      return;
    inFlight.current = true;
    setSentFrom(readyVersion);
    setDispatching(next.id);
    async function deliver() {
      try {
        // A queued edit belongs to the user, including when an agent repair never started.
        clearMissionAwaitingResult();
        const outcome = await sendMessage(next.text, next.options);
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
  }, [items, busy, readOnly, readyVersion, sentFrom, failed, sendMessage]);

  if (!items.length) return null;
  const waitingOnSameVersion = !busy && dispatching === null && readyVersion !== null && sentFrom === readyVersion;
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
          {readOnly && <p role="status">Kön är pausad i frågeläget.</p>}
          {!readOnly && (failed || waitingOnSameVersion) && (
            <div role="alert">
              {failed ? "Byggkön pausades." : "Nästa ändring väntar på en ny färdig version."}{" "}
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !readyVersion || dispatching !== null}
                onClick={() => {
                  setSentFrom(null);
                  setFailed(false);
                }}
              >
                Fortsätt på vald version
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
