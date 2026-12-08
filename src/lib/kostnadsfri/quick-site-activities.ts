/**
 * Den registrerade verksamhetstexten som korta kort: titel och, när texten
 * själv säger mer, en stödrad. Allt kommer ur texten; inget läggs till.
 *
 * Registertexten är juridisk och ofta slarvig: «Bolaget ska bedriva …»,
 * «Verksamhetsbeskrivning», stavfel som «skatt» och «föenlig», radbrytningar
 * som «städ- tjänster», hängande ordled som «ljud-, ljus- och …», kvalifierare
 * som «inklusive …» och listor där alla led delar ett objekt («utveckling,
 * tillverkning och försäljning av pussel»). Funktionerna här städar bort
 * inramningen och gör om resten till rader som går att läsa.
 */

export type QuickParsedOffering = { title: string; description: string };

const MAX_OFFERINGS = 6;
const MAX_TITLE = 56;

// Juridisk inledning. Körs flera gånger, så «ska bedriva ska bedriva» och
// «Vidare skall bolaget bedriva» också försvinner.
const LEADS: readonly RegExp[] = [
  /^verksamhetsbeskrivning\s*:?\s*/iu,
  // «Norrhun & Björk Juristbyrå bedriver …», «Aktiebolagets ägare kommer bedriva …»
  /^(?:\p{Lu}[\p{L}&.' -]{1,50}?|aktiebolagets ägare) (?:bedriver|ska bedriva|skall bedriva|kommer (?:att )?bedriva)\s+/u,
  /^(?:föremålet för (?:bolagets|aktiebolagets|företagets) verksamhet|(?:bolagets|aktiebolagets|företagets) verksamhet|verksamheten) (?:är|ska vara|skall vara|skal vara)(?: att)?\s+/iu,
  /^(?:bolaget|aktiebolaget|företaget|verksamheten|föreningen|vi) (?:har till (?:ändamål|syfte) att|(?:ska|skall|skal|skatt|kommer|får|avser)(?: att)?(?: ha till föremål för sin verksamhet att)?|bedriver|erbjuder|arbetar med|driver|utför)\s+/iu,
  /^(?:vidare|även|dessutom|också) (?:ska|skall|skal|kommer|får) (?:bolaget|aktiebolaget|företaget|verksamheten)(?: att)?\s+/iu,
  /^(?:primär|sekundär|sekunder|huvudsaklig|huvudsakliga) verksamhet (?:är|inom)\s+/iu,
  // «Tjänsterna omfattar …», «Det omfattar …»: inramning, inte en tjänst.
  /^(?:verksamheten|tjänsterna|det|detta|den|utbudet) (?:innefattar|omfattar|består av)(?: även| också| bland annat)?\s+/iu,
  /^(?:även|vidare|dessutom|också|primärt|huvudsakligen|direkt eller indirekt(?: via (?:bolag|dotterbolag))?)\s+/iu,
  /^(?:att|och|samt|kunna)\s+/iu,
  // Dubblerade verb: «Bolaget ska bedriva ska bedriva …».
  /^(?:ska|skall|skal|skatt|kommer)(?: att)?\s+(?=bedriva|idka|utöva|driva|äga|erbjuda|tillhandahålla)/iu,
  /^(?:bedriva|bedriver|idka|utöva|bestå av|omfatta|vara att|ägna sig åt|syssla med)\s+/iu,
];

// «samt därmed förenlig verksamhet» med stavfel, och «annan verksamhet som
// naturligt hänger ihop med det här».
const BOILERPLATE_TAIL = [
  /[,;]?\s*(?:(?:samt|och|jämte|ävensom|eller)\s+)?(?:att\s+)?(?:(?:bedriva|idka|utöva)\s+)?(?:(?:annan|all|övrig)\s+)?(?:där|här)\s?(?:med|av)\s+(?:f\p{L}{0,3}enli\p{L}*|sammanhängande|jämförli\p{L}*|besläktad\p{L}*|närliggande|anknytande|relaterad\p{L}*)\s+(?:verks?\p{L}*|rörelse\p{L}*|produkter|tjänster)(?![\p{L}]).*$/iu,
  /[,;]?\s*(?:(?:och|samt|ävensom)\s+)?(?:annan|övrig)\s+(?:verksamhet|rörelse)\s+som\s.*$/iu,
];

// Fraser som inte säger något om vad företaget gör.
const FILLER = [
  / i anslutning till (?:verksamheten|detta)/giu,
  / via (?:under)?leverantör(?:er)?/giu,
  / genom (?:under)?leverantör(?:er)?| genom dotterbolag/giu,
  /,? (?:kopplat|kopplade|knutna?|relaterat|relaterade) till (?:dessa|detta|denna)/giu,
  / inom (?:relaterade|närliggande|olika) (?:områden|branscher)/giu,
  / för olika branscher/giu,
  / för egen räkning/giu,
  / inom (?:dessa|nämnda|ovan nämnda|ovannämnda) områden/giu,
  / efter erforderliga tillstånd/giu,
  / i en modern och välkomnande miljö/giu,
];

const HOLDING = /värdepapper|aktier(?![\p{L}])|andelar(?![\p{L}])|fast och lös egendom|lös och fast egendom|lös egendom|förvalta kapital|finansiella instrument|upphovsrätt|immateriella rättigheter|närstående rättigheter|dotterbolag|holdingbolag|intressebolag|ägarbolag/iu;
const PROPERTY = /fast egendom|annat egendom|annan egendom/iu;

const EXAMPLES = /^(?:exempelvis|t\.ex\.|bl\.a\.|såsom|så som|till exempel|däribland|bland annat)(?![\p{L}])/iu;
const VAGUE = /^(?:annat|annan|andra|övrig|övriga|liknande|diverse)(?![\p{L}])/iu;
const QUALIFIER = /^(?:inklusive|innefattande|främst|huvudsakligen|särskilt|företrädesvis|med fokus på|med inriktning|med|från|riktade|riktat|i form av|genom|tillhörande|såväl)(?![\p{L}])/iu;
const GENERIC_HEAD = /(?:^|\s)(?:konsultverksamhet|konsulttjänster|konsulting|konsultation|rådgivning|tjänster|uppdrag)$/iu;
const LIST_OPENER = /^(?:inklusive|innefattande)\s+/iu;
// «sociala, pedagogiska och hälsofrämjande aktiviteter»: adjektiven delar huvudord.
const SHARED_ADJECTIVE = /^[\p{L}]+(?:iska|ella|liga|iva|ala|ära|ande|ende)$/iu;
const PREPOSITION = /(?:^|\s)(?:av|för|till|inom|med|på|i|från|genom|mot|åt|via|vid)(?=\s|$)/iu;

// Verb som bara ramar in («erbjuda konsulttjänster» är konsulttjänster) och
// verb som blir substantiv («sälja leksaker» är försäljning av leksaker).
const FRAME_VERB = /^(?:bedriva|bedriver|idka|utöva|utföra|utför|erbjuda|erbjuder|tillhandahålla|tillhandahåller|driva|driver|anordna|anordnar|arrangera|arrangerar|genomföra|genomför|ombesörja)(?:\s+|$)/iu;
const NOUN_FOR_VERB: Readonly<Record<string, string>> = {
  sälja: "försäljning", försälja: "försäljning", säljer: "försäljning", utveckla: "utveckling", utvecklar: "utveckling",
  tillverka: "tillverkning", tillverkar: "tillverkning", producera: "produktion", producerar: "produktion",
  importera: "import", exportera: "export", marknadsföra: "marknadsföring", distribuera: "distribution",
  designa: "design", konstruera: "konstruktion", köpa: "köp", förmedla: "förmedling", leverera: "leverans",
  installera: "installation", reparera: "reparation", renovera: "renovering", utbilda: "utbildning",
  uthyra: "uthyrning", "hyra ut": "uthyrning", äga: "ägande", förvalta: "förvaltning", förädla: "förädling",
  projektera: "projektering", publicera: "publicering", handla: "handel", driva: "drift", licensiera: "licensiering",
  kommersialisera: "kommersialisering", "ge ut": "utgivning", förvärva: "förvärv", upplåta: "uthyrning", underhålla: "underhåll",
};
// Verb utan eget substantiv i en uppräkning: «utveckla, tillhandahålla och sälja X».
const FRAME_WORDS = ["bedriva", "tillhandahålla", "erbjuda", "utföra", "ombesörja", "genomföra", "arrangera", "anordna", "skapa", "ta fram"];
const VERB_WORDS = [...Object.keys(NOUN_FOR_VERB), ...FRAME_WORDS].sort((a, b) => b.length - a.length).join("|");
const VERB_LIST = new RegExp(`^(?:${VERB_WORDS})(?:(?:,\\s*|\\s+(?:och|samt|eller)\\s+)(?:${VERB_WORDS}))*$`, "iu");
const VERB_LIST_OBJECT = new RegExp(`^((?:${VERB_WORDS})(?:(?:,\\s*|\\s+(?:och|samt|eller)\\s+)(?:${VERB_WORDS}))*)\\s+(.+)$`, "iu");
const INNER_VERB = new RegExp(`^(.+?)\\s+och\\s+((?:${VERB_WORDS})\\s+.+)$`, "iu");

const PROCESS = new Set([
  "utveckling", "produktutveckling", "tillverkning", "import", "export", "försäljning", "distribution", "marknadsföring",
  "handel", "produktion", "konstruktion", "innovation", "design", "service", "underhåll", "reparation", "reparationer",
  "montage", "montering", "installation", "ägande", "förvaltning", "köp", "inköp", "uthyrning", "förmedling", "drift",
  "förädling", "bearbetning", "lagring", "leverans", "planering", "projektering", "utgivning", "agentur", "felsökning",
  "renovering", "publicering", "utbildning", "rådgivning", "servering", "tävling", "träning", "uppfödning",
  "tillhandahållande", "forskning", "förvärv", "framtagande", "framtagning", "exploatering", "licensiering", "kommersialisering",
]);

function words(text: string): string[] {
  return text.trim().split(/\s+/u).filter(Boolean);
}

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase("sv-SE") + text.slice(1);
}

// Kommatecken och «samt» inom parentes delar inte upp ett led:
// «förstärkt verklighet (Augmented Reality, AR)» är en rad.
const PAREN_COMMA = "\u0000";
const PAREN_SEMI = "\u0001";
const PAREN_SAMT = "\u0002";

function protectParens(text: string): string {
  return text.replace(/\([^()]*\)/gu, (inner) => inner.replace(/,/gu, PAREN_COMMA).replace(/;/gu, PAREN_SEMI).replace(/ samt /gu, PAREN_SAMT));
}

function restoreParens(text: string): string {
  return text.replaceAll(PAREN_COMMA, ",").replaceAll(PAREN_SEMI, ";").replaceAll(PAREN_SAMT, " samt ");
}

/** Samma längd, men parentesens innehåll syns inte för sökningar efter skiljetecken. */
function maskParens(text: string): string {
  return text.replace(/\([^()]*\)/gu, (inner) => `(${"_".repeat(inner.length - 2)})`);
}

/** «Snickeri» blir «snickeri», men «IT-konsult» och «VVS» behålls. */
export function sentenceCase(text: string): string {
  // «E-handel» blir «e-handel» mitt i en mening.
  return /^\p{Lu}[\p{Ll}\s]|^\p{Lu}-\p{Ll}/u.test(text) ? text.charAt(0).toLocaleLowerCase("sv-SE") + text.slice(1) : text;
}

/** «inspelningar och musikproduktion» räknas som två led i en uppräkning. */
function flatList(items: readonly string[]): string[] {
  return items.flatMap((item) => /^[\p{L}-]*\p{L} och [\p{L}-]+$/u.test(item.trim()) ? item.trim().split(" och ") : [item]);
}

export function joinList(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? "";
  // «a, b samt c och d» läser bättre än två «och» i rad.
  const last = items.some((item) => / och /u.test(item)) ? "samt" : "och";
  return `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`;
}

function isProcessList(text: string): boolean {
  const tokens = text.toLocaleLowerCase("sv-SE").split(/,\s*|\s+(?:och|eller|samt)\s+/u).map((token) => token.trim()).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => /^[\p{L}]+-$/u.test(token) || PROCESS.has(token) || /^[\p{L}-]*handel$/u.test(token));
}

