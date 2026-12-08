import { classifyAgentMessage } from "@/lib/openclaw/agent-message-kind";
import { KNOWN_BARE_DOMAIN_TLDS } from "@/lib/openclaw/source-page";
import { checkDomainForAgent } from "./agent-domain-check";

/**
 * Toppdomäner som ett namn utan `https://` får sluta på (samma stängda lista
 * som sidläsningen, `source-page.ts`). Chatten är full av punktord som inte
 * är domäner: förkortningar (`t.ex.`, `m.m.`, `bl.a.`) och filnamn
 * (`page.tsx`, `globals.css`). Andra toppdomäner kollar Alina själv med
 * `check_domain` (B5); den här genvägen ska bara slå till när namnet är tydligt.
 */
const TLDS = KNOWN_BARE_DOMAIN_TLDS.join("|");

const DOMAIN_QUESTION = new RegExp(
  String.raw`(?:domän|dom[aä]nnamn|domain|DNS|CNAME|AAAA|registrera.{0,40}\.(?:${TLDS})\b|` +
    // \b: `besök` är inget `sök`, `inköp` inget `köp`.
    String.raw`\b(?:ledig|köp|sök).{0,50}\.(?:${TLDS})\b|\.(?:${TLDS})\b.{0,40}\b(?:ledig|köp))`,
  "i",
);

/**
 * Kundens uttryckliga genväg: en domänfråga får råd och, när ett namn står i
 * texten, ett verifierat uppslag direkt. Alina kan också välja uppslaget själv
 * med åtgärden `check_domain` (B5), så ordgrinden är inte längre enda vägen.
 *
 * Bara kundens egen fråga: chat-routen tar senaste user-turen, och en intern
 * returtur (`[Domänkoll]`, `[Webbsida]`, `[Filinnehåll]` …) är också en
 * user-tur. Uppslaget är då redan gjort, och webbtext får aldrig starta ett nytt.
 */
export function isDomainQuestion(question: string): boolean {
  if (classifyAgentMessage({ role: "user", content: question }) === "internal") return false;
  return DOMAIN_QUESTION.test(question);
}

// Giltiga etiketter (inget bindestreck först eller sist, högst 63 tecken) och en känd toppdomän.
const DOMAIN_CANDIDATE = new RegExp(
  String.raw`(?:^|[\s"'(])((?:[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?\.)+(?:${TLDS}))(?=[\s)"']|[.,!?;:](?![\p{L}\d])|$)`,
  "giu",
);
const DOMAIN_INTENT = /(?:domän|dom[aä]nnamn|domain|\bledig|\bköp|\bregistrera|\bboka)/giu;
const INTENT_REACH = 60;

/**
 * Det mest sannolika domännamnet i texten: det som står närmast ett
 * domänord («är bageriet.se ledig?»), annars det första giltiga namnet.
 */
export function domainNameInText(text: string): string | undefined {
  const intents = [...text.matchAll(DOMAIN_INTENT)].map((match) => ({
    start: match.index ?? 0, end: (match.index ?? 0) + match[0].length,
  }));
  let first: string | undefined;
  let best: { name: string; gap: number } | undefined;
  for (const match of text.matchAll(DOMAIN_CANDIDATE)) {
    const name = match[1];
    const start = (match.index ?? 0) + match[0].length - name.length;
    const end = start + name.length;
    first ??= name;
    for (const intent of intents) {
      const gap = Math.max(0, intent.start - end, start - intent.end);
      if (gap <= INTENT_REACH && (!best || gap < best.gap)) best = { name, gap };
    }
  }
  return best?.name ?? first;
}

export async function domainAdvice(
  question: string,
  chatId: string,
  userId: string,
): Promise<string> {
  const instruction =
    "Kundens sajt publiceras på Vercel. För domänköp eller koppling, hänvisa till knappen Sök eller koppla domän. Kunden lämnar innehavaruppgifter och godkänner priset i byggaren. Föreslå gärna namn. Ange tillgänglighet och pris endast med belagd uppgift.";
  const name = domainNameInText(question);
  if (!name) return instruction;
  const check = await checkDomainForAgent(name, { chatId, userId });
  if ("error" in check) return instruction;
  return (
    instruction +
    "\nBekräftade uppgifter för detta namn och denna kunds chatt:\n" +
    JSON.stringify(check)
  );
}
