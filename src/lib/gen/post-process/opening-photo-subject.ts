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
 * Swedish stems of things a stock photo can show, with the English words
 * Unsplash uses for them. `|` separates stems. A stem matches the whole word
 * with a common ending («hund», «hundar»), the end of a compound
 * («frisörsax») and, from four letters, the start of one («hunddagis»).
 * Flags: `s` a setting, used after the objects; `x` no compound start
 * («stol» is not «stolt»); `h` also the end of a compound for a stem shorter
 * than five letters; `n` not as a word of its own («rör sig» is a verb).
 * Only generic nouns: no company, place or product names. Genres, moods and
 * backdrops («stilleben», «stämning», «vägg», «rum») are left out: photo
 * descriptions rarely contain them, and alone they match any photo.
 */
const VOCABULARY: ReadonlyArray<readonly [string, string, string?]> = [
  // Animals
  ["hund|valp", "dog"], ["katt|kattung", "cat"], ["häst|ponny|föl", "horse"], ["kossa|kalv|nötkreatur", "cow"],
  ["lamm", "lamb"], ["gris", "pig", "x"], ["höns|höna|kyckling", "chicken"], ["fågel|fåglar", "bird"],
  // «fisk» in a brief is food: «fish» alone found a clownfish for a fish shop.
  ["fisk", "fresh fish", "h"], ["bikupa|honung", "honey"],
  // Vehicles and transport
  ["lastbil|långtradare|trailer", "truck"], ["flyttbil", "moving truck"], ["husbil", "camper van"],
  ["bil", "car", "x"], ["buss", "bus", "x"], ["traktor", "tractor"], ["grävmaskin|grävare", "excavator"],
  ["motorcykel", "motorcycle"], ["cykelhjul", "bicycle wheel"], ["cykel|cyklar", "bicycle"], ["ekrar", "spokes"],
  ["hjul", "wheel", "h"], ["båt|segelbåt|eka", "boat", "x"], ["flygplan", "airplane"], ["helikopter", "helicopter"],
  ["drönare", "drone"], ["tåg", "train", "x"], ["container", "container"], ["lastpall|pall", "pallet", "x"],
  ["flyttkartong|flyttlåd", "moving boxes"], ["kartong|pappkartong", "cardboard boxes"], ["paket", "package"],
  // Building and trades
  ["takyta|takpann|takplåt|taktegel|takfall|takläggning|tak", "roof", "x"], ["golv|parkett", "floor", "h"],
  ["kakel|klinker|plattsättning", "tiles"], ["fasad|exteriör", "facade"],
  ["fönster", "window"], ["dörr", "door", "x"], ["trappa|trappor|trapphus", "stairs"], ["badrum", "bathroom"],
  ["kök", "kitchen", "x"], ["rör|rörledning|rörsystem|rördel|kopparrör|rörböj", "pipe", "xhn"], ["koppling", "pipe fitting"],
  ["värmepump", "heat pump"], ["solpanel|solcell", "solar panels"], ["radiator", "radiator", "x"],
  ["elrör|elinstallation|elcentral|elskåp|elarbete|elkabel", "electrical"], ["kabel|kablar|sladd", "cables"],
  ["eluttag|uttag|strömbrytare", "outlet"], ["lampa|lampor", "lamp"], ["verktyg", "tools"],
  ["hammare", "hammer"], ["såg", "saw", "x"], ["borrmaskin|skruvdragare", "drill"], ["stege", "ladder"],
  ["byggställning", "scaffolding"], ["betong", "concrete"], ["tegel", "brick"], ["virke|planka|plankor|bräda", "lumber"],
  ["snickeri|snickare", "carpentry"], ["pensel|målarroller", "paintbrush"], ["målarfärg", "paint"],
  ["byggarbetsplats|byggplats|byggmiljö|bygge", "construction site"], ["ombyggnad|renovering|rivning", "renovation"],
  ["ritning", "blueprint"], ["linjal", "ruler"], ["måttband|tumstock", "tape measure"], ["hjälm", "helmet"],
  ["lås", "lock", "x"], ["nyckel|nycklar", "keys", "x"], ["övervakningskamera|kamera", "camera"],
  // Industry
  ["maskindetalj|maskin", "machine"], ["verkstad|bilverkstad", "workshop"], ["fabrik", "factory"], ["industrihall|industrimiljö|industri", "industrial", "s"],
  ["lagerhall|lagerlokal", "warehouse"], ["svets", "welding"], ["metall|plåt", "metal"], ["stål", "steel", "x"],
  ["robotarm|robot", "robot"], ["nätverksutrustning|serverhall|serverrum|server", "server"], ["nätverk", "network"],
  // Office and services
  ["kontor", "office"], ["skrivbord|arbetsbord", "desk"], ["dator|laptop", "laptop"], ["tangentbord", "keyboard"],
  ["papper|dokument", "paper"], ["pärm|pärmar", "binder"], ["blyertspenna|blyertspennor", "pencil"],
  ["penna|pennor", "pen", "x"], ["anteckningsbok|anteckningsblock", "notebook"], ["kalkylator|miniräknare", "calculator"],
  ["mötesrum|konferensrum", "meeting room"], ["avtal|kontrakt", "contract"],
  // Food and drink
  ["restaurang|krog", "restaurant"], ["matsal", "dining room"], ["kafé|café|kaffebar", "cafe"], ["kaffe|espresso", "coffee"],
  ["kopp|kaffekopp", "cup", "x"], ["mässing", "brass"], ["bröd|limpa", "bread", "h"], ["bageri", "bakery"], ["bakverk|bakelse|kanelbulle|bulle|bullar", "pastry"],
  ["tårta", "cake"], ["tallrik", "plate"], ["skål", "bowl", "x"], ["bestick", "cutlery"], ["vinglas|vinflask|vin", "wine", "x"],
  ["vingård|vinranka|vinrankor|druva|druvor", "vineyard"], ["öl", "beer", "x"], ["ost|ostar", "cheese", "x"],
  ["mejeri", "dairy"], ["glasstrut|glasskula|glassbar|mjukglass", "ice cream"], ["mjölk", "milk"], ["glass", "ice cream", "x"], ["grönsak", "vegetables"], ["frukt", "fruit"],
  ["äpple|äpplen", "apples"], ["kött", "meat", "x"], ["pizza", "pizza"], ["kock", "chef", "x"],
  // Retail and products
  ["butik|affär|gårdsbutik", "shop"], ["hylla|hyllor", "shelves"], ["papperspåse|påse|påsar", "paper bag"],
  ["kläder|klädhängare", "clothes"], ["klänning", "dress"], ["skor|sko", "shoes", "x"], ["väska", "handbag"],
  ["smycke|smycken", "jewelry"], ["parfym|doftflaska", "perfume"], ["doftljus|stearinljus", "candle"],
  ["blomma|blommor|bukett|blomster", "flowers"], ["kruka|krukor|krukväxt", "plant pot"], ["växt|växter", "plants"],
  ["bok|böcker|bokhylla", "books"], ["leksak", "toys"], ["glasögon", "glasses"], ["keramik", "ceramics"],
  ["keramisk|keramiska", "ceramic"], ["vas|vaser", "vase", "xh"], ["kärl|drejad|handdrejad|drejskiva", "pottery"],
  ["lera", "clay", "x"], ["linne|linnetyg", "linen", "x"], ["tyg|textil", "fabric", "x"], ["garn", "yarn", "x"],
  ["symaskin", "sewing machine"], ["glas", "glass", "x"],
  // Beauty, health and sport
  ["frisörsalong|hårsalong|frisör|frisering|barberare", "hair salon"], ["salong", "salon"], ["hår", "hair", "x"],
  ["sax", "scissors", "xh"], ["kam", "comb", "x"], ["borste", "brush"], ["spegel", "mirror"], ["nagel|naglar", "nails"],
  ["smink", "makeup"], ["hudvård|hudkräm", "skincare"], ["massage", "massage"], ["handduk", "towel"], ["bastu", "sauna"],
  ["tandläkare|tandvård", "dentist"], ["klinik|mottagning", "clinic"], ["stetoskop", "stethoscope"],
  ["gym|träningslokal", "gym", "x"], ["hantel|hantlar|skivstång", "dumbbells"], ["yoga", "yoga"],
  ["klättervägg|klätter|klättring|bouldering", "climbing"], ["racket", "racket"], ["tennisbana|tennis", "tennis"],
  ["boll|bollar", "ball", "x"], ["golfbana|golf", "golf"], ["fotboll", "football"], ["pool|simbassäng", "swimming pool"],
  // Nature and places
  ["skog", "forest", "sh"], ["träd", "trees", "x"], ["trädgård", "garden", "s"], ["gräsmatta|gräs", "grass", "s"],
  ["äng", "meadow", "sx"], ["åker|fält", "field", "s"], ["berg|fjäll", "mountain", "s"],
  ["klippa|klippor|klippmiljö", "cliffs", "s"], ["hav|havsvik", "sea", "sx"], ["sjö", "lake", "sx"], ["strand", "beach", "s"],
  ["kust", "coast", "s"], ["skärgård", "archipelago", "s"], ["älv|flod|bäck", "river", "sx"], ["vatten", "water", "s"],
  ["solnedgång", "sunset", "s"], ["snö", "snow", "sx"], ["landskap", "landscape", "s"], ["park", "park", "sx"],
  ["flygvy|flygfoto|flygbild|drönarbild", "aerial view"], ["terräng", "terrain", "s"],
  ["väg", "road", "sx"], ["gata", "street", "sx"], ["stad|stadsmiljö", "city", "sx"],
  ["villa|hus", "house", "x"], ["stuga|stugor", "cabin"], ["ladugård|lada", "barn"], ["camping|tältplats", "campsite"],
  ["tält", "tent", "x"], ["lägereld|brasa", "campfire"], ["sten|stenar", "stone", "xh"], ["trä", "wood", "x"],
  // Interiors and hospitality
  ["hotellrum", "hotel room"], ["hotell", "hotel"], ["vardagsrum|vardagsmiljö", "living room"], ["sovrum", "bedroom"],
  ["säng", "bed", "x"], ["soffa", "sofa"], ["stol|stolar", "chair", "x"], ["bord", "table", "x"],
  ["reception", "reception"],
  // Culture, events and education
  ["musik|musikstudio", "music"], ["gitarr", "guitar"], ["piano|flygel", "piano"], ["trummor|trumset", "drums"],
  ["mikrofon", "microphone"], ["konsert", "concert"], ["teater", "theater"], ["tavla|tavlor|målning", "painting"],
  ["konstgalleri|galleri", "gallery"], ["bröllop", "wedding"], ["ballong", "balloons"], ["klassrum", "classroom"],
  ["bibliotek", "library"], ["filminspelning|filmkamera", "film camera"],
  // Cleaning and moving
  ["städning|städ|mopp|dammsugare", "cleaning"], ["hink", "bucket", "x"], ["flytt", "moving", "x"],
];

