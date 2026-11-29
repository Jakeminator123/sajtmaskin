import { NextRequest, NextResponse } from "next/server";
import { OPENCLAW } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import {
  decideOpenClawRoutingIntent,
  OPENCLAW_ROUTING_STRATEGY,
  type OpenClawCodeContextMode,
  type OpenClawRoutingIntent,
  type OpenClawChatMessageLike,
} from "@/lib/openclaw/chat-context-policy";
import {
  buildOpenClawContextSystemMessage,
  type OpenClawOwnershipVerifier,
} from "@/lib/openclaw/server-context";
import { describeGatewayError } from "@/lib/openclaw/gateway-response";
import { OPENCLAW_VIDEO_PROPOSAL_PROMPT } from "@/lib/openclaw/video-proposal";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import { resolveOpenClawModelRoute } from "@/lib/openclaw/model-routing";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import { OPENCLAW_PERSONA } from "@/lib/openclaw/persona";
import {
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
} from "@/lib/tenant";

export const runtime = "nodejs";
export const maxDuration = 60;

type ChatRole = "user" | "assistant";

interface ChatMessage {
  role: ChatRole;
  content: string;
}

interface DidChatRequestBody {
  sessionId?: string;
  readTask?: unknown;
  message?: string;
  text?: string;
  input?: string;
  context?: Record<string, unknown> | null;
  recentMessages?: Array<{
    role?: unknown;
    content?: unknown;
  }>;
}

const MAX_SESSION_ID_CHARS = 120;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_MESSAGE_CHARS = 800;

const DID_BRIDGE_SYSTEM_PROMPT = `${OPENCLAW_PERSONA}
Du svarar genom en talande avatar.

OpenClaw/Sajtagenten är en separat assistent- och agentyta. Builderns own-engine, promptassist, brief, verifiering och andra LLM-pass är andra LLM-flöden. Blanda inte ihop dem när du förklarar vad som händer.

Regler:
- Svara alltid på svenska.
- Svara kort, naturligt och pratbart. Tänk talspråk, inte chattroman.
- Håll dig normalt till 1-3 korta meningar.
- Använd inte markdown, kodblock, listor eller länkar.
- Om något är osäkert: säg det kort och tydligt.
- Om OpenClaw- eller systemspecifik infrastruktur är irrelevant för användaren: nämn den inte.
- Om användaren ber om något som kräver webbplatsändring eller builder-ändring: säg kort vad som bör ändras, men låtsas inte att du redan gjort det.`;

function buildRoutingSystemPrompt(intent: OpenClawRoutingIntent): string {
  if (intent === "complex_build") {
    return "För en avancerad bygguppgift, reda ut beroenden och behörigheter. Byggmotorn följer användarens valda byggprofil. Om nivåvalet är relevant, förklara vad Extra hög tillför och låt användaren välja.";
  }
  if (intent === "review") {
    return `Internt läge: review.

Den publika ytan ska fortfarande vara Sajtagenten/avataren. Om djupare analys behövs ska den ske som intern review bakom Sajtagenten (${OPENCLAW_ROUTING_STRATEGY}), inte via en separat synlig agent.

Använd djupare builder- eller kodkontext bara när den finns och verkligen behövs. Leverera sedan ett kort, pratbart svar med de viktigaste slutsatserna.`;
  }

  return `Internt läge: assistans.

Håll dig till kort, naturlig vägledning. Läs inte in mer kod- eller filkontext än frågan motiverar.`;
}

function sanitizeText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function extractUserMessage(body: DidChatRequestBody): string {
  return (
    sanitizeText(body.message, MAX_MESSAGE_CHARS) ||
    sanitizeText(body.text, MAX_MESSAGE_CHARS) ||
    sanitizeText(body.input, MAX_MESSAGE_CHARS)
  );
}

function sanitizeSessionId(value: unknown): string {
  return sanitizeText(value, MAX_SESSION_ID_CHARS);
}

function sanitizeHistory(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-MAX_HISTORY_MESSAGES)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const role = (item as { role?: unknown }).role;
      const content = sanitizeText((item as { content?: unknown }).content, MAX_HISTORY_MESSAGE_CHARS);
      if ((role !== "user" && role !== "assistant") || !content) return null;
      return {
        role,
        content,
      } as ChatMessage;
    })
    .filter((item): item is ChatMessage => Boolean(item));
}

function extractAssistantText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";

  const first = choices[0] as { message?: { content?: unknown } };
  const content = first?.message?.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const maybeText = (part as { text?: unknown }).text;
      return typeof maybeText === "string" ? maybeText : "";
    })
    .join("")
    .trim();
}

