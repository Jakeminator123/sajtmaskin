import { checkDomainForAgent } from "./agent-domain-check";

/**
 * Kundens uttryckliga genväg: en domänfråga får råd och, när ett namn står i
 * texten, ett verifierat uppslag direkt. Alina kan också välja uppslaget själv
 * med åtgärden `check_domain` (B5), så ordgrinden är inte längre enda vägen.
 */
export function isDomainQuestion(question: string): boolean {
  return /(?:domän|dom[aä]nnamn|domain|DNS|CNAME|AAAA|registrera.{0,40}\.[a-z]{2,24}\b|(?:ledig|köp|sök).{0,50}\.[a-z]{2,24}\b|\.[a-z]{2,24}\b.{0,40}(?:ledig|köp))/i.test(
    question,
  );
}

/** Filändelser som ser ut som toppdomäner i en chatt om kod. */
const FILE_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "css", "scss", "md", "mdx", "json", "html", "htm",
  "png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "txt", "pdf", "yml", "yaml", "lock", "env",
]);

/** Första domännamnet i texten, valfri TLD utom filändelser. */
export function domainNameInText(text: string): string | undefined {
  for (const match of text.matchAll(
    /(?:^|[\s"'(])((?:[\p{L}\d-]+\.)+([\p{L}]{2,24}))(?=[\s.,!?;:)"']|$)/giu,
  )) {
    if (!FILE_EXTENSIONS.has(match[2].toLowerCase())) return match[1];
  }
  return undefined;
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