// Word forms that look like a vocabulary word but usually mean something else:
// «städer» (cities), «bröder», «koppar» (cups or copper), «borde», «boka», «såg»
// (saw, the verb). An unknown word is better than a wrong one.
const NEVER = new Set([
  "städer", "städerna", "städernas", "bröder", "bröderna", "brödernas", "koppar", "väger", "väga", "vägde", "vägas",
  "röra", "röran", "rörde", "röre", "borde", "träna", "såg", "boka", "bokar", "bokas", "bokat", "bokade", "vass", "vassa",
]);
// Prepositions and relative words that end the subject's head: «Körsångare
// repeterar i en sal med höga fönster» is about singers, not windows.
const HEAD_END = new Set([
  "i", "på", "vid", "mot", "under", "bakom", "framför", "bredvid", "längs", "ovanför", "utanför", "hos", "kring",
  "runt", "som", "där", "när", "medan", "innan", "efter",
]);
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
const CLAUSES = /[;:]|\.(?=\s|$)|,?\s+(?:annars|alternativt|i andra hand|som reserv)(?![\p{L}])/iu;
// No «t»: «stolt», «hårt» and «takt» are not «stol», «hår» and «tak».
const ENDINGS = ["", "a", "an", "ar", "arna", "e", "en", "er", "erna", "et", "n", "na", "or", "orna", "s"];
const MAX_WORDS = 3;
// Format and framing words are art direction, not subject: «i landskapsformat».
const FRAMING = /(?:format|beskärning|utsnitt)$/u;
const URL = /\bhttps?:\/\/\S+/giu;

