import { NextRequest, NextResponse } from "next/server";
import { OPENCLAW } from "@/lib/config";
import { prepareCredits } from "@/lib/credits/server";
import { InsufficientCreditsError } from "@/lib/db/services/transactions";
import { withRateLimit } from "@/lib/rate-limit";
import { resolveFileContext } from "@/lib/openclaw/resolve-file-context";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import {
  gatewayJsonUsage,
  recordOpenClawChatTurn,
  type OpenClawChatTurn,
} from "@/lib/openclaw/gateway-usage";
import { resolveOpenClawModelRoute } from "@/lib/openclaw/model-routing";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import {
  getEngineVersionForChatByIdForRequest,
  getLatestEngineVersionForChatForRequest,
} from "@/lib/tenant";

export const runtime = "nodejs";
export const maxDuration = 60;

interface TipsRequestBody {
  context?: Record<string, unknown> | null;
}

const DEFAULT_UI_SURFACES = [
  "vänster chatpanel",
  "Mer-menyn (import, runtime, ZIP)",
  "Visa diagnostik på en version",
  "previewpanelen",
  "sidchipsen under Preview",
  "Kodvy",
  "Elementregister",
  "versionspanelen till höger",
  "Projektets miljövariabler",
  "Publicera-knappen",
  "den genererade sidan/koden",
];

const TIPS_SYSTEM_PROMPT = `Du är Alina, sajtagenten i Sajtmaskin. Du ger KORTA, konkreta och handlingsbara tips i buildern.

Regler:
- Svara alltid på svenska.
- Ge 1-2 korta tips (max 2).
- Varje tips ska vara max ~180 tecken och börja med ett verb.
- Håll fokus på nästa praktiska steg i buildern (innehåll, struktur, CTA, UX, tydlighet).
- Hitta ALDRIG på UI-ytor som inte uttryckligen finns i kontexten.
- Nämn inte "sida", "panel", "flik", "dialog" eller liknande om den ytan inte finns i listan över tillgängliga builder-ytor.
- Om en ändring hör hemma i den genererade appen och inte i builder-UI:t: säg det uttryckligen, t.ex. "uppdatera i den genererade sidan/koden" eller nämn relevant fil om den syns i filmanifestet.
- Om du är osäker på exakt UI-plats: beskriv handlingen utan att hitta på en plats.
- Upprepa inte hela chatten. Summera inte lång text.
- Nämn aldrig intern infrastruktur eller leverantörer.
- Om kontext saknas: ge ett generellt men användbart byggtips i 1 punkt.

Svara ENBART med tipstext (inga rubriker, ingen inledning).`;

function normalizeText(value: unknown, max = 600): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : "";
}

function buildTipsContextBlock(ctx: Record<string, unknown>): string {
  const parts: string[] = ["[BUILDER-TIPS-KONTEXT]"];

  const page = normalizeText(ctx.page, 80);
  const chatId = normalizeText(ctx.chatId, 120);
  const activeVersionId = normalizeText(ctx.activeVersionId, 120);
  const demoUrl = normalizeText(ctx.demoUrl, 280);
  const projectId = normalizeText(ctx.projectId, 120);
  const latestAssistantMessage = normalizeText(ctx.latestAssistantMessage, 800);
  const latestUserMessage = normalizeText(ctx.latestUserMessage, 500);
  const uiSurfaces = Array.isArray(ctx.uiSurfaces)
    ? ctx.uiSurfaces.slice(0, 20).map((value) => normalizeText(value, 120)).filter(Boolean)
    : DEFAULT_UI_SURFACES;

  if (page) parts.push(`Sida: ${page}`);
  if (projectId) parts.push(`Projekt-ID: ${projectId}`);
  if (chatId) parts.push(`Chatt-ID: ${chatId}`);
  if (activeVersionId) parts.push(`Aktiv version: ${activeVersionId}`);
  if (demoUrl) parts.push(`Demo-URL: ${demoUrl}`);
  if (uiSurfaces.length > 0) {
    parts.push("\nTillgängliga builder-ytor:");
    parts.push(...uiSurfaces.map((surface) => `- ${surface}`));
  }

  if (latestUserMessage) {
    parts.push(`\nSenaste användarmeddelande:\n${latestUserMessage}`);
  }

  if (latestAssistantMessage) {
    parts.push(`\nSenaste AI-svar i buildern:\n${latestAssistantMessage}`);
  }

  if (Array.isArray(ctx.recentMessages) && ctx.recentMessages.length > 0) {
    parts.push("\nKort historik:");
    const recent = ctx.recentMessages
      .slice(-4)
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const role = normalizeText((item as { role?: unknown }).role, 20);
        const content = normalizeText((item as { content?: unknown }).content, 200);
        if (!role || !content) return null;
        return `- ${role}: ${content}`;
      })
      .filter((line): line is string => Boolean(line));
    parts.push(...recent);
  }

  const fileManifest = normalizeText(ctx._fileManifest, 6_000);
  if (fileManifest) {
    parts.push(`\n[FILMANIFEST]\n${fileManifest}\n[/FILMANIFEST]`);
  } else {
    const currentCode = normalizeText(ctx.currentCode, 2200);
    if (currentCode) {
      parts.push(`\nKodavsnitt:\n\`\`\`\n${currentCode}\n\`\`\``);
    }
  }

  parts.push("[/BUILDER-TIPS-KONTEXT]");
  return parts.join("\n");
}

