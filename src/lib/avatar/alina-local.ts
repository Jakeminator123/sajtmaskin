import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { requireAdminAccess } from "@/lib/auth/admin";
import { isAdminEmailEdge } from "@/lib/auth/edge-auth";
import { OPENCLAW } from "@/lib/config";
import { checkOpenClawGatewayHealth } from "@/lib/openclaw/status";
import { ALINA_VOICE_UNAVAILABLE_COPY, alinaAudience, alinaAudienceAdmits } from "./alina-audience";
import { hostedAlina } from "./alina-hosted";

/** A signed-in visitor that `ALINA_AVATAR_AUDIENCE` admits to hosted speech (H30). */
export type AlinaVisitor = { userId: string; name: string; admin: boolean };

/**
 * Admit an administrator, or a signed-in account when the audience includes
 * `accounts`. The admin predicate is the one `requireAdminAccess` uses.
 */
export async function alinaVisitor(
  request: NextRequest,
): Promise<{ ok: true; visitor: AlinaVisitor } | { ok: false; status: 401 | 403 | 503 }> {
  let user: Awaited<ReturnType<typeof getCurrentUser>>;
  try {
    user = await getCurrentUser(request);
  } catch {
    return { ok: false, status: 503 };
  }
  if (!user) return { ok: false, status: 401 };
  const admin = Boolean(user.email && isAdminEmailEdge(user.email));
  if (!alinaAudienceAdmits(alinaAudience(), { signedIn: true, admin })) return { ok: false, status: 403 };
  return { ok: true, visitor: { userId: user.id, name: user.name || "", admin } };
}

function unavailableForCustomer(status: number) {
  return NextResponse.json(
    { error: ALINA_VOICE_UNAVAILABLE_COPY },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}

export function isLocalAlinaRequest(request: NextRequest) {
  return (
    process.env.NODE_ENV === "development" &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(
      request.headers.get("host") ?? request.nextUrl.host,
    )
  );
}

export function alinaAvailable(request: NextRequest) {
  return isLocalAlinaRequest(request) || Boolean(hostedAlina());
}

export async function forwardAlina(
  request: NextRequest,
  route: string,
  body?: object,
  owner?: string,
  visitor?: AlinaVisitor,
) {
  const remote = hostedAlina();
  if (!remote && !isLocalAlinaRequest(request))
    return NextResponse.json({ error: "Alinas studio är avstängd." }, { status: 404 });
  const origin =
    request.nextUrl.protocol + "//" + (request.headers.get("host") ?? request.nextUrl.host);
  if (request.method === "POST" && request.headers.get("origin") !== origin) {
    return NextResponse.json({ error: "Begäran måste komma från samma sajt." }, { status: 403 });
  }
  // Only a visitor the route admitted (H30) skips the admin gate. A customer
  // never sees the talserver's own errors: they name RunPod, payment status
  // and the emergency brake.
  let customer = false;
  if (remote && visitor) {
    owner = "account-" + visitor.userId;
    customer = !visitor.admin;
  } else if (remote) {
    const access = await requireAdminAccess(request);
    if (!access.ok) return access.response;
    owner = "account-" + access.user.id;
  }
  try {
    const secret = remote?.token ?? await readFile(
      path.join(/* turbopackIgnore: true */ process.cwd(), ".cache/alina-local/bridge-token"),
      "utf8",
    );
    const headers = new Headers({
      "X-Alina-Bridge": secret.trim(),
      "Content-Type": "application/json",
    });
    if (owner) headers.set("X-Alina-Owner", owner);
    const range = request.headers.get("range");
    if (route.startsWith("/api/alina/media/") && range) headers.set("Range", range);
    const cookie = request.cookies.get("alina_visit")?.value;
    if (!remote && cookie && /^[0-9a-f]{48}$/.test(cookie)) headers.set("Cookie", "alina_visit=" + cookie);
    const response = await fetch((remote?.origin ?? "http://127.0.0.1:5814") + route, {
      method: request.method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(/^\/api\/alina\/jobs\/[a-f0-9]{32}\?wait=1$/.test(route) ? 25000 : route === "/api/alina/diagnostics" ? 18000 : 12000),
    });
    if (customer && !response.ok) {
      await response.body?.cancel();
      return unavailableForCustomer(response.status >= 500 ? 503 : response.status);
    }
    if (customer && route.startsWith("/api/alina/jobs/")) {
      const job = (await response.json()) as { status?: unknown; error?: unknown };
      return NextResponse.json(job.error ? { status: job.status, error: ALINA_VOICE_UNAVAILABLE_COPY } : job,
        { headers: { "Cache-Control": "private, no-store" } });
    }
    if (remote && response.status >= 500 && !response.headers.get("content-type")?.includes("application/json")) {
      await response.body?.cancel();
      return NextResponse.json({ error: "Talservern kunde inte leverera studions svar. Kontrollera poddens drift hos RunPod." }, { status: 503 });
    }
    if (request.method === "POST" && route === "/api/alina/diagnostics" &&
        (body as { check?: string } | undefined)?.check === "accounts" && response.ok) {
      // The chat and health check use the same server-owned configuration. Never probe a
      // browser-supplied URL/Host or let the separate speech server choose this gateway.
      const health = await checkOpenClawGatewayHealth();
      let gateway = "ej konfigurerad";
      try { gateway = new URL(OPENCLAW.gatewayUrl).origin; } catch { /* No valid gateway URL. */ }
      const result = health.status === "ok" && health.surfaceEnabled
        ? "Chattens OpenClaw svarar."
        : `Chattens OpenClaw kunde inte bekräftas (${health.status}, ${health.surfaceStatus}).`;
      return NextResponse.json({
        ...await response.json(),
        "OpenClaw / Render": `${result} Källa: denna chattservers OPENCLAW_GATEWAY_URL → ${gateway}. Render-fakturor visas i driftkontot.`,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const out = new Headers({ "Cache-Control": "private, no-store" });
    for (const key of [
      "content-type",
      "set-cookie",
      "content-length",
      "accept-ranges",
      "content-range",
    ]) {
      const value = response.headers.get(key);
      if (value && !(remote && key === "set-cookie")) out.set(key, value);
    }
    return new Response(response.body, { status: response.status, headers: out });
  } catch {
    if (customer) return unavailableForCustomer(503);
    return NextResponse.json({ error: remote ? "Alinas talserver kunde inte nås. Kontrollera RunPod. Betalstatus är okänd." :
      "Alinas lokala studio är avstängd. Starta npm run alina:studio." }, { status: 503 });
  }
}

export async function alinaUser(request: NextRequest) {
  const user = await getCurrentUser(request);
  return { owner: user ? "account-" + user.id : undefined, name: user?.name || "" };
}