/** «utveckling, tillverkning och försäljning» som lista, så «och» inte dubbleras. */
function processItems(list: string): string[] {
  // «parti- och detaljhandel» är ett led.
  return list.toLocaleLowerCase("sv-SE").split(/,\s*|(?<!-)\s+(?:och|eller|samt)\s+/u).map((item) => item.trim()).filter(Boolean);
}

/** Verben i en uppräkning som substantiv; ramverb («tillhandahålla») faller bort. */
function verbNouns(list: string): string[] {
  const nouns: string[] = [];
  for (const verb of list.toLocaleLowerCase("sv-SE").match(new RegExp(`(?<![\\p{L}])(?:${VERB_WORDS})(?![\\p{L}])`, "gu")) ?? []) {
    const noun = NOUN_FOR_VERB[verb];
    if (noun && !nouns.includes(noun)) nouns.push(noun);
  }
  return nouns;
}

/** «sälja leksaker» → «försäljning av leksaker»; «erbjuda konsulttjänster» → «konsulttjänster». */
function nominalize(part: string): string {
  const match = VERB_LIST_OBJECT.exec(part);
  if (!match) return part.replace(FRAME_VERB, "");
  const object = match[2].replace(/^(?:en|ett)\s+/iu, "");
  const nouns = verbNouns(match[1]);
  return nouns.length ? `${joinList(nouns)} av ${object}` : object;
}

