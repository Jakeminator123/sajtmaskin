import { NextRequest, NextResponse } from "next/server";
import { alinaAvailable, alinaUser, alinaVisitor, forwardAlina, type AlinaAccountVisitor, type AlinaVisitor } from "@/lib/avatar/alina-local";
import { ALINA_VOICE_UNAVAILABLE_COPY, alinaSameOrigin } from "@/lib/avatar/alina-audience";
import { alinaCampaignVisitor, type AlinaCampaignVisitor } from "@/lib/avatar/alina-campaign-pass";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import {
  ALINA_SPEECH_MAX_CHARS,
  alinaSpeechChars,
  alinaSpeechCostCents,
  alinaWelcomeName,
  alinaWelcomeText,
  chargeAlinaCampaignSpeech,
  chargeAlinaSpeech,
  peekAlinaCampaignSpeech,
  peekAlinaSpeech,
  recordAlinaSpeech,
  type AlinaSpeechDecision,
} from "@/lib/avatar/alina-speech-budget";
import { requireAdminAccess } from "@/lib/auth/admin";
import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { buildPersonalAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { isAlinaVoiceScriptPart } from "@/lib/kostnadsfri/alina-voice-lines";
import { readQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { hasQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";

type Context = { params: Promise<{ path: string[] }> };

const privateHeaders = { "Cache-Control": "private, no-store" };

/** The page keeps plain text; `reason` says why (H30). */
function textOnly(reason: string) {
  return NextResponse.json({ enabled: false, reason }, { headers: privateHeaders });
}

/**
 * Hosted config for the audience in `ALINA_AVATAR_AUDIENCE`. Everyone it does
 * not admit, a customer at a daily cap and a talserver that does not answer
 * get 200 `{ enabled: false }`. A customer's scene always uses timed visemes.
 * A visitor that no account admits may still hold the campaign page's pass
 * (H30 PR B); its caps are the page's and the shared one (`campaign_cap`,
 * `global_cap`).
 */
async function hostedConfig(request: NextRequest) {
  const access = await alinaVisitor(request);
  if (!access.ok) {
    const campaign = await alinaCampaignVisitor(request);
    if (campaign) return customerConfig(request, campaign, await peekAlinaCampaignSpeech(campaign.slug));
    return textOnly(access.status === 503 ? "unavailable" : "audience");
  }
  const { visitor } = access;
  if (visitor.admin) return forwardAlina(request, "/api/alina/config", undefined, undefined, visitor);
  return customerConfig(request, visitor, await peekAlinaSpeech(visitor.userId));
}

async function customerConfig(request: NextRequest, visitor: AlinaVisitor, budget: AlinaSpeechDecision) {
  if (!budget.ok) return textOnly(budget.reason);
  const response = await forwardAlina(request, "/api/alina/config", undefined, undefined, visitor);
  if (!response.ok) {
    await response.body?.cancel();
    return textOnly("unavailable");
  }
  const settings = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (settings?.enabled !== true) return textOnly("off");
  return NextResponse.json({ ...settings, method: "visemes" }, { headers: privateHeaders });
}

/**
 * The campaign page's pass may say only the page's own script (H30 PR B): a
 * reply that is exactly one of the scene's speech requests for a line of the
 * start the page shows, while the proposal is live and the builder has not
 * opened (the demo route offers the voice on the same terms). Anything else is
 * refused before a charge. The reply is charged to the page's bucket and spoken as
 * `campaign-<slug>` with timed visemes.
 */
async function campaignSpeech(request: NextRequest, visitor: AlinaCampaignVisitor, input: Record<string, unknown>) {
  const scriptOnly = input.kind === "reply" && input.voice === undefined && input.tempo === undefined &&
    input.testName === undefined && (input.method === undefined || input.method === "visemes");
  if (!scriptOnly) return NextResponse.json({}, { status: 403 });
  if (typeof input.text !== "string") return NextResponse.json({}, { status: 400 });
  if (!alinaSameOrigin(request))
    return NextResponse.json({ error: "Begäran måste komma från samma sajt." }, { status: 403 });
  const text = input.text.trim();
  let page: Awaited<ReturnType<typeof getKostnadsfriPageBySlug>>;
  try {
    page = await getKostnadsfriPageBySlug(visitor.slug);
  } catch {
    return NextResponse.json({ error: ALINA_VOICE_UNAVAILABLE_COPY }, { status: 503, headers: privateHeaders });
  }
  const live = page && !hasQuickBuilderCampaignMarker(page.extra_data) && readQuickDemo(page);
  if (!page || !live || !isAlinaVoiceScriptPart(buildPersonalAlinaStart(live.site, page), text))
    return NextResponse.json({ error: ALINA_VOICE_UNAVAILABLE_COPY }, { status: 403, headers: privateHeaders });
  const charged = await chargeAlinaCampaignSpeech(visitor.slug, alinaSpeechCostCents(text));
  if (!charged.ok) {
    return NextResponse.json({ error: ALINA_VOICE_UNAVAILABLE_COPY, reason: charged.reason },
      { status: charged.reason === "unavailable" ? 503 : 429, headers: privateHeaders });
  }
  const response = await forwardAlina(request, "/api/alina/speech", { kind: "reply", text, method: "visemes" },
    undefined, visitor);
  if (response.ok) recordAlinaSpeech({ campaign: visitor.slug, text, kind: "reply", admin: false });
  return response;
}

export async function GET(request: NextRequest, context: Context) {
  const route = (await context.params).path.join("/");
  if (route === "config" && hostedAlina()) return hostedConfig(request);
  if (route === "config" || route === "runtime")
    return forwardAlina(request, "/api/alina/" + route);
  if (!alinaAvailable(request) || !/^(jobs|media)\/[a-f0-9]{32}$/.test(route))
    return NextResponse.json({}, { status: 404 });
  const wait = route.startsWith("jobs/") && request.nextUrl.searchParams.get("wait") === "1";
  const target = "/api/alina/" + route + (wait ? "?wait=1" : "");
  if (hostedAlina()) {
    const access = await alinaVisitor(request);
    if (access.ok) return forwardAlina(request, target, undefined, undefined, access.visitor);
    // The campaign page's pass reads only its own jobs (owner `campaign-<slug>`, H30 PR B).
    const campaign = await alinaCampaignVisitor(request);
    if (!campaign) return NextResponse.json({}, { status: access.status });
    return forwardAlina(request, target, undefined, undefined, campaign);
  }
  const { owner } = await alinaUser(request);
  return forwardAlina(request, target, undefined, owner);
}

export async function POST(request: NextRequest, context: Context) {
  const route = (await context.params).path.join("/");
  if (!alinaAvailable(request) || !["speech", "audition", "activity", "diagnostics"].includes(route))
    return NextResponse.json({}, { status: 404 });
  const raw = await request.text();
  if (raw.length > 6000) return NextResponse.json({ error: "För lång replik." }, { status: 413 });
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return NextResponse.json({}, { status: 400 });
  }
  if (route === "diagnostics") {
    if (!["accounts", "openai"].includes(input?.check))
      return NextResponse.json({}, { status: 400 });
    return forwardAlina(request, "/api/alina/diagnostics", { check: input.check });
  }
  if (route === "activity") {
    const idleForMs = input?.idleForMs ?? 0;
    if (!Number.isInteger(idleForMs) || idleForMs < 0 || idleForMs > 15000)
      return NextResponse.json({}, { status: 400 });
    if (input?.method !== undefined && !["visemes", "musetalk"].includes(input.method))
      return NextResponse.json({}, { status: 400 });
    return forwardAlina(request, "/api/alina/activity", { idleForMs,
      ...(input?.method ? { method: input.method } : {}) });
  }
  if (!input || !["welcome", "reply"].includes(input.kind))
    return NextResponse.json({}, { status: 400 });
  if (input.method !== undefined && !["visemes", "musetalk"].includes(input.method))
    return NextResponse.json({}, { status: 400 });
  const voicePreview = input.voice !== undefined || input.tempo !== undefined;
  if (voicePreview && (!["sanna", "eva", "vera"].includes(input.voice) ||
    typeof input.tempo !== "number" || input.tempo < 0.7 || input.tempo > 1.25))
    return NextResponse.json({}, { status: 400 });
  // Hosted speech goes to the audience in ALINA_AVATAR_AUDIENCE (H30). An
  // audition stays with the admin gate in forwardAlina.
  let visitor: AlinaAccountVisitor | undefined;
  if (route === "speech" && hostedAlina()) {
    const access = await alinaVisitor(request);
    if (!access.ok) {
      // Tried only when no account is admitted: admin and accounts keep PR A's path.
      const campaign = await alinaCampaignVisitor(request);
      if (!campaign) return NextResponse.json({}, { status: access.status });
      return campaignSpeech(request, campaign, input);
    }
    visitor = access.visitor;
  }
  const customer = visitor !== undefined && !visitor.admin;
  // Voice and tempo belong to the director's audition.
  if (customer && voicePreview) return NextResponse.json({}, { status: 403 });
  const { owner, name } = visitor ? { owner: undefined, name: visitor.name } : await alinaUser(request);
  let displayName = name;
  if (input.kind === "welcome" && typeof input.testName === "string" && input.testName.trim()) {
    if (visitor && !visitor.admin) return NextResponse.json({}, { status: 403 });
    if (!visitor) {
      const admin = await requireAdminAccess(request);
      if (!admin.ok) return admin.response;
    }
    displayName = input.testName.trim().slice(0, 45);
  }
  // Hosted speech sends exactly what the cap counted: the trimmed reply (JS
  // trims more than Python's strip, e.g. U+FEFF) and a customer's first name.
  const text = visitor && typeof input.text === "string" ? input.text.trim() : input.text;
  const welcomeName = customer ? alinaWelcomeName(displayName) : displayName;
  const body =
    input.kind === "welcome"
      ? { kind: "welcome", name: welcomeName }
      : { kind: "reply", text };
  // A customer's reply never starts a GPU: timed visemes only.
  const method = customer ? "visemes" : input.method;
  const payload = { ...body, ...(method ? { method } : {}),
    ...(voicePreview ? { voice: input.voice, tempo: input.tempo } : {}) };
  if (!visitor) return forwardAlina(request, "/api/alina/" + route, payload, owner);

  const spoken = input.kind === "welcome" ? alinaWelcomeText(welcomeName)
    : typeof text === "string" ? text : "";
  if (customer) {
    // Before any charge: forwardAlina would refuse a cross-site write after it.
    if (!alinaSameOrigin(request))
      return NextResponse.json({ error: "Begäran måste komma från samma sajt." }, { status: 403 });
    const chars = alinaSpeechChars(spoken);
    if (chars < 1 || chars > ALINA_SPEECH_MAX_CHARS)
      return NextResponse.json({ error: `Repliken får innehålla 1–${ALINA_SPEECH_MAX_CHARS} tecken.` }, { status: 400 });
    const charged = await chargeAlinaSpeech(visitor.userId, alinaSpeechCostCents(spoken));
    if (!charged.ok) {
      return NextResponse.json({ error: ALINA_VOICE_UNAVAILABLE_COPY, reason: charged.reason },
        { status: charged.reason === "unavailable" ? 503 : 429, headers: privateHeaders });
    }
  }
  const response = await forwardAlina(request, "/api/alina/speech", payload, undefined, visitor);
  if (response.ok) recordAlinaSpeech({ userId: visitor.userId, text: spoken, kind: input.kind, admin: visitor.admin });
  return response;
}
