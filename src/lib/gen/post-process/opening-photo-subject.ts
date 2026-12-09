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
  ["fisk", "fish", "h"], ["bikupa|honung", "honey"],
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
  "städer", "bröder", "koppar", "väger", "röra", "röran", "rörde", "borde", "träna", "såg",
  "boka", "bokar", "bokas", "bokat", "bokade", "vass", "vassa",
]);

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
    // «egna bilder», «eget foto»; not «med egna händer».
    `${START}(?:egna|egen|eget)\\s+(?:\\p{L}+\\s+)?(?:bild|foto|fotografi|material|produktion|lokal|verksamhet|personal|produkt|miljö)`,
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
  // The relevance check's own reading of what is wanted and what is excluded.
  const wanted: string[] = [];
  const excluded: string[] = [];
  for (const clause of scenes) {
    const order = stockPhotoOrder(clause.replace(EJ, "inte"));
    wanted.push(order.positive);
    excluded.push(...order.excluded);
  }
  if (wanted.some((positive) => NOT_PHOTOGRAPHIC.test(positive))) return { kind: "skip", reason: "not-photographic" };
  const objects: string[] = [];
  const settings: string[] = [];
  for (const word of wanted.join(" ").toLocaleLowerCase("sv-SE").match(/\p{L}+/gu) ?? []) {
    const entry = FRAMING.test(word) ? null : matchWord(word);
    if (!entry) continue;
    const list = entry.setting ? settings : objects;
    if (!objects.includes(entry.english) && !settings.includes(entry.english)) list.push(entry.english);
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
  const english = EXCLUSIONS.filter(([pattern]) => excluded.some((clause) => pattern.test(clause))).map(([, word]) => word);
  return {
    kind: "search",
    subject: english.length ? `${terms.join(" ")} without ${english.join(" ")}` : terms.join(" "),
    // Before this translation the relevance check read these in the Swedish
    // subject. Each one still applies, joined: the check matches any part.
    avoid: stockPhotoOrder(subject).excluded.map((clause) => clause.trim()).filter(Boolean).join(" ; "),
  };
}
