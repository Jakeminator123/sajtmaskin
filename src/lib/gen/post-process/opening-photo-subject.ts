/**
 * The brief describes the opening image as Swedish art direction, for example
 * «Träd i en svensk trädgårds- eller skogsmiljö som stämningsbild; märk
 * genererat motiv ”Illustrationsbild”.» Unsplash describes its photos in
 * English, and the relevance check in `priority-stock-photo.ts` keeps a photo
 * only when most of the subject's words are in that description. A Swedish
 * sentence therefore never finds a photo.
 *
 * This turns the sentence into a short English stock-photo subject for the
 * search alone. The plan, the prompt and the relevance check stay unchanged.
 * A request for the company's own, approved or real photo is not replaced by
 * stock, and neither is a diagram or a stylized drawing. Every exclusion the
 * relevance check read in the Swedish subject is passed on unchanged.
 */
import { stockPhotoOrder } from "./stock-photo-exclusions";

/**
 * Swedish words for things a stock photo can show, with the English words
 * Unsplash uses for them. `|` separates words. A word matches only itself and
 * the inflections in `ENDINGS` («hund», «hundar», «hunden»). A compound
 * matches only when it is listed with its own translation: «fiskebåt»,
 * «sportfiske» and «fiskare» are not «fisk».
 * Flags: `s` a setting, used after the objects; `n` only inflected, not as a
 * word of its own («rör sig» is a verb).
 * Only generic nouns: no company, place or product names. Genres, moods and
 * backdrops («stilleben», «stämning», «vägg», «rum») are left out: photo
 * descriptions rarely contain them, and alone they match any photo.
 */
