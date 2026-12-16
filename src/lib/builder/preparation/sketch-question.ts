import { LIBRARY_LIMITS } from "@/lib/alina-library/contract";
import { requestedWebAddresses } from "@/lib/openclaw/source-page";

const instruction = "Gör ett konkret skissförslag med skissverktyget utifrån min beskrivning. " +
  "Föreslå sidstruktur, ordning på sektionerna och en sammanhållen visuell stil. " +
  "Om jag ber dig utgå från en webbsida, läs den och föreslå relevanta bilder som jag kan välja.";
const prefix = instruction + "\n\nMin beskrivning:\n";
const max = LIBRARY_LIMITS.maxQuestionChars;

/**
 * The project keeps the full build order. The question has a separate, smaller budget.
 * A partial URL would grant the reader access to a different page, so trim only at
 * whitespace and keep whole links (including ones in the middle) within the budget.
 */
export function sketchQuestion(text: string): { question: string; shortened: boolean } {
  const full = prefix + text;
  if (full.length <= max) return { question: full, shortened: false };
  const middle = "\n[…]\n";
  const label = "\nNämnda webbadresser:\n";
  const available = max - prefix.length - middle.length;
  let links = "";
  for (const address of new Set(requestedWebAddresses(text))) {
    const next = (links ? links + "\n" : label) + address;
    if (next.length <= available - 600) links = next;
  }
  const space = available - links.length;
  const left = Math.floor(space / 2);
  const beginning = text.slice(0, left).replace(/\S*$/u, "");
  const end = text.slice(-(space - left)).replace(/^\S*/u, "");
  return { question: prefix + beginning + middle + end + links, shortened: true };
}
