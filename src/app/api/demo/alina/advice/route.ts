import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/auth/admin";
import { isRosaAlinaTextAvailable } from "@/lib/openclaw/alina-rosa-availability";
import { ROSA_ADVICE_OPTIONS, ROSA_ADVICE_QUESTION_MAX } from "@/lib/openclaw/alina-rosa-options";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { OPENCLAW } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { alinaConversation, demoAlinaScope } from "@/lib/openclaw/alina-scope";
import {
  adviceCandidates,
  adviceStages,
  studioPlanCandidates,
  guidanceSchema,
  buildAdviceMessages,
  readAdviceReply,
} from "@/lib/openclaw/alina-advice";
import { alinaProjectBinding, readAlinaProject } from "@/lib/openclaw/alina-project-context";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import { gatewayJsonUsage, recordOpenClawChatTurn, type OpenClawChatTurn } from "@/lib/openclaw/gateway-usage";
import { extractGatewayAssistantText } from "@/lib/openclaw/gateway-response";
import { ALINA_INIT_ROUTE } from "@/lib/openclaw/model-routing";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import { inspectInit, CanvasInputError } from "@/app/demo/builder/canvas/inspect-init";

export const maxDuration = 120;
const requestSchema = z
  .object({
    input: z.object({}).passthrough(),
    stage: z.enum([...adviceStages, "plan"]),
    run: z.string().max(110).optional(),
    surface: z.enum(["rosa", "studio"]).optional(),
    question: z.string().trim().min(1).max(ROSA_ADVICE_QUESTION_MAX).optional(),
    selectedInSketch: z.array(z.string().min(1).max(80)).min(1).max(ROSA_ADVICE_OPTIONS.dossiers.length).optional(),
    project: alinaProjectBinding.optional(),
    guidance: guidanceSchema.optional(),
  })
  .strict()
  .refine(({ surface, stage }) => stage !== "plan" || surface === "studio")
  .refine(({ surface, question, selectedInSketch }) => surface === "rosa" || (!selectedInSketch && (surface === "studio" || !question)));

export async function POST(req: NextRequest) {
  const studioAvailable = Boolean(hostedAlina());
  const rosaAvailable = isRosaAlinaTextAvailable();
  if (process.env.VERCEL_ENV === "production" || (!studioAvailable && !rosaAvailable))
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
    if (parsed.data.surface ? !rosaAvailable : !studioAvailable)
      return new Response(null, { status: 404 });
    const { input, stage, run, surface, question, selectedInSketch, project, guidance } = parsed.data;
    const scope = demoAlinaScope(access.user.id, run, OPENCLAW.gatewayToken);
    if (!scope) return run ? new Response(null, { status: 403 }) : unavailable();
    if (
      (stage === "scaffold" && input.scaffoldId) ||
      (stage === "variant" && input.variantId) ||
      (surface === "rosa" &&
        stage === "dossiers" &&
        Array.isArray(input.dossierIds) &&
        input.dossierIds.length)
    )
      return NextResponse.json({ error: "Ditt manuella val är redan sparat." }, { status: 409 });
    let usageTurn: OpenClawChatTurn | null = null;
    try {
      const owned = project ? await readAlinaProject(req, access.user.id, project) : null;
      if (project && !owned) return new Response(null, { status: 404 });
      const plan = await inspectInit(input, { confirmedBuildChoices: surface === "studio" });
      const candidates = stage === "plan" ? studioPlanCandidates(plan, input)
        : adviceCandidates(plan, stage, surface, input.scaffoldId, guidance);
      if (selectedInSketch) {
        const visible = new Set(candidates.map(({ id }) => id));
        if (stage === "dossiers") visible.add("none");
        if (stage === "variant" || (stage === "scaffold" && (guidance?.buildTarget ?? "auto") === "auto")) visible.add("auto");
        const multiple = selectedInSketch.length > 1;
        if (selectedInSketch.some((id) => !visible.has(id)) ||
            (multiple && (stage !== "dossiers" || selectedInSketch.includes("none") || new Set(selectedInSketch).size !== selectedInSketch.length)))
          return new Response(null, { status: 400 });
      }
      const headers = { "Cache-Control": "private, no-store", "X-Alina-Demo-Run": scope.ticket };
      if (!candidates.length) return NextResponse.json({ choices: [] }, { headers });
      const messages = buildAdviceMessages(plan, stage, candidates, access.user.name, {
        project: owned?.facts,
        surface,
        question,
        selectedInSketch,
        manualScaffold: input.scaffoldId,
        manualVariant: input.variantId,
        guidance,
      });
      // F30: our own cost, one `llm_usage` row per gateway call, never billed.
      // Set only once the call is about to be made, so a failure before it writes no row.
      usageTurn = {
        route: ALINA_INIT_ROUTE, userId: access.user.id, guest: false, fastMode: false, startedAt: Date.now(),
        chatId: owned ? project?.chatId ?? null : null, projectId: owned ? project?.projectId ?? null : null,
        versionId: owned ? project?.versionId ?? null : null, workload: "openclaw_demo_advice",
      };
      const { response, route: effective } = await postOpenClawChatCompletion({
        gatewayUrl: OPENCLAW.gatewayUrl,
        gatewayToken: OPENCLAW.gatewayToken,
        route: ALINA_INIT_ROUTE,
        timeoutMs: 90_000,
        signal: req.signal,
        body: {
          stream: false,
          user:
            owned?.conversation ??
            (surface === "rosa"
              ? scope.user
              : alinaConversation(access.user.id, "demo", scope.user, stage)),
          messages,
        },
      });
      usageTurn.route = effective;
      if (!response.ok) {
        recordOpenClawChatTurn(usageTurn, { ok: false, errorCode: `gateway_status_${response.status}` });
        await response.body?.cancel();
        return unavailable();
      }
      // The call was made: an unreadable body is still one successful row, without tokens.
      const payload = (await response.json().catch(() => null)) as unknown;
      recordOpenClawChatTurn(usageTurn, { ok: true, usage: gatewayJsonUsage(payload) });
      const advice = readAdviceReply(
        extractGatewayAssistantText(payload).text,
        candidates,
        { allowHero: surface === "rosa" && stage === "variant", allowOutline: surface === "studio" && stage === "plan", guidance },
      );
      if (!advice) return unavailable();
      return NextResponse.json(advice, { headers });
    } catch (error) {
      // A call that already has its row is not written again (the turn records once).
      if (usageTurn) recordOpenClawChatTurn(usageTurn, { ok: false, errorCode: "gateway_unreachable" });
      if (error instanceof CanvasInputError)
        return NextResponse.json({ error: error.message }, { status: 400 });
      return unavailable();
    }
  });
}