const VOCABULARY: ReadonlyArray<readonly [string, string, string?]> = [
  // Animals
  ["hund|valp", "dog"], ["katt|kattunge|kattungar", "cat"], ["häst|ponny|föl", "horse"], ["kossa|kalv|nötkreatur", "cow"],
  ["lamm", "lamb"], ["gris", "pig"], ["höns|höna|kyckling", "chicken"], ["fågel|fåglar", "bird"],
  // «fish» alone found a clownfish for a fish shop; «fisk» counts only as food (`CONFIRMED`).
  ["fisk", "fresh fish"], ["bikupa|honung", "honey"],
  // Vehicles and transport
  ["lastbil|långtradare", "truck"], ["flyttbil", "moving truck"], ["husbil", "camper van"],
  ["bil", "car"], ["buss", "bus"], ["traktor", "tractor"], ["grävmaskin|grävare", "excavator"],
  ["motorcykel", "motorcycle"], ["cykelhjul", "bicycle wheel"], ["cykel|cyklar", "bicycle"], ["ekrar", "spokes"],
  ["hjul", "wheel"], ["båt|segelbåt", "boat"], ["flygplan", "airplane"], ["helikopter", "helicopter"],
  ["drönare", "drone"], ["tåg", "train"], ["container", "container"], ["lastpall|lastpallar", "pallet"],
  ["flyttkartong|flyttlåda|flyttlådor", "moving boxes"], ["kartong|pappkartong", "cardboard boxes"], ["paket", "package"],
  // Building and trades
  ["takyta|takpanna|takpannor|takplåt|taktegel|takfall|takläggning", "roof"], ["golv|parkett", "floor"],
  ["kakel|klinker|plattsättning", "tiles"], ["fasad|exteriör", "facade"],
  ["fönster", "window"], ["dörr", "door"], ["trappa|trappor|trapphus", "stairs"], ["badrum", "bathroom"],
  ["kök", "kitchen"], ["rör", "pipe", "n"], ["rörledning|rörsystem|rördel|kopparrör|rörböj", "pipe"],
  ["värmepump", "heat pump"], ["solpanel|solcell", "solar panels"], ["radiator", "radiator"],
  ["elrör|elinstallation|elcentral|elskåp|elarbete|elkabel", "electrical"], ["kabel|kablar|sladd", "cables"],
  ["eluttag|strömbrytare", "outlet"], ["lampa|lampor", "lamp"], ["verktyg", "tools"],
  ["hammare", "hammer"], ["såg", "saw"], ["borrmaskin|skruvdragare", "drill"], ["stege", "ladder"],
  ["byggställning", "scaffolding"], ["betong", "concrete"], ["tegel", "brick"], ["virke|planka|plankor", "lumber"],
  ["snickeri|snickare", "carpentry"], ["pensel|målarroller", "paintbrush"], ["målarfärg", "paint"],
  ["byggarbetsplats|byggplats|byggmiljö|bygge", "construction site"], ["ombyggnad|renovering|rivning", "renovation"],
  ["ritning", "blueprint"], ["linjal", "ruler"], ["måttband|tumstock", "tape measure"], ["hjälm", "helmet"],
  ["lås", "lock"], ["nycklar|nyckelknippa", "keys"], ["övervakningskamera|kamera", "camera"],
  // Industry
  ["maskindetalj|maskin", "machine"], ["verkstad|bilverkstad", "workshop"], ["fabrik", "factory"], ["industrihall|industrimiljö|industri", "industrial", "s"],
  ["lagerhall|lagerlokal", "warehouse"], ["svets", "welding"], ["metall", "metal"], ["stål", "steel"],
  ["robotarm|robot", "robot"], ["nätverksutrustning|serverhall|serverrum|server", "server"],
  // Office and services
  ["kontor", "office"], ["skrivbord|arbetsbord", "desk"], ["dator|laptop", "laptop"], ["tangentbord", "keyboard"],
  ["papper|dokument", "paper"], ["pärm|pärmar", "binder"], ["blyertspenna|blyertspennor", "pencil"],
  ["penna|pennor", "pen"], ["anteckningsbok|anteckningsblock", "notebook"], ["kalkylator|miniräknare", "calculator"],
  ["mötesrum|konferensrum", "meeting room"], ["avtal|kontrakt", "contract"],
  // Food and drink
  ["restaurang|krog", "restaurant"], ["matsal", "dining room"], ["kafé|café|kaffebar", "cafe"], ["kaffe|espresso", "coffee"],
  ["kopp|kaffekopp", "cup"], ["mässing", "brass"], ["bröd|limpa", "bread"], ["bageri", "bakery"], ["bakverk|bakelse|kanelbulle|kanelbullar|bulle|bullar", "pastry"],
  ["tårta", "cake"], ["tallrik", "plate"], ["skålar", "bowl"], ["bestick", "cutlery"], ["vinglas|vinflaska|vinflaskor|vin", "wine"],
  ["vingård|vinranka|vinrankor|druva|druvor", "vineyard"], ["öl", "beer"], ["ost|ostar", "cheese"],
  ["mejeri", "dairy"], ["glasstrut|glasskula|glassbar|mjukglass", "ice cream"], ["mjölk", "milk"], ["glass", "ice cream"], ["grönsak", "vegetables"], ["frukt", "fruit"],
  ["äpple|äpplen", "apples"], ["kött", "meat"], ["pizza", "pizza"], ["kock", "chef"],
  // Retail and products
  ["butik|gårdsbutik", "shop"], ["hylla|hyllor", "shelves"], ["papperspåse|påse|påsar", "paper bag"],
  ["kläder|klädhängare", "clothes"], ["klänning", "dress"], ["skor|sko", "shoes"], ["väska", "handbag"],
  ["smycke|smycken", "jewelry"], ["parfym|doftflaska", "perfume"], ["doftljus|stearinljus", "candle"],
  ["blomma|blommor|bukett|blomster", "flowers"], ["kruka|krukor|krukväxt", "plant pot"], ["växter|krukväxter", "plants"],
  ["böcker|bokhylla", "books"], ["leksak", "toys"], ["glasögon", "glasses"], ["keramik", "ceramics"],
  ["keramisk|keramiska", "ceramic"], ["vas|vaser", "vase"], ["drejad|handdrejad|drejskiva", "pottery"],
  ["lera", "clay"], ["linnetyg", "linen"], ["tyg|textil", "fabric"], ["garn", "yarn"],
  ["symaskin", "sewing machine"], ["glas", "glass"],
  // Beauty, health and sport
  ["frisörsalong|hårsalong|frisör|frisering|barberare", "hair salon"], ["salong", "salon"], ["hår", "hair"],
  ["sax", "scissors"], ["kam", "comb"], ["borste", "brush"], ["spegel", "mirror"], ["nagel|naglar", "nails"],
  ["smink", "makeup"], ["hudvård|hudkräm", "skincare"], ["massage", "massage"], ["handduk", "towel"], ["bastu", "sauna"],
  ["tandläkare|tandvård", "dentist"], ["klinik", "clinic"], ["stetoskop", "stethoscope"],
  ["gym|träningslokal", "gym"], ["hantel|hantlar|skivstång", "dumbbells"], ["yoga", "yoga"],
  ["klättervägg|klätter|klättring|bouldering", "climbing"], ["racket", "racket"], ["tennisbana|tennis", "tennis"],
  ["boll|bollar", "ball"], ["golfbana|golf", "golf"], ["fotboll", "football"], ["pool|simbassäng", "swimming pool"],
  // Nature and places
  ["skog", "forest", "s"], ["träd", "trees"], ["trädgård", "garden", "s"], ["gräsmatta|gräs", "grass", "s"],
  ["äng", "meadow", "s"], ["berg|fjäll", "mountain", "s"],
  ["klippor|klippmiljö", "cliffs", "s"], ["hav|havsvik", "sea", "s"], ["sjö", "lake", "s"], ["strand", "beach", "s"],
  ["kust", "coast", "s"], ["skärgård", "archipelago", "s"], ["älv|flod|bäck", "river", "s"], ["vatten", "water", "s"],
  ["solnedgång", "sunset", "s"], ["snö", "snow", "s"], ["landskap", "landscape", "s"], ["park", "park", "s"],
  ["flygvy|flygfoto|flygbild|drönarbild", "aerial view"], ["terräng", "terrain", "s"],
  ["väg", "road", "s"], ["gata", "street", "s"], ["stad|stadsmiljö", "city", "s"],
  ["villa|hus", "house"], ["stuga|stugor", "cabin"], ["ladugård|lada", "barn"], ["camping|tältplats", "campsite"],
  ["tält", "tent"], ["lägereld|brasa", "campfire"], ["sten|stenar", "stone"], ["trä", "wood"],
  // Interiors and hospitality
  ["hotellrum", "hotel room"], ["hotell", "hotel"], ["vardagsrum|vardagsmiljö", "living room"], ["sovrum", "bedroom"],
  ["säng", "bed"], ["soffa", "sofa"], ["stol|stolar", "chair"], ["bord", "table"],
  ["reception", "reception"],
  // Culture, events and education
  ["musik|musikstudio", "music"], ["gitarr", "guitar"], ["piano", "piano"], ["trummor|trumset", "drums"],
  ["mikrofon", "microphone"], ["konsert", "concert"], ["teater", "theater"], ["målning", "painting"],
  ["konstgalleri|galleri", "gallery"], ["bröllop", "wedding"], ["ballong", "balloons"], ["klassrum", "classroom"],
  ["bibliotek", "library"], ["filminspelning|filmkamera", "film camera"],
  // Cleaning and moving
  ["städning|mopp|dammsugare", "cleaning"], ["hink", "bucket"], ["flytt", "moving"],
];

