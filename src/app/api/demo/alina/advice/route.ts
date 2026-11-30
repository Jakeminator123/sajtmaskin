import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/auth/admin";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { OPENCLAW } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { alinaConversation, demoAlinaScope } from "@/lib/openclaw/alina-scope";
import {
  adviceCandidates,
  adviceStages,
  buildAdviceMessages,
  readAdvice,
} from "@/lib/openclaw/alina-advice";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import { extractGatewayAssistantText } from "@/lib/openclaw/gateway-response";
import { ALINA_INIT_ROUTE } from "@/lib/openclaw/model-routing";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import { inspectInit, CanvasInputError } from "@/app/demo/builder/canvas/inspect-init";

export const maxDuration = 120;
const requestSchema = z
  .object({
    input: z.object({}).passthrough(),
    stage: z.enum(adviceStages),
    run: z.string().max(110).optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  if (process.env.VERCEL_ENV === "production" || !hostedAlina())
    return new Response(null, { status: 404 });
  const access = await requireAdminAccess(req);
  if (!access.ok) return access.response;
  return withRateLimit(req, "openclaw:chat", async () => {
    const unavailable = () =>
      NextResponse.json(
        { error: "Alina är inte tillgänglig. Du kan välja själv." },
        { status: 503 },
      );
    if (!getOpenClawSurfaceStatus().surfaceEnabled) return unavailable();
    const body = await readRequestJsonWithLimit<unknown>(req, 96_000);
    if (!body.ok) return new Response(null, { status: body.reason === "too_large" ? 413 : 400 });
    const parsed = requestSchema.safeParse(body.value);
    if (!parsed.success) return new Response(null, { status: 400 });
    const { input, stage, run } = parsed.data;
    const scope = demoAlinaScope(access.user.id, run, OPENCLAW.gatewayToken);
    if (!scope) return run ? new Response(null, { status: 403 }) : unavailable();
    if ((stage === "scaffold" && input.scaffoldId) || (stage === "variant" && input.variantId))
      return NextResponse.json({ error: "Ditt manuella val är redan sparat." }, { status: 409 });
    try {
      const plan = await inspectInit(input);
      const candidates = adviceCandidates(plan, stage);
      const headers = { "Cache-Control": "private, no-store", "X-Alina-Demo-Run": scope.ticket };
      if (!candidates.length) return NextResponse.json({ choices: [] }, { headers });
      const { response } = await postOpenClawChatCompletion({
        gatewayUrl: OPENCLAW.gatewayUrl,
        gatewayToken: OPENCLAW.gatewayToken,
        route: ALINA_INIT_ROUTE,
        timeoutMs: 90_000,
        signal: req.signal,
        body: {
          stream: false,
          user: alinaConversation(access.user.id, "demo", scope.user, stage),
          messages: buildAdviceMessages(plan, stage, candidates, access.user.name),
        },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return unavailable();
      }
      const choices = readAdvice(
        extractGatewayAssistantText(await response.json()).text,
        candidates,
      );
      if (!choices) return unavailable();
      return NextResponse.json({ choices }, { headers });
    } catch (error) {
      if (error instanceof CanvasInputError)
        return NextResponse.json({ error: error.message }, { status: 400 });
      return unavailable();
    }
  });
}
