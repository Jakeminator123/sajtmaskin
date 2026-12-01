import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";

const ASK_POLITELY = String.raw`^(?:(?:kan|skulle|vill) du\s+|(?:could|can|would) you\s+)?`;
const SHOW_OPENER = new RegExp(ASK_POLITELY + uWord("visa|show"), "iu");
const DISCOVERY_OPENER = new RegExp(
  ASK_POLITELY + uWord("sök|sok|hitta|jämför|jamfor|föreslå|foresla|presentera|rekommendera|find|search|compare|suggest|recommend"),
  "iu",
);
const REGISTRY_SUBJECT = uWordRegex("shadcn|register(?:post(?:er)?)?|registry|menyblock|menu blocks?|blockförslag|blockforslag|blockalternativ");
const COMPARISON_SUBJECT = uWordRegex("meny(?:n|er|erna)?|menus?|komponent(?:er|alternativ)?|components?");
const OPTIONS = uWordRegex("alternativ|förslag|forslag|sätt|satt|options?|alternatives?|suggestions?|ways");
const COUNTED_BLOCKS = uWordRegex(
  "(?:två|tva|tre|flera|two|three|several|[2-9])\\s+(?:(?:olika|different)\\s+)?(?:menyblock|menu blocks?|registerposter|registry items?)",
);
const SITE_PLACEMENT = uWordRegex(
  "(?:på|on)\\s+(?:(?:min|vår|den|my|our|the)\\s+)?(?:startsidan|hemsidan|sajten|webbplatsen|home\\s?page|site|website)",
);
const REGISTRY_SOURCE = uWordRegex("(?:från|ur|from)\\s+(?:det\\s+|the\\s+)?(?:shadcn|registret|registry|@sajtmaskin)");
const BUILD_CLAUSE = new RegExp(
  String.raw`(?:[.!?,;:]\s*|\s+(?:och|and|sedan|därefter|then)\s+)(?:(?:kan du|could you|please|sedan|därefter|then)\s+)?` +
    uWord("bygg|bygg om|lägg till|lagg till|ändra|andra|byt|inför|implementera|genomför|spara|build|add|change|replace|implement|save") +
    String.raw`(?!\s+(?:inte|inget|ingen|inga|not|nothing|no)\b)`,
  "iu",
);

const DECLINED_OPTIONS = "(?:dem|de två|de båda|förslagen|alternativen|blocken)";
const DECLINE = new RegExp(
  String.raw`^(?:(?:nej(?:,? tack)?|no(?:,? thanks)?)[,.!]?\s*)?` +
  String.raw`(?:inget av ${DECLINED_OPTIONS}|inga av (?:förslagen|alternativen)|ingendera|ingen av dem|varken det ena eller det andra|` +
  String.raw`(?:jag )?(?:avstår|avstar|avböjer|avbojer|skippar) (?:båda|bada|förslagen|alternativen)|` +
  String.raw`(?:jag )?vill inte (?:ha|använda|välja) (?:något|någon|några) av ${DECLINED_OPTIONS}|` +
  String.raw`neither(?: of (?:them|the (?:options|suggestions)))?)[.!\s]*$`,
  "iu",
);

export function registryAdviceKind(text: string): "compare" | "decline" | null {
  const prompt = text.trim();
  if (DECLINE.test(prompt)) return "decline";
  if (BUILD_CLAUSE.test(prompt)) return null;

  const discovery = DISCOVERY_OPENER.test(prompt);
  const alternatives = OPTIONS.test(prompt);
  if (!discovery && !SHOW_OPENER.test(prompt)) return null;
  const countedChoices = COUNTED_BLOCKS.test(prompt) && !SITE_PLACEMENT.test(prompt);
  if (REGISTRY_SUBJECT.test(prompt) && (discovery || alternatives || countedChoices || REGISTRY_SOURCE.test(prompt))) {
    return "compare";
  }
  if (COMPARISON_SUBJECT.test(prompt) && (discovery || alternatives)) return "compare";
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