// Word forms that look like a vocabulary word but usually mean something else:
// «städer» (cities), «bröder», «koppar» (cups or copper), «borde», «boka», «såg»
// (saw, the verb), «fiskar» (fishes, the verb, or the fishermen), «musiker»
// and «keramiker» (people). An unknown word is better than a wrong one.
const NEVER = new Set([
  "städer", "städerna", "städernas", "bröder", "bröderna", "brödernas", "koppar", "väger", "väga", "vägde", "vägas",
  "röra", "röran", "rörde", "röre", "borde", "träna", "såg", "boka", "bokar", "bokas", "bokat", "bokade", "vass", "vassa",
  "fiskar", "fiskarna", "flyttar", "musiker", "musikern", "musikerna", "keramiker", "keramikern", "keramikerna",
]);
// Translations that need a confirming word in the subject: «Fisk som simmar» is not food.
const CONFIRMED: ReadonlyMap<string, RegExp> = new Map([
  ["fresh fish", /fisk(?:handel|handlare|disk|affär)|(?<![\p{L}])på is(?![\p{L}])/iu],
]);
// Prepositions and relative words that end the subject's head: «Körsångare
// repeterar i en sal med höga fönster» is about singers, not windows.
const HEAD_END = new Set([
  "i", "på", "vid", "mot", "under", "bakom", "framför", "bredvid", "längs", "ovanför", "utanför", "hos", "kring",
  "runt", "som", "där", "när", "medan", "innan", "efter", "med", "från", "genom", "av", "till", "över", "mellan",
  "bland", "för", "om", "utan", "inne", "ute", "nära",
]);
// Words that join two heads: «Hammare och såg på en bänk».
const CONJUNCTIONS = new Set(["och", "eller", "samt"]);
// Present tense endings: «repeterar», «hjälper», «visar». Participles
// («monterade», «sluttande») stand before the noun as adjectives do.
const VERB = /(?:ar|er|ir|ur|yr|ör)$/u;
const NOT_VERBS = new Set(["vacker", "säker", "mager", "fler", "mer"]);
// «Närbild på …»: a picture word before the first preposition is art direction.
const PICTURE = /(?:bild|foto|motiv|illustration|stilleben)$/u;

