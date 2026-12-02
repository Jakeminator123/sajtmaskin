import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";

const ASK_POLITELY = String.raw`^(?:(?:kan|skulle|vill) du\s+|(?:could|can|would) you\s+)?`;
const SHOW_OPENER = new RegExp(ASK_POLITELY + uWord("visa|show"), "iu");
const EXPLANATION_OPENER = new RegExp(SHOW_OPENER.source + "\\s+" + uWord("hur|how"), "iu");
const DISCOVERY_OPENER = new RegExp(
  ASK_POLITELY + uWord("sök|sok|hitta|jämför|jamfor|föreslå|foresla|presentera|rekommendera|find|search|compare|suggest|recommend"),
  "iu",
);
const REGISTRY_SUBJECT = uWordRegex("shadcn|register(?:post(?:er)?|block)?|registry|menyblock|menu blocks?|hero[- ]?block|pris[- ]?block|faq[- ]?block|blockförslag|blockforslag|blockalternativ");
const COMPARISON_SUBJECT = uWordRegex("meny(?:n|er|erna)?|menus?|komponent(?:er|alternativ)?|components?|hero(?:n|sektion(?:en)?)?|pris(?:del(?:en)?|sektion(?:en)?)|pricing|faq|vanliga frågor");
const OPTIONS = uWordRegex("alternativ|förslag|forslag|sätt|satt|options?|alternatives?|suggestions?|ways");
const TYPOGRAPHY = uWordRegex("typsnitt|typografi|fonts?|typefaces?|typography");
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