function stripLead(text: string): string {
  let current = text.trim();
  for (let round = 0; round < 10; round += 1) {
    const next = LEADS.reduce((value, pattern) => value.replace(pattern, ""), current).trim();
    if (next === current) break;
    current = next;
  }
  return current;
}

function stripTail(text: string): string {
  return BOILERPLATE_TAIL.reduce((value, pattern) => value.replace(pattern, ""), text).trim();
}

/** Radbrytningsstreck, snedstreck och saknade mellanslag i registertexten. */
function normalizeText(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    // «städ- tjänster» → «städtjänster», men «bygg- och anläggning» behålls.
    .replace(/(\p{Ll})- (?!(?:och|eller|samt|till|som)(?![\p{L}]))(\p{Ll})/gu, "$1$2")
    // «CE- märkning» → «CE-märkning», men «IT- och kommunikation» behålls.
    .replace(/(\p{Lu})- (?!(?:och|eller|samt|till|som)(?![\p{L}]))(\p{Ll})/gu, "$1-$2")
    // «VVS- /VVS» → «VVS, VVS»; «journalistik / frilansskribent» → «journalistik och frilansskribent».
    .replace(/och\s*\/\s*eller/gu, "och")
    .replace(/(\p{Ll})\/(\p{Ll})/gu, "$1 och $2")
    .replace(/-\s*\/\s*/gu, ", ")
    .replace(/\s+\/\s*|\s*\/\s+/gu, " och ")
    .replace(/\s*:\s+/gu, " ")
    // «målgrupp.Danskurser» → två meningar.
    .replace(/(\p{Ll})\.(\p{Lu})/gu, "$1. $2")
    .trim();
}