// Exclusions written out in English as well, for photo descriptions in English.
const EXCLUSIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![\p{L}])(?:person|människ|ansikt|folk|personal|modell|patient|gäst|besökar|kunder)\p{L}*/iu, "people"],
  [/(?<![\p{L}])barn(?:en)?(?![\p{L}])/iu, "children"],
  [/(?:logotyp|logga|varumärk|märken|produktmärkning)/iu, "logo"],
  [/skylt/iu, "sign"],
  [/(?<![\p{L}])(?:text|texter)(?![\p{L}])/iu, "text"],
  [/(?<![\p{L}])skärm/iu, "screen"],
];
// «utan personer, med skrivbord och datorer»: after a comma these words start
// what the picture does show, so the English exclusion stops there.
const EXCLUSION_END = /,\s*(?:med|men|och med|samt|bara|endast|där|som)(?![\p{L}])/iu;

const START = String.raw`(?<![\p{L}\p{N}_])`;
const END = String.raw`(?![\p{L}\p{N}_])`;
/** The company's own, approved or real photo: stock must not stand in for it. */
const OWN_PHOTO = new RegExp(
  [
    `${START}godkän(?:d|t|da)${END}(?![^.;]*${START}eller (?:en |ett )?genererad)`,
    `${START}om (?:företaget|bolaget|kunden|ägaren|verksamheten)${END}`,
    `${START}om (?:ett|en) sådan(?:t)? finns${END}`,
    `${START}(?:från|av) (?:företaget|bolaget|företagets|bolagets)${END}`,
    `${START}(?:företagets|bolagets|kundens|studions|butikens)${END}`,
    // «egna bilder», «ägarens egna keramik»; not «med egna händer».
    `${START}(?:egna|egen|eget)${END}(?!\\s+h[aä]nd(?:er)?${END})`,
    `${START}(?:riktiga|verkliga|faktiska)${END}`,
    // «vår butik», and the definite form of a place or team: the customer's own.
    // «vår» and «min» also mean spring and a minute, so a noun must follow.
    `${START}(?:vårt|våra|mitt|mina)${END}`,
    `(?<!\\p{N}\\s?)${START}(?:vår|min)\\s+(?!(?:och|med|eller|som|när|till|i|på|av|för|under)${END})\\p{L}{3,}`,
    `${START}(?:lokalen|lokalerna|butiken|salongen|kontoret|verkstaden|hallen|restaurangen|caféet|kaféet|hotellet|anläggningen|entrén|personalen|medarbetarna|ägaren|ägarna|teamet)${END}`,
  ].join("|"),
  "iu",
);
/** Art direction for a drawing, not a photo. */
const NOT_PHOTOGRAPHIC = new RegExp(
  `${START}(?:stiliserad|diagram|schematisk|abstrakt|ikon(?:er|en|erna)?${END}|grafisk|typografisk|collage)`, "iu");
