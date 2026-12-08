import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/auth";
import { withRateLimit } from "@/lib/rate-limit";
import { validateSsrfTarget } from "@/lib/ssrf-guard";
import { getEngineChatByIdForRequest } from "@/lib/tenant";
import { parseWebsiteInputUrl } from "@/lib/website-input-url";
import {
  CHECK_DOMAIN_MAX_DOMAINS,
  buildDomainCheckTurn,
  buildSourcePageTurn,
  buildWebSearchTurn,
} from "@/lib/openclaw/web-lookup";

export const runtime = "nodejs";
export const maxDuration = 45;

const bodySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("search_web"), query: z.string().trim().min(2).max(200) }),
  z.strictObject({
    kind: z.literal("read_source_page"),
    url: z.string().max(2_048),
    /** Kunden skrev adressen själv eller godkände kortet. */
    approved: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("check_domain"),
    domains: z.array(z.string().trim().min(3).max(253)).min(1).max(CHECK_DOMAIN_MAX_DOMAINS),
  }),
]);

const RATE_LIMIT_KEY = {
  search_web: "openclaw:agent-web-search",
  read_source_page: "openclaw:source-page",
  check_domain: "domains:check",
} as const;

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Alinas webb- och domänuppslag (B1, B5): `search_web`, `read_source_page`
 * och `check_domain`. Bara för en inloggad ägare av chatten. Svaret är den
 * interna tur klienten skickar tillbaka till Alina; inget skrivs i projektet.
 *
 * Sidläsning utan `approved` gäller bara projektets egen domän (en
 * domänorder i den här chatten). Annars svarar routen `needs_approval`, och
 * klienten visar kortet där kunden godkänner läsningen.
 */
export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const user = await getCurrentUser(req).catch(() => null);
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const { chatId } = await ctx.params;
  const chat = await getEngineChatByIdForRequest(req, chatId).catch(() => null);
  if (!chat) return NextResponse.json({ ok: false, error: "chat_not_found" }, { status: 404 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });
  const lookup = body.data;

  // Sidläsning utan kundens godkännande: bara projektets egen, registrerade
  // domän utan frågesträng. Prövas före rate limit, så ett kort som väntar på
  // kunden inte drar en läsning ur kvoten.
  let pageUrl: URL | null = null;
  if (lookup.kind === "read_source_page") {
    pageUrl = parseWebsiteInputUrl(lookup.url);
    if (!pageUrl || !pageUrl.hostname.includes(".") || !validateSsrfTarget(pageUrl).ok) {
      return NextResponse.json({ ok: false, error: "invalid_url" }, { status: 400 });
    }
    pageUrl.hash = "";
    if (lookup.approved !== true) {
      const host = pageUrl.hostname.toLowerCase().replace(/^www\./u, "");
      const { getDomainOrderSummary } = await import("@/lib/db/services/domain-orders");
      const own = await getDomainOrderSummary(user.id, chatId, host).catch(() => null);
      // En utgången, avbruten eller misslyckad order gör inte domänen till kundens.
      if (own?.status !== "registered" || pageUrl.search) {
        return NextResponse.json({ ok: false, error: "needs_approval" }, { status: 409 });
      }
    }
  }

  return withRateLimit(req, RATE_LIMIT_KEY[lookup.kind], async () => {
    try {
      if (lookup.kind === "search_web") {
        const { searchWebForAgent } = await import("@/lib/openclaw/agent-web-search.server");
        const result = await searchWebForAgent(lookup.query, { userId: user.id, signal: req.signal });
        if (!result.ok) return NextResponse.json({ ok: false, error: result.reason }, { status: 502 });
        return NextResponse.json({ ok: true, turn: buildWebSearchTurn({ query: lookup.query, ...result }) }, { headers: NO_STORE });
      }

      if (lookup.kind === "read_source_page") {
        const { readPublicSourcePage } = await import("@/lib/webscraper");
        const page = pageUrl ? await readPublicSourcePage(pageUrl.href, req.signal).catch(() => null) : null;
        if (!page) return NextResponse.json({ ok: false, error: "unreadable" }, { status: 422 });
        return NextResponse.json({ ok: true, turn: buildSourcePageTurn(page) }, { headers: NO_STORE });
      }

      const { checkDomainForAgent } = await import("@/lib/domains/agent-domain-check");
      const results = await Promise.all([...new Set(lookup.domains)].map((domain) =>
        checkDomainForAgent(domain, { chatId, userId: user.id })));
      return NextResponse.json({ ok: true, turn: buildDomainCheckTurn(results) }, { headers: NO_STORE });
    } catch (error) {
      console.error("[API/agent-lookup] Error:", error instanceof Error ? error.message : "unknown");
      return NextResponse.json({ ok: false, error: "lookup_failed" }, { status: 500 });
    }
  }, { userId: user.id });
}
