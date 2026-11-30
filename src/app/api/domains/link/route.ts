/**
 * Domain Link API
 * ===============
 *
 * POST /api/domains/link
 * Body: { domain: string, chatId: string }
 *
 * Links a domain the customer already owns to their generated project.
 * DNS values come from the current Vercel config for that project — never
 * hardcoded anycast defaults. Availability / purchase is not required here.
 */

import { NextRequest, NextResponse } from "next/server";
import { isVercelConfigured } from "@/lib/vercel/vercel-client";
import { domainConnectUrl } from "@/lib/domains/domain-connect";
import { ensureLoopiaDns } from "@/lib/loopia/managed-dns";
import { getRegisteredLoopiaOrder } from "@/lib/db/services/domain-orders";
import { getCurrentUser } from "@/lib/auth/auth";
import { withRateLimit } from "@/lib/rate-limit";
import { resolveVercelProjectForChat } from "@/lib/domains/resolve-vercel-project";
import { normalizeObservedDomain } from "@/lib/domains/domain-observation";
import {
  dnsInstructionRecords,
  linkCustomerDomain,
  type ResolvedHosting,
} from "@/lib/domains/customer-domain-flow";

export const maxDuration = 15;

export async function POST(req: NextRequest) {
  return withRateLimit(req, "domains:link", async () => {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    try {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return NextResponse.json({ error: "invalid request" }, { status: 400 });
      }
      const payload = body as Record<string, unknown>;
      const rawDomain = typeof payload.domain === "string" ? payload.domain.trim().toLowerCase() : "";
      const chatId = typeof payload.chatId === "string" ? payload.chatId.trim() : "";

      if (!rawDomain) {
        return NextResponse.json({ error: "domain is required" }, { status: 400 });
      }
      if (!chatId) {
        return NextResponse.json({ error: "chatId is required" }, { status: 400 });
      }

      const normalized = normalizeObservedDomain(rawDomain);
      if (!normalized.ok) {
        return NextResponse.json({ error: normalized.error }, { status: 400 });
      }

      if (!isVercelConfigured()) {
        return NextResponse.json(
          { error: "Vercel is not configured (missing VERCEL_TOKEN)" },
          { status: 503 },
        );
      }

      const resolution = await resolveVercelProjectForChat(req, chatId);
      if (!resolution.ok) {
        return NextResponse.json({ error: resolution.error }, { status: resolution.status });
      }
      if (!resolution.appProjectId) {
        return NextResponse.json(
          { error: "Chatten saknar ett projekt." },
          { status: 409 },
        );
      }

      const hosting: ResolvedHosting = {
        vercelProjectId: resolution.vercelProjectId,
        appProjectId: resolution.appProjectId,
        chatId: resolution.chatId,
      };

      const linked = await linkCustomerDomain({ hosting, domain: normalized.domain });
      if (!linked.ok) {
        return NextResponse.json(
          {
            error: linked.error,
            ...(linked.code ? { code: linked.code } : {}),
            snapshot: linked.snapshot ?? null,
          },
          { status: linked.status },
        );
      }

      const observed = dnsInstructionRecords(linked.snapshot);
      const records = observed.map((record) => ({
        type: record.type,
        host: record.host,
        value: record.value,
        ttl: 3600,
      }));

      let dnsSetup: { success: boolean; method: string; error?: string } | null = null;
      const customer = await getRegisteredLoopiaOrder(user.id, resolution.appProjectId, normalized.domain).catch(() => null);
      if (customer) {
        try {
          await ensureLoopiaDns(customer, normalized.domain, observed, {
            projectId: resolution.appProjectId, userId: user.id,
          });
          dnsSetup = { success: true, method: "loopia" };
        } catch {
          dnsSetup = { success: false, method: "loopia", error: "DNS setup failed" };
        }
      }

      const dnsSetupFailed = dnsSetup !== null && !dnsSetup.success;
      const dnsInstructions =
        records.length > 0
          ? {
              message: dnsSetup?.success ? "Följande DNS-poster finns nu hos Loopia." :
                "Peka din domän genom att lägga till dessa poster hos din registrar. Värdena kommer från den aktuella konfigurationen för just den här sajten.",
              records,
            }
          : null;

      return NextResponse.json({
        linked: true,
        success: !dnsSetupFailed,
        domain: normalized.domain,
        verified: linked.snapshot.primary?.ownership === "verified",
        dnsSetup,
        dnsInstructions,
        domainConnectUrl: customer ? null : await domainConnectUrl(normalized.domain, observed),
        snapshot: linked.snapshot,
      });
    } catch (error) {
      console.error("[domains/link] Error:", error);
      return NextResponse.json(
        { error: "Could not link domain" },
        { status: 500 },
      );
    }
  });
}