// «ej» means «inte»; the relevance check reads «inte» as an exclusion.
const EJ = new RegExp(`${START}ej${END}`, "giu");
// Sentences and clauses, and «…, annars …»: a fallback scene beside a request
// for the company's own photo. A comma before «utan» keeps the exclusion with its clause.
const ALTERNATIVE = String.raw`,?\s+(?:annars|alternativt|i andra hand|som reserv)(?![\p{L}])`;
const CLAUSES = new RegExp(String.raw`([;:]|\.(?=\s|$)|${ALTERNATIVE})`, "iu");
const ALTERNATIVES = new RegExp(ALTERNATIVE, "iu");
// The inflections a listed word matches. No «t»: «stolt», «hårt» and «takt» are
// not «stol», «hår» and «tak». No «a» or «e»: «bila», «låsa» and «fiske» are other words.
const ENDINGS = ["", "ar", "arna", "en", "er", "erna", "et", "n", "na", "or", "orna", "s"];
const MAX_WORDS = 3;
// Format and framing words are art direction, not subject: «i landskapsformat».
const FRAMING = /(?:format|beskärning|utsnitt)$/u;
const URL = /\bhttps?:\/\/\S+/giu;

type Entry = { english: string; setting: boolean };
// Every form a listed word matches, and its entry. A form listed twice keeps the longer word.
const FORMS = new Map<string, { entry: Entry; length: number }>();
for (const [words, english, flags = ""] of VOCABULARY) {
  const entry: Entry = { english, setting: flags.includes("s") };
  for (const word of words.split("|")) {
    for (const ending of ENDINGS) {
      // `n`: «rör» alone is a verb; «röret» and «rören» are pipes.
      if (!ending && flags.includes("n")) continue;
      const form = word + ending;
      const known = FORMS.get(form);
      if (!known || word.length > known.length) FORMS.set(form, { entry, length: word.length });
    }
  }
}

function matchWord(word: string): Entry | null {
  if (NEVER.has(word) || FRAMING.test(word)) return null;
  return FORMS.get(word)?.entry ?? null;
}

/** A capitalized word that is not the first word, or that starts a run of capitalized words, is a name. */
function isName(words: readonly string[], index: number) {
  return /^\p{Lu}/u.test(words[index]) && (index > 0 || /^\p{Lu}/u.test(words[index + 1] ?? ""));
}

/**
 * The vocabulary entries of a piece of text, in order. A name («Bröderna
 * Karlsson», «Aions hall») is never translated.
 */
function entriesOf(piece: string): Entry[] {
  const words = piece.match(/\p{L}+/gu) ?? [];
  return words.flatMap((word, index) => {
    const entry = isName(words, index) ? null : matchWord(word.toLocaleLowerCase("sv-SE"));
    return entry ? [entry] : [];
  });
}

/**
 * The head of a clause: the last word before the first preposition, or before
 * the second one when the first follows only a picture word («Närbild på en
 * koppling mot …»), or before a verb. «Hammare och såg» has two heads. In a
 * Swedish noun phrase the noun comes last («höga fönster»), so an unknown
 * noun or verb there («Körsångare repeterar», «Körsångare och flygel») is not
 * known. Returns null unless the vocabulary knows every head.
 */
