/**
 * Presentation helpers for the customer account page.
 *
 * Login method is derived from `users.provider` (email | google). The page
 * must not invent a subscription, plan, or invoice — those do not exist yet.
 */

export function loginMethodLabel(provider: string | null | undefined): string {
  if (provider === "google") return "Google";
  return "E-post och lösenord";
}

export function transactionLabel(input: {
  description: string | null | undefined;
  type: string;
}): string {
  const description = input.description?.trim();
  if (description) return description;
  if (input.type === "purchase") return "Köp av credits";
  return input.type;
}

export const KONTO_HISTORY_DEFAULT_LIMIT = 50;
export const KONTO_HISTORY_MAX_LIMIT = 50;
export const KONTO_SIGNED_OUT_TITLE = "Du måste vara inloggad";
export const KONTO_LOAD_OLDER_LABEL = "Visa äldre";

/** Apply a /api/konto response only when it still belongs to the visible user. */
export function shouldApplyKontoResponse(
  requestUserId: string | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  return Boolean(requestUserId) && requestUserId === currentUserId;
}

export function parseKontoHistoryQuery(searchParams: URLSearchParams): {
  limit: number;
  offset: number;
} {
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const rawOffset = Number.parseInt(searchParams.get("offset") ?? "", 10);
  const limit =
    Number.isInteger(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, KONTO_HISTORY_MAX_LIMIT)
      : KONTO_HISTORY_DEFAULT_LIMIT;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  return { limit, offset };
}

export function sliceKontoHistory<T>(
  rows: T[],
  limit: number,
): { rows: T[]; hasMore: boolean } {
  const hasMore = rows.length > limit;
  return {
    rows: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
  };
}

export function mergeKontoTransactions<T extends { id: string }>(
  current: T[],
  incoming: T[],
): T[] {
  const seen = new Set(current.map((row) => row.id));
  return [...current, ...incoming.filter((row) => !seen.has(row.id))];
}

export function kontoOlderHistoryNotice(shown: number): string {
  return `Visar de ${shown} senaste. Äldre poster finns.`;
}

export type KontoDomainTone = "ok" | "pending" | "problem" | "muted";

export interface KontoDomain {
  id: string;
  domain: string;
  statusLabel: string;
  tone: KontoDomainTone;
  detail: string;
  projectId: string;
  priceSek: number | null;
  renewalSek: number | null;
  registeredAt: string | null;
}

/**
 * The price notes on one domain row, from the order's own amounts only. The
 * first-year price shows for every order that is not refunded; the renewal
 * price only for an active domain.
 */
export function kontoDomainPrices(row: Pick<KontoDomain, "priceSek" | "renewalSek" | "tone">): string[] {
  const notes: string[] = [];
  if (row.priceSek != null && row.tone !== "muted") notes.push("Första året " + row.priceSek + " kr.");
  if (row.renewalSek != null && row.tone === "ok") notes.push("Förnyelse " + row.renewalSek + " kr per år.");
  return notes;
}

/**
 * One paid domain order as the account page shows it. Unpaid, expired and
 * cancelled checkouts are not domains the customer has, so they never get here.
 */
export function kontoDomain(order: {
  id: string;
  domain: string;
  status: string | null;
  project_id: string;
  price_ore: number | null;
  renewal_price_ore: number | null;
  domain_added_to_project: boolean;
  registered_at: Date | null;
  failure_reason: string | null;
}): KontoDomain | null {
  const state = ((): Pick<KontoDomain, "statusLabel" | "tone" | "detail"> | null => {
    switch (order.status) {
      case "registered":
        return order.domain_added_to_project
          ? { statusLabel: "Aktiv", tone: "ok", detail: "Kopplad till din sajt." }
          : { statusLabel: "Registrerad", tone: "ok", detail: "Inte kopplad till en sajt ännu." };
      case "paid":
      case "registering":
        return order.failure_reason === "awaiting_registrar_review"
          ? { statusLabel: "Registreras", tone: "pending", detail: "Vi följer upp köpet hos Loopia." }
          : { statusLabel: "Registreras", tone: "pending", detail: "Betalningen är mottagen." };
      case "registration_failed":
        return order.failure_reason?.startsWith("refund_pending:")
          ? { statusLabel: "Återbetalas", tone: "pending", detail: "Köpet kunde inte slutföras." }
          : { statusLabel: "Behöver hjälp", tone: "problem", detail: "Kontakta oss och ange order " + order.id + "." };
      case "refunded":
        return { statusLabel: "Återbetald", tone: "muted", detail: "Köpet gick inte igenom och pengarna är tillbaka." };
      default:
        return null;
    }
  })();
  if (!state) return null;
  return {
    id: order.id,
    domain: order.domain,
    ...state,
    projectId: order.project_id,
    priceSek: order.price_ore === null ? null : order.price_ore / 100,
    renewalSek: order.renewal_price_ore === null ? null : order.renewal_price_ore / 100,
    registeredAt: order.registered_at?.toISOString() ?? null,
  };
}
