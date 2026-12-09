"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  KOSTNADSFRI_FUNNEL_BATCH_MAX,
  type KostnadsfriBuilderFunnelEvent,
  type KostnadsfriPageFunnelEvent,
} from "./funnel-events";

/**
 * Klientsidan av trattloggen (2026-12-08). Samlar händelser i en kö och
 * skickar dem i små omgångar till servern, som själv sätter mejl-id:t. Inget
 * sparas i webbläsaren: besöks-id:t finns bara i minnet och är nytt för varje
 * sidladdning. Sändfel sväljs: statistiken får aldrig störa sidan.
 */

type ClientFunnelEvent = KostnadsfriPageFunnelEvent | KostnadsfriBuilderFunnelEvent;
export type FunnelSend = (body: string, keepalive: boolean) => Promise<unknown>;

/** Hur länge kön väntar innan den skickas, så att närliggande händelser går i samma anrop. */
export const FUNNEL_FLUSH_DELAY_MS = 1_500;

/** 32 gemena hextecken ur webbläsarens slumpkälla. */
export function newFunnelVisitId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  return Array.from(random(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class FunnelTracker<E extends ClientFunnelEvent = ClientFunnelEvent> {
  readonly visitId: string;
  private readonly startedAt: number;
  private queue: Array<{ event: E; value?: number }> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private visibleSince: number | null = null;
  private visibleMs = 0;
  private readonly sent = new Set<string>();

  constructor(
    private readonly send: FunnelSend,
    private readonly now: () => number = () => Date.now(),
    visitId: string = newFunnelVisitId(),
  ) {
    this.visitId = visitId;
    this.startedAt = now();
  }

  /** Lägger händelsen i kön. `value` är en tid i ms för de händelser som bär en. */
  track(event: E, value?: number): void {
    this.queue.push(value === undefined ? { event } : { event, value: Math.max(0, Math.round(value)) });
    if (this.queue.length >= KOSTNADSFRI_FUNNEL_BATCH_MAX) {
      this.flush();
      return;
    }
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, FUNNEL_FLUSH_DELAY_MS);
    }
  }

  /** Som `track`, men högst en gång per nyckel och sidladdning. */
  trackOnce(event: E, value?: number, key: string = event): void {
    if (this.sent.has(key)) return;
    this.sent.add(key);
    this.track(event, value);
  }

  /** Skickar kön nu. `keepalive` när sidan göms eller lämnas, så att anropet överlever. */
  flush(keepalive = false): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.queue.length > 0) {
      const events = this.queue.splice(0, KOSTNADSFRI_FUNNEL_BATCH_MAX);
      void this.send(JSON.stringify({ visitId: this.visitId, events }), keepalive).catch(() => {});
    }
  }

  /** Millisekunder sedan sidan laddades. */
  sinceStart(): number {
    return this.now() - this.startedAt;
  }

  /** Synlig tid räknas bara medan fliken syns. */
  setVisible(visible: boolean): void {
    const now = this.now();
    if (visible && this.visibleSince === null) this.visibleSince = now;
    if (!visible && this.visibleSince !== null) {
      this.visibleMs += now - this.visibleSince;
      this.visibleSince = null;
    }
  }

  visibleTime(): number {
    return this.visibleMs + (this.visibleSince === null ? 0 : this.now() - this.visibleSince);
  }

  /**
   * Hittills synlig tid som `timeEvent`, och kön skickas med keepalive; klockan
   * går vidare. Tiden är löpande per besök och loggen behåller största värdet,
   * så en tidig rapport skrivs över av en senare.
   */
  checkpoint(timeEvent: E): void {
    const visible = this.visibleTime();
    if (visible > 0) this.track(timeEvent, visible);
    this.flush(true);
  }

  /** Fliken göms eller sidan lämnas: som `checkpoint`, men klockan stannar. */
  leave(timeEvent: E): void {
    this.setVisible(false);
    this.checkpoint(timeEvent);
  }
}

function postFunnel(endpoint: string, headers: Record<string, string>): FunnelSend {
  return (body, keepalive) =>
    fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      keepalive,
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
}

/**
 * Spåraren för en sida. `openEvent` skickas en gång när den startar,
 * `timeEvent` med synlig tid varje gång fliken göms och när sidan lämnas.
 * `checkpoint` skickar tiden direkt, t.ex. innan inloggningen kan bytas och
 * servern slutar ta emot. Returnerar stabila funktioner; utan `enabled` gör
 * de ingenting.
 */
export function useFunnelTracker<E extends ClientFunnelEvent>(options: {
  enabled: boolean;
  endpoint: string;
  headers?: Record<string, string>;
  openEvent: E;
  timeEvent: E;
}) {
  const { enabled, endpoint, openEvent, timeEvent } = options;
  const headerKey = JSON.stringify(options.headers ?? {});
  const tracker = useRef<FunnelTracker<E> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const current = new FunnelTracker<E>(postFunnel(endpoint, JSON.parse(headerKey) as Record<string, string>));
    tracker.current = current;
    current.setVisible(document.visibilityState === "visible");
    current.trackOnce(openEvent);
    const onVisibility = () => {
      if (document.visibilityState === "visible") current.setVisible(true);
      else current.leave(timeEvent);
    };
    const onPageHide = () => current.leave(timeEvent);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      current.leave(timeEvent);
      if (tracker.current === current) tracker.current = null;
    };
  }, [enabled, endpoint, headerKey, openEvent, timeEvent]);

  const track = useCallback((event: E, value?: number) => tracker.current?.track(event, value), []);
  const trackOnce = useCallback((event: E, value?: number, key?: string) => tracker.current?.trackOnce(event, value, key), []);
  const flush = useCallback(() => tracker.current?.flush(true), []);
  const checkpoint = useCallback(() => tracker.current?.checkpoint(timeEvent), [timeEvent]);
  const sinceStart = useCallback(() => tracker.current?.sinceStart() ?? 0, []);
  return useMemo(
    () => ({ track, trackOnce, flush, checkpoint, sinceStart }),
    [track, trackOnce, flush, checkpoint, sinceStart],
  );
}