// Bolagsordningens undantag («ska inte bedriva verksamhet som avses i lagen om
// bank- och finansieringsrörelse», «dock ej …», «med undantag för …», «exklusive …»)
// får aldrig bli en tjänst: sidan skulle då påstå motsatsen till registret.
// «icke-kommersiell» med bindestreck är en egenskap, «inte minst» och «inte bara»
// är förstärkningar, och «inom och utom Sverige» är ingen avgränsning: de behålls.
// «Förutom» betyder i registertexterna «utöver» («Förutom detta säljer bolaget …»)
// och räknas därför inte som undantag.
const EXCLUSION = /(?<![\p{L}-])(?:ej|inte(?!\s+(?:minst|bara|endast|enbart)(?![\p{L}]))|icke|ingen|inga|inget|aldrig|undantag|undantaget|undantagen|exklusive|exkl\.?|utan att|(?<!(?:och|eller|som)\s)utom)(?![\p{L}-])/iu;
const EXCLUSION_LINK = /[\s,;:"'«»“”(]*(?:(?:dock|men|och|samt|som|med|såvida|förutsatt att|om|heller)(?![\p{L}])[\s,;:"'«»“”(]*)*$/iu;
// «ska inte», «skall dock ej», «bedriver inte», «bedrivs inte», «omfattas ej»:
// hela satsen är nekad, inte bara slutet.
const NEGATED_PREDICATE = /(?<![\p{L}])(?:ska|skall|skal|skatt|får|kan|kommer att|kommer|bedriver|driver|avser|utför|omfattar|är|\p{L}{3,}s)\s+(?:(?:dock|heller)\s+)?$/iu;

// «inklusive men inte begränsat till …» och «primärt, men inte uteslutande, mot …»
// nekar ingenting; frasen stryks och uppräkningen efter den behålls.
const NOT_LIMITED = /(?:,\s*)?(?:(?:men|dock)\s+)?inte\s+(?:begränsa(?:t|d|de)|uteslutande)(?:\s+till)?\s*,?(?:\s+men(?![\p{L}]))?/giu;

const AFFIRMED_PREDICATE = /(?<![\p{L}])(?:ska|skall|skal|skatt|kommer|bedriv\p{L}*|driv\p{L}*|erbjud\p{L}*|tillhandahåll\p{L}*|utför\p{L}*|omfattar|är)(?![\p{L}])/iu;

/** Meningen fram till första undantaget; allt därefter räknar upp det bolaget inte gör. */
function affirmedPart(sentence: string): string {
  // «försäljning av livsmedel (ej alkohol)» behåller ledet utan parentesen.
  const text = sentence.replace(NOT_LIMITED, " ").replace(/\s{2,}/gu, " ")
    .replace(/\s*\([^()]*\)/gu, (group) => (EXCLUSION.test(group) ? "" : group));
  const exclusion = EXCLUSION.exec(text);
  if (!exclusion) return text;
  let kept = text.slice(0, exclusion.index);
  // «Bankrörelse bedrivs inte.»: undantaget står sist och nekar det som står före.
  const closesClause = /^[\s,;:"'«»“”)]*$/u.test(text.slice(exclusion.index + exclusion[0].length));
  if (closesClause || NEGATED_PREDICATE.test(kept)) {
    // «… X, men ska inte bedriva Y» och «… X och ska inte bedriva Y»: behåll det
    // som stod före den nekade satsen, men bara om det är en egen sats med verb.
    // «Rör, Värme och Sanitet AB ska inte …» har bara namnet före och stryks helt.
    const boundary = Math.max(kept.lastIndexOf(","), kept.lastIndexOf(";"), kept.lastIndexOf(" men "), kept.lastIndexOf(" och "), kept.lastIndexOf(" samt "), kept.lastIndexOf(" eller "));
    kept = boundary > 0 ? kept.slice(0, boundary) : "";
    if (!AFFIRMED_PREDICATE.test(kept)) return "";
  }
  return kept.replace(EXCLUSION_LINK, "").trim();
}

/**
 * Verksamhetstexten utan det bolaget säger sig inte göra. Underlag för allt som
 * väljs ur texten utan att gå genom `quickOfferings`, till exempel temats variant:
 * «ska inte bedriva taxitrafik» får inte ge taxivarianten.
 */
export function quickAffirmedText(description: string | null | undefined): string {
  const text = normalizeText(description ?? "");
  if (!text || text.length > 2000) return "";
  return sentences(text).map((sentence) => affirmedPart(sentence.replace(/[.!?]+$/u, ""))).filter(Boolean).join(". ");
}

function sentences(text: string): string[] {
  return text.split(/(?<![\s.](?:t\.ex|bl\.a)\.)(?<=[.!?])\s+(?=\p{Lu})/u);
}

function cleanPart(raw: string): string {
  let part = raw.trim();
  for (let round = 0; round < 4; round += 1) {
    const next = part
      .replace(/^(?:att|även|dessutom|också|och|samt|vidare|kunna|primärt|huvudsakligen)\s+/iu, "")
      .replace(/^(?:bedriva|bedriver|idka|utöva|bestå av|omfatta|ägna sig åt)\s+/iu, "")
      .replace(/^(?:verksamheten|tjänsterna|det|detta|den|utbudet) (?:innefattar|omfattar|består av)\s+/iu, "")
      .trim();
    if (next === part) break;
    part = next;
  }
  part = nominalize(part);
  const before = part;
  // «verksamhet inom travsport» är travsport.
  part = part.replace(/^verksamhet (?:inom|med inriktning (?:på|mot)|avseende)\s+(?:att\s+)?/iu, "");
  if (part !== before) part = nominalize(part);
  // Exempel i slutet av ett led stryks när ledet klarar sig utan dem.
  const example = / (?:såsom|så som|exempelvis|t\.ex\.|bl\.a\.|till exempel|däribland|bland annat|både) /iu.exec(part);
  if (example && words(part.slice(0, example.index)).length >= 3 && !PREPOSITION.test(words(part.slice(0, example.index)).at(-1) ?? "")) {
    part = part.slice(0, example.index);
  }
  return part.replace(/^(?:en|ett)\s+/iu, "").replace(/[\s,;:]+$/u, "").trim();
}

/** Korta, listlika led som hör till föregående led («föreningar», «skolor»). */
function isListMember(raw: string): boolean {
  const head = raw.trim().replace(/^(?:samt|och|även|att)\s+/iu, "");
  if (FRAME_VERB.test(head) || VERB_LIST_OBJECT.test(head) || VERB_LIST.test(head)) return false;
  const part = cleanPart(raw);
  // «uthyrning och försäljning av X» är ett eget led, inte en fortsättning.
  const shared = /^(.+?)\s+av\s/iu.exec(part);
  if (isProcessList(part) || (shared && isProcessList(shared[1]))) return false;
  const tokens = words(part);
  // Sista ledet i en uppräkning får vara längre: «… och fortbildningar för simlärare».
  if (tokens.length === 0 || tokens.length > 9 || (tokens.length > 5 && tokens[1]?.toLocaleLowerCase("sv-SE") !== "och")) return false;
  if (EXAMPLES.test(part) || VAGUE.test(part) || QUALIFIER.test(part) || HOLDING.test(part)) return false;
  if (FRAME_VERB.test(part) || VERB_LIST_OBJECT.test(part) || VERB_LIST.test(part)) return false;
  if (/^(?:bolaget|företaget|aktiebolaget|verksamheten)(?![\p{L}])/iu.test(part)) return false;
  return !PREPOSITION.test(tokens.slice(0, 3).join(" "));
}

/** Ett långt led blir titel och stödrad vid första prepositionen. */
function shorten(item: QuickParsedOffering): QuickParsedOffering {
  if (item.title.length <= MAX_TITLE) return item;
  // En relativsats («… som kompletterar tjänsterna») stryks hellre än blir en egen rad.
  const masked = maskParens(item.title);
  const relative = / som /u.exec(masked);
  if (relative && relative.index >= 12 && relative.index <= MAX_TITLE) return { title: item.title.slice(0, relative.index), description: item.description };
  const separators = [/ inom /u, / med inriktning (?:på|mot) /u, / med fokus på /u, / för /u, / till /u, / i form av /u, / genom /u, / med /u];
  for (const separator of separators) {
    const match = separator.exec(masked);
    if (!match || match.index < 8 || match.index > 60) continue;
    const head = item.title.slice(0, match.index).trim();
    const rest = item.title.slice(match.index).trim();
    const description = item.description
      ? `${item.description.replace(/\.$/u, "")} ${rest}`
      : capitalize(rest);
    return { title: head, description };
  }
  // «Utbildning av simlärare, poollivräddare, …»: första ledet blir titel.
  const comma = masked.search(/(?<!-), /u);
  if (comma >= 12 && comma <= 52 && !SHARED_ADJECTIVE.test(item.title.slice(0, comma))) {
    const rest = capitalize(item.title.slice(comma + 2).trim());
    return { title: item.title.slice(0, comma), description: item.description ? `${item.description.replace(/\.$/u, "")}, ${sentenceCase(rest)}` : rest };
  }
  return item;
}

function finish(item: QuickParsedOffering): QuickParsedOffering {
  let title = capitalize(item.title.trim());
  if (title.length > 110) {
    title = title.slice(0, 108).replace(/\s+\S*$/u, "");
    // En avklippt parentes («(vilket innebär …») stryks hellre än lämnas öppen.
    const open = title.lastIndexOf("(");
    if (open > 0 && title.indexOf(")", open) < 0) title = title.slice(0, open).trim();
    title = `${title} …`;
  }
  let description = item.description.trim();
  if (description) description = capitalize(description.replace(/[.\s]+$/u, "")) + ".";
  if (description.length > 480) description = `${description.slice(0, 476).replace(/\s+\S*$/u, "")} …`;
  return { title, description };
}

type Draft = { title: string; details: string[]; source: string };

/** E-post, webbadress eller en lång sifferföljd (telefon, organisationsnummer). */
const CONTACT_DETAIL = /@|(?:^|\s)(?:https?:\/\/|www\.)|\d[\d\s-]{6,}\d/iu;

function endsWithObjectPhrase(text: string): boolean {
  // «… av maskiner», «… för allmänhet», «… till företag»: följande korta led hör hit.
  return /(?:^|\s)(?:av|för|till)\s+\S+(?:\s+\S+)?$/u.test(text);
}

/**
 * Verksamheten som kort. `keepHolding` behåller ägande och förvaltning av
 * fastigheter, som är kärnan för fastighetsbolag.
 */
export function quickOfferings(description: string | null | undefined, keepHolding = false): QuickParsedOffering[] {
  const text = normalizeText(description ?? "");
  if (!text || text.length > 2000) return [];
  const drafts: Draft[] = [];
  const push = (title: string, details: string[] = [], source = title) => {
    const clean = capitalize(title.trim().replace(/^(?:och|samt|att|även)\s+/iu, ""));
    if (clean.length < 3 || !/\p{L}{3}/u.test(clean)) return;
    // Kontaktuppgifter i registertexten är inte tjänster: e-post, webbadress, telefon.
    if (CONTACT_DETAIL.test(clean)) return;
    details = details.filter((detail) => !CONTACT_DETAIL.test(detail));
    if (/-$/u.test(clean) || /(?:^|\s)(?:dessa|detta|dem|denna|av|för|till|inom|med|på|i|och|samt)$/iu.test(clean)) return;
    // Bisatser med modalverb är prosa, inte tjänster: «Försäljning ska ske via internet».
    if (/\s(?:ska|skall|kan|får|kommer att)\s/iu.test(clean) || /^i första hand\s/iu.test(clean)) return;
    if (/^(?:bolaget|företaget|aktiebolaget|verksamheten|kunna|vi|vår|våra)(?![\p{L}])/iu.test(clean)) return;
    if (!keepHolding && (HOLDING.test(clean) || PROPERTY.test(clean))) return;
    if (keepHolding && /värdepapper|aktier(?![\p{L}])|finansiella instrument|upphovsrätt/iu.test(clean)) return;
    const key = clean.toLocaleLowerCase("sv-SE");
    if (drafts.some((draft) => draft.title.toLocaleLowerCase("sv-SE") === key)) return;
    const short = shorten({ title: capitalize(clean), description: details.join(", ") });
    drafts.push({ title: short.title, details: short.description ? [short.description] : [], source });
  };

  for (const sentence of sentences(text)) {
    if (drafts.length >= MAX_OFFERINGS) break;
    let core = stripLead(affirmedPart(sentence.replace(/[.!?]+$/u, "")));
    if (!core) continue;
    // Syftesprosa («Genom rådgivning … hjälpa kunder att …») och bolagsstruktur.
    if (/^genom\s/iu.test(core) || /verksamhetsställen|dotterbolag|lagerbolag/iu.test(core)) continue;
    core = FILLER.reduce((value, pattern) => value.replace(pattern, ""), stripTail(core));
    const pieces = protectParens(core).split(/\s*[,;]\s*|\s+samt\s+|\s+(?:och|samt)\s+(?:även|dessutom|också)\s+/u)
      .map((piece) => restoreParens(piece).trim()).filter(Boolean);
    // «ljud-, ljus- och evenemangsutrustning» är ett led.
    const parts: string[] = [];
    for (const piece of pieces) {
      const previous = parts.at(-1);
      // «sociala, pedagogiska och hälsofrämjande aktiviteter» är också ett led.
      if (previous && (/-$/u.test(previous) || (SHARED_ADJECTIVE.test(previous.replace(FRAME_VERB, "")) && !VERB_LIST.test(previous)))) parts[parts.length - 1] = `${previous}, ${piece}`;
      else parts.push(piece);
    }

    let pending: string[] = [];
    const flush = () => {
      if (pending.length) push(capitalize(joinList(pending)));
      pending = [];
    };
    for (let index = 0; index < parts.length; index += 1) {
      const raw = parts[index];
      const take = (test: (part: string) => boolean): string[] => {
        const taken: string[] = [];
        while (index + 1 < parts.length && test(parts[index + 1])) {
          index += 1;
          taken.push(cleanPart(parts[index]));
        }
        return taken;
      };
      const part = cleanPart(raw);
      if (!part) continue;
      if (EXAMPLES.test(part)) break;
      if (VAGUE.test(part)) continue;

      if (LIST_OPENER.test(part)) {
        // «inklusive diagnostik, behandling, kirurgi» räknar upp tjänster;
        // «inklusive alkoholdrycker» preciserar föregående rad.
        const rest = part.replace(LIST_OPENER, "");
        let followers = 0;
        while (index + 1 + followers < parts.length && isListMember(parts[index + 1 + followers])) followers += 1;
        if (followers >= 2 || words(rest).length >= 2) { parts[index] = rest; index -= 1; continue; }
      }
      if (QUALIFIER.test(part)) {
        const collected = [part, ...take(isListMember)];
        const last = drafts.at(-1);
        if (/^tillhörande\s/iu.test(part) && last) {
          last.title = `${last.title} med ${joinList(collected)}`;
        } else if (last && pending.length === 0) {
          last.details.push(joinList(flatList(collected)));
        }
        continue;
      }

      // «musikalisk verksamhet genom framträdanden, inspelningar …»
      const through = /^(.+?)\s+genom\s+(.+)$/iu.exec(part);
      if (through && words(through[1]).length <= 5) {
        flush();
        const members = [through[2], ...take(isListMember)];
        push(capitalize(through[1].replace(/^verksamhet (?:inom|med inriktning (?:på|mot))\s+/iu, "")), [capitalize(joinList(flatList(members)))]);
        continue;
      }

      if (VERB_LIST.test(part)) { pending.push(...verbNouns(part)); continue; }
      if (isProcessList(part) && !PREPOSITION.test(part)) { pending.push(...processItems(part)); continue; }

      if (/^av\s/iu.test(part)) {
        const object = part.replace(/^av\s+/iu, "");
        const members = endsWithObjectPhrase(part) ? take(isListMember) : [];
        const title = [object, ...members].join(", ");
        if (pending.length) { push(capitalize(title), [capitalize(joinList(pending))]); pending = []; }
        else push(capitalize(title));
        continue;
      }

      const shared = /^(.+?)\s+av\s+(.+)$/iu.exec(part);
      if (shared && isProcessList(shared[1])) {
        const members = endsWithObjectPhrase(part) ? take(isListMember) : [];
        const object = [shared[2], ...members].join(", ");
        if (pending.length) {
          push(capitalize(object), [capitalize(joinList([...pending, ...processItems(shared[1])]))]);
          pending = [];
        } else {
          push(capitalize(`${shared[1]} av ${object}`));
        }
        continue;
      }
      flush();

      // «e-handel och sälja leksaker» är två led.
      const inner = INNER_VERB.exec(part);
      if (inner) {
        push(capitalize(inner[1]));
        push(capitalize(nominalize(inner[2])));
        continue;
      }
      // «massage och friskvård» är två rader, «utveckling av webbplatser och appar» en.
      // «bygg- och anläggningsverksamhet» delar ordled och hålls ihop.
      if (/^[\p{L}-]*\p{L} och [\p{L}-]+$/u.test(part)) {
        for (const item of part.split(" och ")) push(capitalize(item));
        continue;
      }
      // «konsultverksamhet inom ekonomi, administration och affärsutveckling»:
      // efter ett allmänt huvudord är leden tjänsterna; annars beskriver de området.
      const field = /^(.+?)\s+inom\s+(.+)$/iu.exec(part);
      if (field && !endsWithObjectPhrase(part)) {
        const members = take(isListMember);
        if (members.length > 0) {
          const areas = flatList([field[2], ...members]);
          if (GENERIC_HEAD.test(field[1]) && areas.length >= 3) for (const area of areas) push(capitalize(area));
          else push(capitalize(field[1]), [`Inom ${joinList(areas)}`]);
          continue;
        }
      }
      const members = endsWithObjectPhrase(part) ? take(isListMember) : [];
      push(capitalize([part, ...members].join(", ")));
    }
    flush();
  }
  // «VVS» försvinner när «VVS-industriverksamhet» finns.
  const kept = drafts.filter((draft) => !drafts.some((other) => other !== draft
    && other.title.toLocaleLowerCase("sv-SE").startsWith(`${draft.title.toLocaleLowerCase("sv-SE")} `)));
  return kept.slice(0, MAX_OFFERINGS).map((draft) => finish({ title: draft.title, description: draft.details.join(", ") }));
}

/** Bara titlarna, i ordning. */
export function quickActivities(description: string | null | undefined, keepHolding = false): string[] {
  return quickOfferings(description, keepHolding).map((item) => item.title);
}
