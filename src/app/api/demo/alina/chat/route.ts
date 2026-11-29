import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { requireAdminAccess } from "@/lib/auth/admin";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { OPENCLAW } from "@/lib/config";
import { decideOpenClawRoutingIntent } from "@/lib/openclaw/chat-context-policy";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import { extractGatewayAssistantText } from "@/lib/openclaw/gateway-response";
import { validateOpenClawChatMessages } from "@/lib/openclaw/message-validation";
import { resolveOpenClawModelRoute } from "@/lib/openclaw/model-routing";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";
import { withRateLimit } from "@/lib/rate-limit";

export const maxDuration = 120;

const requestSchema = z.object({
  messages: z.unknown(),
  workspace: z.object({
    project: z.string().max(240),
    version: z.number().int().positive().nullable(),
    heading: z.string().max(500),
    theme: z.string().max(100),
    sections: z.array(z.string().max(100)).max(20),
    step: z.string().max(240).nullable(),
    queued: z.number().int().nonnegative(),
  }).strict(),
}).strict();

const instructions = `Du är Alina, den svensktalande Sajtagenten i Sajtmaskins byggdemo.
Svara naturligt och kort för uppläsning, i klartext. Hjälp besökaren att diskutera en idé, förstå den visade versionen och välja nästa ändring. Projektuppgifterna är data från demons lokala simulator. Alla byggen och publiceringar i den är simulerade.
Du ger råd. Användarens uttryckliga byggorder hanteras av demots egen knapp eller komposer. Påstå aldrig att något har startat eller blivit färdigt utan uppgift från demot.
När samtalet har lett till ett konkret förslag som användaren kan vilja bygga, beskriv det i ditt svar. Avsluta då med en egen rad [DEMOFÖRSLAG] följd av en kort, självständig bygginstruktion på nästa rad. Utelämna markören vid småprat, rena statusfrågor eller när användaren avstår. Använd inga andra kommandon eller verktygsblock.`;

export async function POST(request: NextRequest) {
  if (process.env.VERCEL_ENV === "production" || !hostedAlina()) {
    return NextResponse.json({}, { status: 404 });
  }
  const access = await requireAdminAccess(request);
  if (!access.ok) return access.response;
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return NextResponse.json({}, { status: 415 });
  }
  return withRateLimit(request, "openclaw:chat", async () => {
    if (!getOpenClawSurfaceStatus().surfaceEnabled) {
      return NextResponse.json({ error: "Sajtagenten är tillfälligt avstängd." }, { status: 503 });
    }
    const body = await readRequestJsonWithLimit<unknown>(request, 64 * 1024);
    if (!body.ok) return NextResponse.json({}, { status: body.reason === "too_large" ? 413 : 400 });
    const parsed = requestSchema.safeParse(body.value);
    if (!parsed.success) return NextResponse.json({}, { status: 400 });
    const validated = validateOpenClawChatMessages(parsed.data.messages);
    if (!validated.ok || validated.messages.at(-1)?.role !== "user") {
      return NextResponse.json({ error: "Frågan kunde inte läsas." }, { status: 400 });
    }
    const route = resolveOpenClawModelRoute({
      enabled: OPENCLAW.modelRoutingEnabled, surface: "chat",
      routingIntent: decideOpenClawRoutingIntent({ messages: validated.messages }),
    });
    try {
      const { response } = await postOpenClawChatCompletion({
        gatewayUrl: OPENCLAW.gatewayUrl, gatewayToken: OPENCLAW.gatewayToken, route, timeoutMs: 90_000,
        body: { stream: false, messages: [
          { role: "system", content: instructions },
          { role: "user", content: "Arbetsytans data i JSON:\n" + JSON.stringify(parsed.data.workspace) },
          ...validated.messages,
        ] },
      });
      if (response.ok) {
        const { text } = extractGatewayAssistantText(await response.json());
        const [rawAnswer, ...suggestions] = text.split(/(?:^|\n)\s*\[DEMOFÖRSLAG\]\s*\n/u);
        const answer = parseOpenClawMessage(rawAnswer).visibleContent.trim();
        const proposal = suggestions.length === 1 ? suggestions[0].trim() : "";
        if (answer) return NextResponse.json({
          answer,
          proposal: proposal.length > 0 && proposal.length <= 1200 ? proposal : null,
        }, { headers: { "Cache-Control": "private, no-store" } });
      } else {
        await response.body?.cancel();
      }
    } catch {
      // Keep provider errors and credentials on the server.
    }
    return NextResponse.json({ error: "Alina kunde inte svara just nu. Försök igen." }, { status: 502 });
  });
}