async function buildMessages(params: {
  userMessage: string;
  history: ChatMessage[];
  context?: Record<string, unknown> | null;
  verifyOwnership?: OpenClawOwnershipVerifier;
}) {
  const conversationMessages: OpenClawChatMessageLike[] = [
    ...params.history,
    { role: "user", content: params.userMessage },
  ];
  const routingIntent = decideOpenClawRoutingIntent({
    messages: conversationMessages,
  });
  const messages: Array<{ role: "system" | ChatRole; content: string }> = [
    { role: "system", content: DID_BRIDGE_SYSTEM_PROMPT },
    { role: "system", content: buildRoutingSystemPrompt(routingIntent) },
  ];
  let codeContextMode: OpenClawCodeContextMode = "none";

  if (params.context && typeof params.context === "object") {
    const chatId = typeof params.context.chatId === "string" ? params.context.chatId : null;
    if (chatId && await params.verifyOwnership?.(chatId, null)) {
      messages.push({ role: "system", content: OPENCLAW_VIDEO_PROPOSAL_PROMPT });
    }
    const contextMessage = await buildOpenClawContextSystemMessage({
      messages: conversationMessages,
      context: params.context,
      currentCodeMaxChars: 12_000,
      fullCodeContextMaxChars: 120_000,
      manifestFileLimit: 14,
      fullFileLimit: 20,
      verifyOwnership: params.verifyOwnership,
    });
    messages.push({
      role: "system",
      content: contextMessage.content,
    });
    codeContextMode = contextMessage.codeContextMode;
  }

  messages.push(...params.history, { role: "user", content: params.userMessage });
  return { messages, routingIntent, codeContextMode };
}

export async function POST(req: NextRequest) {
  return withRateLimit(req, "did:chat", async () => {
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

    let body: DidChatRequestBody;
    try {
      body = (await req.json()) as DidChatRequestBody;
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 });
    }

    const userMessage = extractUserMessage(body);
    if (!userMessage) {
      return NextResponse.json(
        { success: false, error: "message, text eller input krävs" },
        { status: 400 },
      );
    }

    const sessionId = sanitizeSessionId(body.sessionId) || `avatar-${crypto.randomUUID()}`;
    const history = sanitizeHistory(body.recentMessages);
    if (body.readTask !== undefined) {
      const { answerOpenClawReadTask } = await import("@/lib/openclaw/read-task");
      const readAnswer = await answerOpenClawReadTask(req, body.readTask, userMessage, {
        history,
        context: body.context,
        spoken: true,
      });
      if (!readAnswer.ok) return readAnswer;
      const { answer, sources } = await readAnswer.json() as { answer: string; sources: string[] };
      return NextResponse.json({ success: true, sessionId, reply: answer, sources });
    }

    // Cross-tenant guard (Codex P1): the avatar bridge may only read generated
    // files for a chat/version the REQUESTER owns. Without this, a public avatar
    // visitor (or a forged id) could pull the site owner's generated source.
    const ownedChats = new Map<string, ReturnType<typeof getEngineChatByIdForRequest>>();
    const verifyOwnership: OpenClawOwnershipVerifier = async (cid, vid) => {
      if (vid) {
        const scoped = await getEngineVersionForChatByIdForRequest(
          req,
          cid,
          vid,
        ).catch(() => null);
        return scoped ? { chatId: cid, versionId: scoped.version.id } : null;
      }
      let lookup = ownedChats.get(cid);
      if (!lookup) {
        lookup = getEngineChatByIdForRequest(req, cid).catch(() => null);
        ownedChats.set(cid, lookup);
      }
      const chat = await lookup;
      return chat ? { chatId: cid, versionId: null } : null;
    };

    try {
      const { messages, routingIntent, codeContextMode } = await buildMessages({
        userMessage,
        history,
        context: body.context,
        verifyOwnership,
      });
      const modelRoute = resolveOpenClawModelRoute({
        enabled: OPENCLAW.modelRoutingEnabled,
        surface: "did",
        routingIntent,
        codeContextMode,
      });
      const { response: upstream, route: effectiveRoute } = await postOpenClawChatCompletion({
        gatewayUrl,
        gatewayToken,
        route: modelRoute,
        body: {
          stream: false,
          messages,
        },
        timeoutMs: 45_000,
      });

      if (!upstream.ok) {
        console.warn(
          `[did/chat] gateway status=${upstream.status} lane=${effectiveRoute.lane}`,
        );
        return NextResponse.json(
          {
            success: false,
            error: "Gateway error",
            status: upstream.status,
          },
          { status: upstream.status >= 500 ? 502 : upstream.status },
        );
      }

      const payload = (await upstream.json().catch(() => null)) as unknown;
      const reply = extractAssistantText(payload);
      if (!reply) {
        // A 200 with no assistant text usually means the gateway's model chain
        // failed (quota, provider auth) and put the reason in an error envelope
        // instead. Report the classified reason rather than a bare empty
        // answer, but keep the raw upstream text in the server log only — this
        // response reaches a public avatar visitor.
        const gatewayError = describeGatewayError(payload);
        if (gatewayError) {
          console.warn(
            `[did/chat] gateway returned no answer (${gatewayError.kind}): ${gatewayError.detail}`,
          );
        }
        return NextResponse.json(
          {
            success: false,
            error: gatewayError
              ? gatewayError.message
              : "Tomt svar från avatar-bridgen",
          },
          { status: 502 },
        );
      }

      return NextResponse.json({
        success: true,
        sessionId,
        provider: "openclaw-avatar-bridge",
        reply,
        text: reply,
      });
    } catch (error) {
      console.warn("[did/chat] gateway unreachable:", error);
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
