import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getAppBaseUrl } from "@/lib/app-url";
import { isPageAccessible, isPageClosed } from "@/lib/kostnadsfri";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { unsubscribedAtFromExtra } from "./unsubscribe";
import { readQuickBuilderCampaignMarker } from "./quick-builder-campaign";
import { isQuickSite, type QuickSite } from "./quick-site";
import { quickMailTraceForToken, type QuickMailTrace } from "./quick-mail-link";

export const QUICK_EDIT_LIMIT = 3;
export const QUICK_ATTEMPT_LIMIT = QUICK_EDIT_LIMIT * 2;
export const QUICK_EDIT_LEASE_MS = 90_000;
const INVITE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[\w-]{43}$/;
type Scope = "view" | "edit" | "session";

export interface QuickDemo {
  version: 1;
  nonce: string;
  expiresAt: number;
  site: QuickSite;
  mailTraces?: Record<string, QuickMailTrace>;
  completed: string[];
  attempts?: number;
  demoUserId: string | null;
  pending: { id: string; since: number; lease: string } | null;
}

export function quickEditingPaused(draft: QuickDemo, now = Date.now()): boolean {
  const active = draft.pending && draft.pending.since + QUICK_EDIT_LEASE_MS > now;
  return draft.completed.length < QUICK_EDIT_LIMIT && (draft.attempts ?? 0) >= QUICK_ATTEMPT_LIMIT && !active;
}

export function quickEnabled(): boolean {
  return process.env.QUICK_KOSTNADSFRI === "1" && Boolean(process.env.KOSTNADSFRI_PASSWORD_SEED);
}

export function newQuickDemo(site: QuickSite, expiresAt?: Date): QuickDemo {
  return {
    version: 1, nonce: randomUUID(), site,
    expiresAt: Math.min(Date.now() + INVITE_LIFETIME_MS, expiresAt?.getTime() ?? Infinity),
    completed: [], attempts: 0, demoUserId: null, pending: null,
  };
}

export function readQuickDemo(page: KostnadsfriPage, now = Date.now()): QuickDemo | null {
  if (!isPageAccessible(page).accessible) return null;
  const record = readStoredQuickDemo(page);
  return record && record.expiresAt > now ? record : null;
}

/**
 * Återinträde (ägarbeslut 2026-12-07): once the builder has been opened from
 * the proposal (`quickBuilder` marker), the proposal's keys keep leading back
 * to that builder after the proposal's time limit and after the invitation's
 * end date. Only the keys stay valid: the free changes still end with the
 * marker's own `expiresAt` (`activeQuickBuilderCampaignMarker`), and the
 * proposal's text edits, the mail registration and the Alina start keep
 * reading `readQuickDemo`. An invitation the owner closed by hand
 * (`isPageClosed`) stays closed.
 */
export function readQuickDemoForReentry(page: KostnadsfriPage, now = Date.now()): QuickDemo | null {
  return readQuickDemo(page, now) ??
    (!isPageClosed(page) && readQuickBuilderCampaignMarker(page.extra_data) ? readStoredQuickDemo(page) : null);
}

/**
 * The page keeps a draft that may be read (the flag is on, the company has not
 * opted out and the owner has not closed the invitation), but its shape is not
 * one `readStoredQuickDemo` accepts. Tells «the draft cannot be read» apart
 * from «there is no draft to read»; both make the readers above return `null`.
 */
export function hasUnreadableQuickDemo(page: KostnadsfriPage): boolean {
  if (isPageClosed(page) || !quickEnabled() || unsubscribedAtFromExtra(page.extra_data)) return false;
  const record = (page.extra_data as { quickDemo?: unknown } | null)?.quickDemo;
  return record !== undefined && record !== null && readStoredQuickDemo(page) === null;
}

function readStoredQuickDemo(page: KostnadsfriPage): QuickDemo | null {
  if (!quickEnabled() || unsubscribedAtFromExtra(page.extra_data)) return null;
  const record = (page.extra_data as { quickDemo?: Partial<QuickDemo> } | null)?.quickDemo;
  if (!record || record.version !== 1 || typeof record.nonce !== "string" ||
      typeof record.expiresAt !== "number" ||
      !isQuickSite(record.site) || !Array.isArray(record.completed) ||
      record.completed.length > QUICK_EDIT_LIMIT || !record.completed.every(id => typeof id === "string") ||
      (record.attempts !== undefined && (!Number.isSafeInteger(record.attempts) || record.attempts < 0)) ||
      !(record.demoUserId === null || typeof record.demoUserId === "string") ||
      !(record.pending === null || (record.pending && typeof record.pending.id === "string" &&
        typeof record.pending.lease === "string" && typeof record.pending.since === "number"))) return null;
  return record as QuickDemo;
}

function sign(page: KostnadsfriPage, draft: QuickDemo, scope: Scope, sessionId = ""): string {
  const secret = process.env.KOSTNADSFRI_PASSWORD_SEED;
  if (!secret) throw new Error("Missing invitation signing key");
  return createHmac("sha256", secret).update(JSON.stringify(["quick-kostnadsfri-v1", scope,
    page.id, page.slug, draft.nonce, draft.expiresAt, sessionId])).digest("base64url");
}

export function acceptsQuickKey(page: KostnadsfriPage, draft: QuickDemo, key: unknown, scope: Scope, sessionId = ""): boolean {
  if (scope === "view" && typeof key === "string" && key.length === 27) {
    return quickMailTraceForToken(key, page, draft, "view") !== null;
  }
  if (typeof key !== "string" || !tokenPattern.test(key)) return false;
  return timingSafeEqual(Buffer.from(key), Buffer.from(sign(page, draft, scope, sessionId)));
}

/**
 * The mail's own 27-char `/q` token. Alone it gives the right to start the
 * builder (decision D1, 2026-12-07); the long 43-char view key does not.
 */
export function isQuickMailViewToken(page: KostnadsfriPage, draft: QuickDemo, key: unknown): boolean {
  return typeof key === "string" && key.length === 27 && quickMailTraceForToken(key, page, draft, "view") !== null;
}

export function quickSessionKey(page: KostnadsfriPage, draft: QuickDemo, sessionId: string) {
  return sign(page, draft, "session", sessionId);
}

export function quickInviteUrl(page: KostnadsfriPage, draft: QuickDemo): string {
  // Always the public app host: a Vercel preview deployment's own VERCEL_URL is
  // protected and must never end up in a mail link.
  const url = new URL(`/kostnadsfri/${page.slug}`, getAppBaseUrl());
  url.searchParams.set("visa", sign(page, draft, "view"));
  url.hash = "demo=" + sign(page, draft, "edit");
  return url.href;
}

export function sameQuickCompany(page: KostnadsfriPage, name: string, orgNumber?: string, email?: string) {
  const cleanName = (s: string) => s.normalize("NFC").trim().toLocaleLowerCase("sv-SE");
  const storedOrg = (page.extra_data as { profile?: { orgNumber?: string } } | null)?.profile?.orgNumber;
  return cleanName(page.company_name) === cleanName(name) &&
    (storedOrg ?? "").replace(/\D/g, "") === (orgNumber ?? "").replace(/\D/g, "") &&
    (page.contact_email ?? "").trim().toLowerCase() === (email ?? "").trim().toLowerCase();
}