const USE_CLAUSE_SEPARATOR = /[.!?;:\n]\s*|,(?!\s*(?:om|if)\b)\s*|\s+(?:och|and|sedan|därefter|then)\s+/iu;
const SITE_USE_OPENER = new RegExp(ASK_POLITELY + uWord("använd|anvand|use"), "iu");
const SITE_USE_TARGET = new RegExp([
  SITE_PLACEMENT.source,
  uWord("(?:i|under|in)\\s+(?:(?:den|the)\\s+)?(?:menysektionen|menyavsnittet|heron|herosektionen|prisdelen|prissektionen|faq(?:-sektionen)?|(?:menu|hero|pricing|faq|services|contact) section)"),
  /(?<![\p{L}\p{N}])(?:på|on)\s+\/[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*\/?(?=$|[\s.!?,;:#])/u.source,
].join("|"), "iu");
const CONDITION_OPENER = new RegExp("^(?:(?:men|but)\\s+)?" + uWord("om|if"), "iu");
const NON_ORDERING_USE = uWordRegex("inte|inget|ingen|inga|not|none|om|if|exempelvis|till exempel|for example");

const DECLINED_OPTIONS = "(?:dem|de två|de båda|förslagen|alternativen|blocken)";
const DECLINE = new RegExp(
  String.raw`^(?:(?:nej(?:,? tack)?|no(?:,? thanks)?)[,.!]?\s*)?` +
  String.raw`(?:inget av ${DECLINED_OPTIONS}|inga av (?:förslagen|alternativen)|ingendera|ingen av dem|varken det ena eller det andra|` +
  String.raw`(?:jag )?(?:avstår|avstar|avböjer|avbojer|skippar) (?:båda|bada|förslagen|alternativen)|` +
  String.raw`(?:jag )?vill inte (?:ha|använda|välja) (?:något|någon|några) av ${DECLINED_OPTIONS}|` +
  String.raw`neither(?: of (?:them|the (?:options|suggestions)))?)[.!\s]*$`,
  "iu",
);

function usesRegistryChoiceOnSite(clauses: string[]): boolean {
  return clauses.some((clause, index) =>
    index > 0 && SITE_USE_OPENER.test(clause.trim()) && SITE_USE_TARGET.test(clause) &&
      !NON_ORDERING_USE.test(clause) && !CONDITION_OPENER.test(clauses[index - 1]?.trim() ?? ""),
  );
}

/** Separate requests to render or install registry material from exploration. */
export function hasRegistrySiteOrder(text: string): boolean {
  const prompt = text.trim();
  const show = SHOW_OPENER.test(prompt);
  if ((!show && !DISCOVERY_OPENER.test(prompt)) || EXPLANATION_OPENER.test(prompt)) return false;
  const clauses = prompt.split(USE_CLAUSE_SEPARATOR);
  const opening = clauses[0] ?? "";
  return usesRegistryChoiceOnSite(clauses) || (show && SITE_PLACEMENT.test(prompt) &&
    (REGISTRY_SUBJECT.test(opening) || COMPARISON_SUBJECT.test(opening)) &&
    !OPTIONS.test(opening) && !NON_ORDERING_USE.test(prompt));
}

export function registryAdviceKind(text: string): "compare" | "decline" | null {
  const prompt = text.trim();
  if (DECLINE.test(prompt)) return "decline";
  if (BUILD_CLAUSE.test(prompt)) return null;

  const discovery = DISCOVERY_OPENER.test(prompt);
  if (!discovery && !SHOW_OPENER.test(prompt)) return null;
  // A separate instruction to use an option on the site is a build order.
  // Response formatting and examples still belong to registry advice.
  const clauses = prompt.split(USE_CLAUSE_SEPARATOR);
  if (usesRegistryChoiceOnSite(clauses)) return null;

  const alternatives = OPTIONS.test(prompt);
  const countedChoices = COUNTED_BLOCKS.test(prompt) && (
    !SITE_PLACEMENT.test(prompt) ||
    (!SITE_PLACEMENT.test(clauses[0] ?? "") && clauses.slice(1).some((clause) => SITE_USE_OPENER.test(clause.trim())))
  );
  if (REGISTRY_SUBJECT.test(prompt) &&
      (discovery || alternatives || countedChoices || EXPLANATION_OPENER.test(prompt) || REGISTRY_SOURCE.test(prompt))) {
    return "compare";
  }
  if (COMPARISON_SUBJECT.test(prompt) && (discovery || alternatives)) return "compare";
  return null;
}

export function requestsRegistryTypography(question: string): boolean {
  return TYPOGRAPHY.test(question);
}

export function registryAdvicePrompt(kind: "compare" | "decline", includeTypography = false): string {
  if (kind === "decline") {
    return "Kunden avstår från förslagen. Bekräfta kort och lämna sajten orörd. Svara endast med text, utan åtgärdsblock.";
  }
  return [
    "Det här är en rådgivningstur. Svara endast med text och använd inga åtgärdsblock.",
    "Anropa shadcn__search_registry direkt om verktyget visas. Om det är uppskjutet, anropa tool_search med query exakt \"shadcn__search_registry\". Vid behov, använd \"shadcn\" som query. Använd tool_describe vid behov och anropa det returnerade verktygs-ID:t med dispatch_action.",
    "Skicka kundens ämne som query till shadcn__search_registry. Ange kundens valda registry, exempelvis @shadcn för det officiella registret.",
    "För matmeny, sök 'restaurant food menu' i @sajtmaskin. Jämför hur rätter och priser visas på mobil och dator.",
    "När kunden vill kunna välja en hero, prisdel eller FAQ utan att ha beställt ett särskilt register, sök också efter 'saas hero', 'pricing section' respektive 'faq accordion' i @sajtmaskin. Ett verifierat alternativ räcker när bara ett matchar uppdraget.",
    "Läs varje föreslagen post med shadcn__read_registry_item innan du jämför den. Om läsverktyget är uppskjutet, anropa tool_search med query exakt \"shadcn__read_registry_item\" och anropa dess returnerade verktygs-ID med dispatch_action och { id } för varje post.",
    "Skriv varje registeralternativ på en egen numrerad rad med exakt ett ID från läsningen. Sajtagenten visar titel, beskrivning och förhandsbild utifrån den lästa posten.",
    "En tom träff från tool_search gäller verktygskatalogen. Säg att en passande post saknas först efter ett riktigt svar från shadcn__search_registry med tom items-lista för ett tillgängligt register.",
    "Om verktyget anger det efterfrågade registret i unavailableRegistries, börja med 'Registret gick inte att nå'. Om registret faktiskt saknar träffar, börja med 'Registret gav inga träffar'. Följ med ett konkret eget råd i vanlig text utan register-ID eller bilder.",
    ...(includeTypography ? [
      "Kunden frågar även om typsnitt. Lägg sist en egen rad på formen 'TYPSNITT: <familjenamn>' med bara ett konkret typsnitt som passar uppdraget. Valet hålls skilt från registret och sajtens sparade typsnitt prioriteras.",
    ] : []),
  ].join("\n");
}