type Entry = { stems: string[]; english: string; setting: boolean; compoundStart: boolean; shortEnd: boolean; alone: boolean };
const ENTRIES: readonly Entry[] = VOCABULARY.map(([stems, english, flags = ""]) => ({
  stems: stems.split("|"),
  english,
  setting: flags.includes("s"),
  compoundStart: !flags.includes("x"),
  shortEnd: flags.includes("h"),
  alone: !flags.includes("n"),
}));

type Match = { entry: Entry; rank: number; length: number };

function matchWord(word: string): Entry | null {
  if (NEVER.has(word)) return null;
  let best: Match | null = null;
  const consider = (entry: Entry, rank: number, length: number) => {
    if (!best || rank > best.rank || (rank === best.rank && length > best.length)) best = { entry, rank, length };
  };
  for (const entry of ENTRIES) {
    for (const stem of entry.stems) {
      for (const ending of ENDINGS) {
        const form = stem + ending;
        if (word === form) {
          if (entry.alone || ending) consider(entry, 3, stem.length);
        // The end of a compound: «frisörsax», «flyttkartonger».
        } else if (word.endsWith(form) && word.length - form.length >= 2 && (stem.length >= 5 || entry.shortEnd)) {
          consider(entry, 2, stem.length);
        }
      }
      // The start of a compound: «hunddagis», «skogsmiljö».
      if (entry.compoundStart && stem.length >= 4 && word.startsWith(stem) && word.length - stem.length >= 3) {
        consider(entry, 1, stem.length);
      }
    }
  }
  return (best as Match | null)?.entry ?? null;
}