function extractAssistantText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";

  const first = choices[0] as { message?: { content?: unknown } };
  const content = first?.message?.content;

  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";

  const text = content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const maybeText = (part as { text?: unknown }).text;
      return typeof maybeText === "string" ? maybeText : "";
    })
    .join("")
    .trim();

  return text;
}

const UI_LOCATION_REWRITES: Array<[RegExp, string]> = [
  [/\bSEO-panelen\b/giu, "Visa diagnostik på en version"],
  [/\bSEO-sidan\b/giu, "Visa diagnostik på en version"],
];

const GENERIC_UNKNOWN_UI_RE =
  /\b(?:gå till|öppna|visa|använd|kolla)\s+[^.!?\n]{0,80}?(?:sidan|panelen|fliken|dialogen|vyn)\b/iu;

function mentionsKnownSurface(text: string): boolean {
  const known = [
    "launch readiness",
    "mer-meny",
    "mer-menyn",
    "diagnostik",
    "visa diagnostik",
    "preview",
    "kodvy",
    "elementregister",
    "versionspanelen",
    "miljövariabler",
    "publicera-knappen",
    "genererade sidan",
    "koden",
  ];
  const lower = text.toLowerCase();
  return known.some((surface) => lower.includes(surface));
}

function normalizeTipText(text: string): string {
  let normalized = text.trim();
  for (const [pattern, replacement] of UI_LOCATION_REWRITES) {
    normalized = normalized.replace(pattern, replacement);
  }

  if (GENERIC_UNKNOWN_UI_RE.test(normalized) && !mentionsKnownSurface(normalized)) {
    normalized = normalized.replace(
      GENERIC_UNKNOWN_UI_RE,
      "uppdatera det i den genererade sidan/koden eller i rätt synlig builder-yta",
    );
  }

  return normalized;
}

