import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";

const ADVICE_OPENER = new RegExp(
  String.raw`^(?:(?:kan|skulle|vill) du\s+|(?:could|can|would) you\s+)?` +
  uWord("visa|sök|sok|hitta|jämför|jamfor|föreslå|foresla|presentera|rekommendera|show|find|search|compare|suggest|recommend"),
  "iu",
);
const REGISTRY_SUBJECT = uWordRegex("shadcn|register(?:post(?:er)?)?|registry|menyblock|menu blocks?|komponent(?:er|alternativ)?|components?|blockförslag|blockforslag|blockalternativ");
const MENU_COMPARISON = uWordRegex("meny(?:n|er|erna)?|menus?");
const OPTIONS = uWordRegex("två|tva|tre|flera|alternativ|förslag|forslag|sätt|satt|two|three|options?|alternatives?|ways|[2-9]");
const DECLINE = /^(?:(?:nej(?: tack)?|no(?: thanks)?)[,.!]?\s*)?(?:inget av (?:dem|de två|förslagen|alternativen|blocken)|inga av (?:förslagen|alternativen)|ingendera|ingen av dem|varken det ena eller det andra|(?:jag )?(?:avstår|avstar|avböjer|avbojer|skippar) (?:båda|bada|förslagen|alternativen)|neither(?: of (?:them|the (?:options|suggestions)))?)[.!\s]*$/iu;

export function registryAdviceKind(text: string): "compare" | "decline" | null {
  const prompt = text.trim();
  if (DECLINE.test(prompt)) return "decline";
  if (ADVICE_OPENER.test(prompt) && (
    REGISTRY_SUBJECT.test(prompt) || (MENU_COMPARISON.test(prompt) && OPTIONS.test(prompt))
  )) return "compare";
  return null;
}

export function registryAdvicePrompt(kind: "compare" | "decline"): string {
  if (kind === "decline") {
    return "Kunden avstår från förslagen. Bekräfta kort och lämna sajten orörd. Svara endast med text, utan åtgärdsblock.";
  }
  return [
    "Det här är en rådgivningstur. Svara endast med text och använd inga åtgärdsblock.",
    "Sök med shadcn__search_registry. Använd shadcn__read_registry_item separat för varje ID som du tänker föreslå.",
    "För matmeny, sök 'restaurant food menu' i @sajtmaskin. Jämför hur rätter och priser visas på mobil och dator.",
    "Numrera alternativen. Återge posternas exakta ID och visa eventuell previewImageUrl som en Markdown-bild.",
    "Om ett verktyg eller registret är otillgängligt eller saknar en passande post, säg det kort och föreslå en egen meny eller komponent i sajten. Hitta inte på ett register-ID eller en bild.",
  ].join("\n");
}
