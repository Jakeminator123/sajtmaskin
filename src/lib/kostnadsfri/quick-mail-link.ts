import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { quickMailCorrelationReferrer } from "./analytics-paths";
import { sameKostnadsfriPageId } from "./page-id";
import type { QuickDemo } from "./quick-access";

export type QuickMailTrace = { mailId: string; variant: "rent" | "animated" };
type MailScope = "view" | "image";

function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function shortToken(page: KostnadsfriPage, draft: QuickDemo, trace: QuickMailTrace, scope: MailScope): string {
  const secret = process.env.KOSTNADSFRI_PASSWORD_SEED;
  if (!secret) throw new Error("Missing invitation signing key");
  const id = Buffer.alloc(4);
  id.writeUInt32BE(page.id);
  const signature = createHmac("sha256", secret)
    .update(JSON.stringify(["quick-mail-v1", scope, page.id, page.slug, draft.nonce, draft.expiresAt, trace.mailId, trace.variant]))
    .digest().subarray(0, 16);
  return Buffer.concat([id, signature]).toString("base64url");
}

export function quickMailPageId(token: unknown): number | null {
  if (typeof token !== "string" || token.length !== 27 || !/^[\w-]{27}$/.test(token)) return null;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.toString("base64url") !== token) return null;
  const id = bytes.readUInt32BE();
  return id > 0 && id <= 0x7fffffff ? id : null;
}

export function prepareQuickMailTokens(page: KostnadsfriPage, draft: QuickDemo, trace: QuickMailTrace) {
  const view = shortToken(page, draft, trace, "view");
  const image = shortToken(page, draft, trace, "image");
  const viewHash = tokenDigest(view);
  const imageHash = tokenDigest(image);
  // Only hashes are persisted. Both capabilities are scoped to this exact message and invitation.
  const next = draft.mailTraces?.[viewHash] && draft.mailTraces?.[imageHash] ? undefined : {
    ...draft, mailTraces: { ...draft.mailTraces, [viewHash]: trace, [imageHash]: trace },
  };
  return { view, image, next };
}

export function quickMailTraceForToken(key: unknown, page: KostnadsfriPage, draft: QuickDemo, scope: MailScope): QuickMailTrace | null {
  if (typeof key !== "string" || !sameKostnadsfriPageId(quickMailPageId(key), page.id)) return null;
  const trace = draft.mailTraces?.[tokenDigest(key)];
  if (!trace || typeof trace.mailId !== "string" || !/^[a-f0-9]{32}$/.test(trace.mailId) ||
      (trace.variant !== "rent" && trace.variant !== "animated")) return null;
  const expected = shortToken(page, draft, trace, scope);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(key)) ? trace : null;
}

export function quickMailCorrelationFromView(key: unknown, page: KostnadsfriPage, draft: QuickDemo): string | undefined {
  const trace = quickMailTraceForToken(key, page, draft, "view");
  return trace ? quickMailCorrelationReferrer(trace.mailId, trace.variant) : undefined;
}