function headOf(piece: string): Entry[] | null {
  const tokens = piece.match(/\p{L}+|,/gu) ?? [];
  const lower = tokens.map((token) => token.toLocaleLowerCase("sv-SE"));
  const words = tokens.filter((token) => token !== ",");
  const ends = [...lower.flatMap((token, index) => HEAD_END.has(token) ? [index] : []), tokens.length];
  let [from, to] = [0, ends[0]];
  if (lower.slice(0, to).some((token) => PICTURE.test(token))) [from, to] = [to + 1, ends[1] ?? tokens.length];
  // «Bröderna Ek visar ett bord», «Hundar leker»: an unknown word shaped like a
  // verb ends the subject, so the object after it is never the head.
  for (let index = from + 1; index < to; index++) {
    const token = lower[index];
    if (token !== "," && !CONJUNCTIONS.has(token) && !NOT_VERBS.has(token) && VERB.test(token) && !matchWord(token)) {
      to = index;
      break;
    }
  }
  const heads: number[] = [];
  let last = -1;
  for (let index = from; index <= to; index++) {
    if (index === to || lower[index] === "," || CONJUNCTIONS.has(lower[index])) {
      if (last >= 0) heads.push(last);
      last = -1;
    } else last = index;
  }
  if (!heads.length) return null;
  const entries: Entry[] = [];
  for (const index of heads) {
    const wordIndex = tokens.slice(0, index).filter((token) => token !== ",").length;
    const entry = isName(words, wordIndex) ? null : matchWord(lower[index]);
    if (!entry) return null;
    entries.push(entry);
  }
  return entries;
}

type Clause = { text: string; alternative: boolean; label: boolean };
/**
 * Clauses, each marked when it is a fallback («…, annars en frisörsalong»), or
 * a label before a colon («Genererad öppningsbild: …»).
 */
function clausesOf(text: string): Clause[] {
  const parts = text.split(CLAUSES);
  const clauses: Clause[] = [];
  let alternative = false;
  parts.forEach((part, index) => {
    if (index % 2) {
      if (ALTERNATIVES.test(part)) alternative = true;
      return;
    }
    const clause = part.trim();
    if (!clause) return;
    clauses.push({ text: clause, alternative, label: (parts[index + 1] ?? "").trim() === ":" });
    alternative = false;
  });
  return clauses;
}

// Words a label before a colon may have beside its picture word.
const LABEL_WORDS = new Set([
  "genererad", "genererat", "genererade", "illustrativ", "illustrativt", "bred", "brett", "breda", "enda", "stor",
  "stort", "liggande", "stående", "för", "i", "en", "ett", "startsidan", "sajten", "hemsidan", "förstasidan", "öppningen",
]);
/**
 * «Genererad öppningsbild i liggande format:» names the picture, not what it
 * shows. Only a picture word with plain art direction is a label: «Närbild av
 * en körsångare:» is a scene.
 */
function isPictureLabel(clause: Clause) {
  const words = (clause.text.match(/\p{L}+/gu) ?? []).map((word) => word.toLocaleLowerCase("sv-SE"));
  return clause.label && words.some((word) => PICTURE.test(word)) &&
    words.every((word) => PICTURE.test(word) || LABEL_WORDS.has(word) || FRAMING.test(word));
}

function looksSwedish(text: string) {
  return /[åäö]/iu.test(text) ||
    /(?<![\p{L}])(?:och|med|en|ett|av|på|för|som|utan|eller|i|till|från|den|det|bild|foto)(?![\p{L}])/iu.test(text);
}

export type OpeningPhotoSearch =
  /** `avoid`: the exclusions the relevance check read in the original subject, unchanged. */
  | { kind: "search"; subject: string; avoid: string }
  | { kind: "skip"; reason: "customer-photo" | "not-photographic" }
  | { kind: "keep" };

/**
 * Translate the opening's requested subject for the stock-photo search.
 * `keep` leaves the subject as it is, so the search is the one it was before
 * this translation; `skip` means that no stock photo should be searched for.
 *
 * Two rules keep the translation from making a search worse than before:
 * - The first scene clause decides. When the vocabulary does not know its
 *   head, the result is `keep`, and words from other clauses never become
 *   the subject on their own.
 * - A word matches only itself and its listed inflections, never inside a
 *   compound that is not listed.
 */