/**
 * The vocabulary entries of a piece of text, in order. A capitalized word that
 * is not the first word, or that starts a run of capitalized words, is a name
 * («Bröderna Karlsson», «Aions hall») and is never translated.
 */
function entriesOf(piece: string): Array<{ entry: Entry; index: number }> {
  const words = piece.match(/\p{L}+/gu) ?? [];
  const found: Array<{ entry: Entry; index: number }> = [];
  words.forEach((word, index) => {
    const capital = /^\p{Lu}/u.test(word);
    if (capital && (index > 0 || /^\p{Lu}/u.test(words[index + 1] ?? ""))) return;
    const lower = word.toLocaleLowerCase("sv-SE");
    const entry = FRAMING.test(lower) ? null : matchWord(lower);
    if (entry) found.push({ entry, index });
  });
  return found;
}

/**
 * Whether the vocabulary knows the head of the subject: a word before the
 * first preposition, or before the second one when the first follows only a
 * picture word («Närbild på en koppling mot …»). A side word alone («höga
 * fönster») matches any window photo, so it is not searched.
 */
function headKnown(piece: string, found: ReadonlyArray<{ index: number }>): boolean {
  const words = (piece.match(/\p{L}+/gu) ?? []).map((word) => word.toLocaleLowerCase("sv-SE"));
  const ends = [...words.flatMap((word, index) => HEAD_END.has(word) ? [index] : []), words.length];
  const known = (limit: number) => found.some(({ index }) => index < limit);
  if (known(ends[0])) return true;
  return words.slice(0, ends[0]).some((word) => PICTURE.test(word)) && known(ends[1] ?? words.length);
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
 * `keep` leaves the subject as it is (English, or nothing recognized);
 * `skip` means that no stock photo should be searched for this subject.
 */
export function openingPhotoSearch(subject: string): OpeningPhotoSearch {
  const text = subject.normalize("NFC").replace(URL, " ").trim();
  if (!text || !looksSwedish(text)) return { kind: "keep" };
  const clauses = text.split(CLAUSES).map((clause) => clause?.trim()).filter(Boolean);
  const scenes = clauses.filter((clause) => !OWN_PHOTO.test(clause));
  if (!scenes.length) return { kind: "skip", reason: "customer-photo" };
  // The relevance check's own reading of what is wanted.
  const wanted = scenes.map((clause) => stockPhotoOrder(clause.replace(EJ, "inte")).positive);
  if (wanted.some((positive) => NOT_PHOTOGRAPHIC.test(positive))) return { kind: "skip", reason: "not-photographic" };
  const objects: string[] = [];
  const settings: string[] = [];
  for (const piece of wanted) {
    const found = entriesOf(piece);
    // Without a known head the subject stays as it was before this translation.
    if (!headKnown(piece, found)) continue;
    for (const { entry } of found) {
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
  if (!terms.length) {
    // An own-photo clause with nothing generic beside it is still the customer's photo.
    return scenes.length < clauses.length ? { kind: "skip", reason: "customer-photo" } : { kind: "keep" };
  }
  // Every exclusion in the whole subject, «ej» read as «inte», also in English:
  // Unsplash describes its photos in English, so «utan båtar» must say «boat».
  const omitted = stockPhotoOrder(text.replace(EJ, "inte")).excluded;
  const english: string[] = [];
  const add = (word: string) => { if (!english.includes(word)) english.push(word); };
  for (const [pattern, word] of EXCLUSIONS) if (omitted.some((clause) => pattern.test(clause))) add(word);
  for (const clause of omitted) for (const { entry } of entriesOf(clause)) entry.english.split(" ").forEach(add);
  // Before this translation the relevance check read the exclusions in the
  // Swedish subject. Each one still applies, joined: the check matches any part.
  const avoid = [...stockPhotoOrder(subject).excluded, ...omitted].map((clause) => clause.trim()).filter(Boolean);
  return {
    kind: "search",
    subject: english.length ? `${terms.join(" ")} without ${english.join(" ")}` : terms.join(" "),
    avoid: [...new Set(avoid)].join(" ; "),
  };
}