export async function POST(req: NextRequest) {
  return withRateLimit(req, "openclaw:tips", async () => {
    const surface = getOpenClawSurfaceStatus();
    const gatewayUrl = OPENCLAW.gatewayUrl;
    const gatewayToken = OPENCLAW.gatewayToken;

    if (!surface.surfaceEnabled) {
      return NextResponse.json(
        {
          success: false,
          error: "OpenClaw surface disabled",
          surfaceStatus: surface.surfaceStatus,
          blockers: surface.blockers,
        },
        { status: 503 },
      );
    }

    const creditCheck = await prepareCredits(req, "openclaw.tip");
    if (!creditCheck.ok) return creditCheck.response;

    let body: TipsRequestBody;
    try {
      body = (await req.json()) as TipsRequestBody;
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 });
    }

    const context: Record<string, unknown> =
      body.context && typeof body.context === "object"
        ? { ...body.context }
        : {};

    // Never accept generated-file context from the browser. It is both
    // untrusted prompt input and an ownership bypass; any manifest below is
    // rebuilt from a request-scoped chat/version lookup.
    delete context._fileManifest;

    const tipChatId = typeof context.chatId === "string" ? context.chatId : "";
    const tipVersionId =
      typeof context.activeVersionId === "string" ? context.activeVersionId : "";
    let ownedVersionId: string | null = null;
    if (tipChatId) {
      const scopedVersion = tipVersionId
        ? await getEngineVersionForChatByIdForRequest(req, tipChatId, tipVersionId).catch(
            () => null,
          )
        : await getLatestEngineVersionForChatForRequest(req, tipChatId).catch(() => null);
      if (!scopedVersion) {
        return NextResponse.json(
          { success: false, error: "Chat or version not found" },
          { status: 404 },
        );
      }
      ownedVersionId = scopedVersion.version.id;
      const fc = await resolveFileContext(tipChatId, scopedVersion.version.id, {
        includeFullText: false,
        maxManifestFiles: 14,
      });
      if (fc) {
        context._fileManifest = fc.manifest;
      }
    }

    const modelRoute = resolveOpenClawModelRoute({
      enabled: OPENCLAW.modelRoutingEnabled,
      surface: "tips",
      routingIntent: "general",
    });
    // F30: the gateway call is our own cost, one `llm_usage` row, never in a
    // version's billing; the tip's fixed price above is unchanged.
    const usageTurn: OpenClawChatTurn = {
      route: modelRoute,
      userId: creditCheck.user?.id ?? null,
      guest: false,
      fastMode: false,
      startedAt: Date.now(),
      chatId: ownedVersionId ? tipChatId : null,
      versionId: ownedVersionId,
      workload: "openclaw_tips",
    };
    try {
      const { response: upstream, route: effectiveRoute } = await postOpenClawChatCompletion({
        gatewayUrl,
        gatewayToken,
        route: modelRoute,
        body: {
          stream: false,
          temperature: 0.4,
          messages: [
            { role: "system", content: TIPS_SYSTEM_PROMPT },
            { role: "system", content: buildTipsContextBlock(context) },
            { role: "user", content: "Ge 1-2 korta builder-tips nu." },
          ],
        },
        timeoutMs: 45_000,
      });
      usageTurn.route = effectiveRoute;

      if (!upstream.ok) {
        recordOpenClawChatTurn(usageTurn, { ok: false, errorCode: `gateway_status_${upstream.status}` });
        console.warn(
          `[openclaw/tips] gateway status=${upstream.status} lane=${effectiveRoute.lane}`,
        );
        return NextResponse.json(
          { success: false, error: "Gateway error", status: upstream.status },
          { status: upstream.status >= 500 ? 502 : upstream.status },
        );
      }

      const payload = (await upstream.json().catch(() => null)) as unknown;
      recordOpenClawChatTurn(usageTurn, { ok: true, usage: gatewayJsonUsage(payload) });
      const tipText = normalizeTipText(extractAssistantText(payload)).slice(0, 700);
      if (!tipText) {
        return NextResponse.json(
          { success: false, error: "Tomt svar från tipsgeneratorn" },
          { status: 502 },
        );
      }

      // Fasta drag får aldrig ge minussaldo (H03). Tipset har inte lämnats ut
      // än, så ett kapplöpt drag nekas med 402 i stället för att övertrassera.
      try {
        await creditCheck.commit({ rejectIfNegative: true });
      } catch (chargeError) {
        if (chargeError instanceof InsufficientCreditsError) {
          return NextResponse.json(
            {
              success: false,
              error: `Du behöver ${chargeError.required} credits för AI-tips. Du har ${chargeError.available} credits.`,
              insufficientCredits: true,
              required: chargeError.required,
              current: chargeError.available,
            },
            { status: 402 },
          );
        }
        throw chargeError;
      }
      return NextResponse.json({
        success: true,
        tip: tipText,
        cost: creditCheck.cost,
      });
    } catch (error) {
      // No-op when the call already has its row (the turn records once).
      recordOpenClawChatTurn(usageTurn, { ok: false, errorCode: "gateway_unreachable" });
      console.warn("[openclaw/tips] gateway unreachable:", error);
      return NextResponse.json(
        {
          success: false,
          error: "Gateway unreachable",
          detail: "Upstream request failed",
        },
        { status: 502 },
      );
    }
  });
}