export function openingPhotoSearch(subject: string): OpeningPhotoSearch {
  const text = subject.normalize("NFC").replace(URL, " ").trim();
  if (!text || !looksSwedish(text)) return { kind: "keep" };
  const clauses = clausesOf(text);
  // A label first, then the first scene; a request for the company's own
  // photo: only an explicit fallback after it is searched.
  let first = 0;
  while (first < clauses.length - 1 && isPictureLabel(clauses[first])) first++;
  while (first < clauses.length && OWN_PHOTO.test(clauses[first].text)) {
    if (!clauses[first + 1]?.alternative) return { kind: "skip", reason: "customer-photo" };
    first++;
  }
  const scenes = clauses.slice(first).filter((clause) => !OWN_PHOTO.test(clause.text));
  if (!scenes.length) return { kind: "skip", reason: "customer-photo" };
  // The relevance check's own reading of what is wanted.
  const wanted = scenes.map((clause) => stockPhotoOrder(clause.text.replace(EJ, "inte")).positive);
  // A drawing in the first scene clause is never a photo. In a later clause it
  // only stops a search this translation would make; otherwise the base search stays.
  if (NOT_PHOTOGRAPHIC.test(wanted[0])) return { kind: "skip", reason: "not-photographic" };
  const head = headOf(wanted[0]);
  if (!head) return { kind: "keep" };
  if (wanted.some((positive) => NOT_PHOTOGRAPHIC.test(positive))) return { kind: "skip", reason: "not-photographic" };
  const objects: string[] = [];
  const settings: string[] = [];
  for (const [index, piece] of wanted.entries()) {
    // A later clause adds its words only when its own head is known.
    if (index > 0 && !headOf(piece)) continue;
    for (const entry of entriesOf(piece)) {
      const list = entry.setting ? settings : objects;
      if (!objects.includes(entry.english) && !settings.includes(entry.english)) list.push(entry.english);
    }
  }
  // At most three words, so the relevance check needs two of them in the
  // photo's description, or every word of a shorter subject.
  const terms: string[] = [];
  for (const term of [...objects, ...settings]) {
    const added = term.split(" ").filter((word) => !terms.includes(word));
    if (added.length && terms.length + added.length <= MAX_WORDS) terms.push(...added);
  }
  // The first clause's head must be in the subject, or the search is not about it.
  if (!head.every((entry) => entry.english.split(" ").every((word) => terms.includes(word)))) return { kind: "keep" };
  // A word with a second meaning counts only beside a word that confirms it.
  for (const [english, confirm] of CONFIRMED) {
    if (` ${terms.join(" ")} `.includes(` ${english} `) && !confirm.test(text)) return { kind: "keep" };
  }
  // The exclusions in English: Unsplash describes its photos in English, so
  // «utan båtar» must say «boat». «ej» is read as «inte». An exclusion never
  // runs on into a fallback («utan kunder, annars en frisörsalong»).
  const english: string[] = [];
  const add = (word: string) => { if (!english.includes(word)) english.push(word); };
  for (const part of text.replace(EJ, "inte").split(ALTERNATIVES)) {
    for (const clause of stockPhotoOrder(part).excluded) {
      const omitted = clause.split(EXCLUSION_END)[0];
      for (const [pattern, word] of EXCLUSIONS) if (pattern.test(omitted)) add(word);
      for (const entry of entriesOf(omitted)) entry.english.split(" ").forEach(add);
    }
  }
  // A search term in its own exclusion («Segelbåt, inga andra båtar») lets no photo through.
  if (english.some((word) => terms.includes(word))) return { kind: "keep" };
  // Before this translation the relevance check read the exclusions in the
  // Swedish subject. Each one still applies, unchanged and joined: the check matches any part.
  const avoid = [...stockPhotoOrder(subject).excluded, ...stockPhotoOrder(text.replace(EJ, "inte")).excluded]
    .map((clause) => clause.trim()).filter(Boolean);
  return {
    kind: "search",
    subject: english.length ? `${terms.join(" ")} without ${english.join(" ")}` : terms.join(" "),
    avoid: [...new Set(avoid)].join(" ; "),
  };
}
