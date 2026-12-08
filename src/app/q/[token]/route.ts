import { after } from "next/server";
import { recordKostnadsfriFunnelEvents } from "@/lib/db/services/kostnadsfri-funnel-events";
import { resolveQuickReadToken } from "@/lib/db/services/kostnadsfri-quick-mail-link";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

// Static page: no scripts, no external resources, nothing from the request.
function page(title: string, lead: string, next: string): string {
  return `<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} – Sajtmaskin</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f5f2;color:#1f1f1f;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:32rem;margin:1.5rem;padding:2rem;background:#fff;border-radius:1rem;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{margin:0 0 .75rem;font-size:1.4rem;line-height:1.3}
p{margin:0 0 .75rem}
p:last-child{margin:0;color:#555}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${lead}</p>
<p>${next}</p>
</main>
</body>
</html>`;
}

const goneHtml = page(
  "Länken fungerar inte längre",
  "Sajtförslaget som länken pekade på har gått ut eller tagits bort.",
  "Vill du se förslaget igen? Svara på mejlet du fick, så skickar vi en ny länk.",
);
const unavailableHtml = page(
  "Sajtförslaget kunde inte öppnas just nu",
  "Något gick fel hos oss när vi skulle hämta förslaget.",
  "Prova länken igen om en liten stund. Fungerar den fortfarande inte kan du svara på mejlet, så hjälper vi dig.",
);

function html(body: string, status: number): Response {
  return new Response(body, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let invite;
  try {
    invite = await resolveQuickReadToken(token);
  } catch {
    return html(unavailableHtml, 503);
  }
  if (!invite) return html(goneHtml, 404);
  // Trattloggen (2026-12-08): one `klick` row with the mail id the token was
  // issued for, written after the response. It counts link scanners too, so the
  // admin shows it beside the page load. A failed write never touches the redirect.
  const { slug } = invite.page;
  const messageId = invite.trace.mailId;
  after(async () => {
    try {
      await recordKostnadsfriFunnelEvents([{ slug, messageId, visitId: null, event: "klick" }]);
    } catch {
      console.error("[q] Kunde inte registrera klicket");
    }
  });
  // Relative redirects stay on this host. The browser preserves an old link's
  // fragment; the server never receives or returns the edit capability here.
  return new Response(null, { status: 307, headers: {
    ...headers, Location: `/kostnadsfri/${encodeURIComponent(invite.page.slug)}?visa=${token}`,
  } });
}
