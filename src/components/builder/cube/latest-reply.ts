/**
 * Det senaste svaret i den gemensamma tidslinjen, som kort text för kubens
 * Chatt-sida (H29 F). Samma ordning som `MessageList` ritar
 * (`buildUnifiedTimeline`); Sajtagentens interna rader och action-block
 * räknas inte, och ett svar utan text hoppas över.
 *
 * Kortet visar aldrig mer än tidslinjen visar kunden. Byggmotorns svar läses
 * därför med samma tolkning som byggkortet (`parseGenerationContent`): kod,
 * `<Thinking>` och kvittots tekniska stycke är inte svaret, och ett bygge som
 * pågår har inget svar än. Resultatraden efter ett bygge
 * (`describePostBuildOutcome`) är skriven för modellen, med versions-id:n, och
 * är en statusrad i tidslinjen: den är inget svar.
 */

import { parseGenerationContent, splitTechnicalDetails } from "@/components/builder/chat/generation-content";
import type { ChatMessage } from "@/lib/builder/types";
import { buildUnifiedTimeline } from "@/lib/builder/unified-timeline";
import { classifyAgentMessage } from "@/lib/openclaw/agent-message-kind";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { customerFacingBuildOutcome } from "@/lib/openclaw/post-build-digest";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";

export interface LatestReply {
  /** Vem som svarade: Alina (Sajtagenten) eller byggmotorn. */
  from: "agent" | "builder";
  id: string;
  /** Svarets text utan markdown, högst `LATEST_REPLY_MAX_CHARS` tecken. */
  text: string;
}

export const LATEST_REPLY_MAX_CHARS = 280;

/** Markdown till löptext: kodblock, rubriker, betoning, länkar och listor. */
export function plainReplyText(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|\*|_|~~|`)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= LATEST_REPLY_MAX_CHARS) return text;
  const cut = text.slice(0, LATEST_REPLY_MAX_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > LATEST_REPLY_MAX_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()} …`;
}

export function latestConversationReply(
  builderMessages: readonly ChatMessage[],
  agentMessages: readonly OpenClawMessage[],
): LatestReply | null {
  const timeline = buildUnifiedTimeline(builderMessages, agentMessages);
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index];
    if (entry.message.role !== "assistant") continue;
    if (entry.kind === "agent") {
      if (classifyAgentMessage(entry.message) === "internal") continue;
      if (customerFacingBuildOutcome(entry.message.content) !== null) continue;
      const text = plainReplyText(parseOpenClawMessage(entry.message.content).visibleContent);
      if (text) return { from: "agent", id: entry.message.id, text };
      continue;
    }
    // Medan bygget strömmar visar byggkortet ingen svarstext, bara läget.
    if (entry.message.isStreaming) continue;
    const { prose } = splitTechnicalDetails(parseGenerationContent(entry.message.content ?? "").proseText);
    const text = plainReplyText(prose);
    if (text) return { from: "builder", id: entry.message.id, text };
  }
  return null;
}
