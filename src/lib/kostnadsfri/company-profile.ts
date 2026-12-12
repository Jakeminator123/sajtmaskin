/**
 * Bolagsfakta som utskicksverktyget (JakobScrape-dashen, eget repo) skickar in
 * tillsammans med inbjudan, lagrat på `extra_data.profile`.
 *
 * Ägarbeslut 2026-09-15 (`docs/decisions/README.md`): profilen matar
 * **mini-wizarden**, aldrig generationsprompten direkt. Prompten byggs som förut
 * av wizardens utdata, så inget kan nå den publicerade sajten som företaget inte
 * har sett och kunnat rätta.
 *
 * Fältlistan är avsiktligt kort. Företagsnamn, bransch, webbplats, kontaktnamn
 * och kontakt-e-post har egna kolumner på `kostnadsfri_pages` och får inte
 * dubbleras hit — profilen bär bara det som saknar kolumn.
 *
 * Källan innehåller mer än detta: personnummer, ledamöters hemadresser, åldrar,
 * aktiekapital och den råa kungörelsetexten. Inget av det hör i en sajt, och
 * `extra_data` går både till browsern (efter lösenordsverifiering) och in i
 * wizarden — därför är listan en allowlist och personnummer dessutom
 * hårdspärrade av `findPersonalIdentityViolations`.
 */
import { addressSchema, type BusinessAddress } from "@/lib/projects/business-facts-schema";

export interface KostnadsfriCompanyProfile {
  /** Organisationsnummer, `NNNNNN-NNNN`. Vanligt i svensk sidfot. */
  orgNumber?: string;
  /** Registrerat säte, t.ex. "Stockholm". */
  registeredOffice?: string;
  /** Postort, t.ex. "Kista". */
  city?: string;
  /** Postnummer, t.ex. "164 40". */
  postalCode?: string;
  /**
   * Bolagets registrerade gatuadress, ofta en c/o-adress hos revisor eller
   * annat bolag. Av dem som `registerAddressForAnalysis` godtar är mellan
   * ungefär hälften och sju av tio också en styrelseledamots egen adress
   * (mätt på lokala leads 2026-12-12); filtret tar bara bort former det känner
   * igen (c/o, box, lägenhet, våning) och gator där delen före första kommat
   * saknar siffra, vilket också fäller «Storgatan, 12». Ägarbeslut 2026-12-12:
   * den får läsas som källmärkt underlag för Alinas analys. Den förifylls inte
   * som besöksadress och når ingen sajt av sig själv; om Alina skriver ut den
   * styrs av regeln i hennes kontext, inte av en spärr i koden.
   */
  streetAddress?: string;
  /**
   * Verksamhetsbeskrivningen ur registreringen ("Bolaget skall bedriva
   * frisörverksamhet…"). Enskilt mest användbara fältet: den bär både bransch
   * och vad bolaget faktiskt gör, i fritext.
   */
  businessDescription?: string;
  /** Registreringsdatum (ISO `YYYY-MM-DD`) för copy i stil med "Grundat 2026". */
  registeredAt?: string;
}

/**
 * Personnummerformer: `YYMMDD-NNNN`, `YYYYMMDD-NNNN`, `+` för över hundra år,
 * samma siffror utan separator, typografiska streck och whitespace-gruppering.
 *
 * Organisationsnummer har identisk form (`559599-5639`), så det går inte att
 * skilja dem på mönstret. Därför undantas `orgNumber` från kontrollen och
 * valideras i stället som *exakt* ett organisationsnummer — inget annat fält får
 * innehålla en sådan sifferföljd alls.
 *
 * Detektorn är medvetet *inte* «strippa allt och slå ihop siffrorna»: det ger
 * falsklarm på telefon, postnummer och belopp. I stället matchas bara de
 * kända 10-/12-sifferformerna. Kompakta former och former med mellanslag runt
 * separatorn kräver en datumdel som kan vara ett kalenderdatum; tät
 * `YYMMDD-NNNN` fälls alltid. Svensk nationell telefon (`0…` utan separator)
 * undantas.
 */
const IDENTITY_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFF0D]/g;
const IDENTITY_PLUS_RE = /\uFF0B/g;
const INVISIBLE_IDENTITY_RE = /[\u200B\u200C\u200D\uFEFF\u00AD]/g;
/** Streck/plus med mellanslag på minst en sida — inte den täta `850101-1234`. */
const PADDED_IDENTITY_SEP = String.raw`(?:\s+[-+]\s*|\s*[-+]\s+)`;

/** Allowlistade profilfält som får namnges i felsvar. `orgNumber` är undantaget. */
const SAFE_VIOLATION_FIELDS = new Set([
  "registeredOffice",
  "city",
  "postalCode",
  "streetAddress",
  "businessDescription",
  "registeredAt",
]);

/** Generell markör när avsändaren stoppade PII i en okänd toppnyckel. */
export const UNKNOWN_PROFILE_VIOLATION_FIELD = "profile";

/** Exakt ett organisationsnummer, inte en sifferföljd inbäddad i text. */
const ORG_NUMBER_RE = /^\d{6}-\d{4}$/;

/**
 * Tillåtet **rått** format för `orgNumber`: tio siffror, med eller utan
 * bindestycket. Tidigare ströks alla icke-siffror bort före kontrollen, så
 * `født 850709-1234!` reducerades till ett giltigt tal — fältet är undantaget
 * personnummerguarden och blev därmed vägen runt den.
 */
const ORG_NUMBER_RAW_RE = /^(\d{6})-?(\d{4})$/;

const GUARD_EXEMPT_FIELDS = new Set(["orgNumber"]);

/** Hur djupt PII-guarden går i en nästlad payload. */
const GUARD_MAX_DEPTH = 4;

function normalizeIdentityText(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && code >= 0xff10 && code <= 0xff19) {
      out += String.fromCharCode(0x30 + (code - 0xff10));
      continue;
    }
    out += char;
  }
  return out
    .replace(INVISIBLE_IDENTITY_RE, "")
    .replace(IDENTITY_DASH_RE, "-")
    .replace(IDENTITY_PLUS_RE, "+");
}

function isPlausibleIdentityDate(dateDigits: string): boolean {
  if (dateDigits.length === 8) {
    const year = Number(dateDigits.slice(0, 4));
    const month = Number(dateDigits.slice(4, 6));
    const day = Number(dateDigits.slice(6, 8));
    if (year < 1800 || year > 2100) return false;
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }
  if (dateDigits.length === 6) {
    const month = Number(dateDigits.slice(2, 4));
    const day = Number(dateDigits.slice(4, 6));
    if (month < 1 || month > 12 || day < 1) return false;
    const daysInMonth = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day <= daysInMonth[month];
  }
  return false;
}

type IdentityFormKind = "hyphenated" | "grouped" | "compact";

function isIdentityCandidate(dateDigits: string, kind: IdentityFormKind): boolean {
  if (dateDigits.length !== 6 && dateDigits.length !== 8) return false;
  if (kind === "hyphenated") return true;
  if (kind === "grouped") return isPlausibleIdentityDate(dateDigits);
  // Kompakt 10-siffrig nationell telefon (`0701234567`) har giltigt datum
  // 07-01-23 — undanta ledande nolla i stället för att slå ihop alla siffror.
  if (dateDigits.length === 6 && dateDigits.startsWith("0")) return false;
  return isPlausibleIdentityDate(dateDigits);
}

/**
 * Delad kontroll för båda linjerna: inmatningsguarden och profilens sista filter.
 * Ingen ASCII-ordgräns — `Ledamot850101-1234` ska fällas.
 */
function textHasPersonalIdentityForm(value: string): boolean {
  const text = normalizeIdentityText(value);
  const patterns: Array<{
    re: RegExp;
    dateFrom: (match: RegExpExecArray) => string;
    kind: (match: RegExpExecArray) => IdentityFormKind;
  }> = [
    {
      re: /(\d{4})\s+(\d{2})\s+(\d{2})[-+\s]+(\d{4})/g,
      dateFrom: (match) => `${match[1]}${match[2]}${match[3]}`,
      kind: () => "grouped",
    },
    {
      re: /(\d{2})\s+(\d{2})\s+(\d{2})[-+\s]+(\d{4})/g,
      dateFrom: (match) => `${match[1]}${match[2]}${match[3]}`,
      kind: () => "grouped",
    },
    {
      // `850101 - 1234` / `850101- 1234` / `850101 -1234`. Datumkrav så att
      // `omsättning 100000 - 200000 kr` inte fälls (månad 00).
      re: new RegExp(`(\\d{8})${PADDED_IDENTITY_SEP}(\\d{4})`, "g"),
      dateFrom: (match) => match[1],
      kind: () => "grouped",
    },
    {
      re: /(\d{8})([-+]|\s+)?(\d{4})/g,
      dateFrom: (match) => match[1],
      kind: (match) => (match[2] ? "hyphenated" : "compact"),
    },
    {
      re: new RegExp(`(\\d{6})${PADDED_IDENTITY_SEP}(\\d{4})`, "g"),
      dateFrom: (match) => match[1],
      kind: () => "grouped",
    },
    {
      re: /(\d{6})([-+]|\s+)?(\d{4})/g,
      dateFrom: (match) => match[1],
      kind: (match) => (match[2] ? "hyphenated" : "compact"),
    },
  ];

  for (const pattern of patterns) {
    pattern.re.lastIndex = 0;
    let match = pattern.re.exec(text);
    while (match) {
      if (isIdentityCandidate(pattern.dateFrom(match), pattern.kind(match))) {
        return true;
      }
      if (match.index === pattern.re.lastIndex) pattern.re.lastIndex += 1;
      match = pattern.re.exec(text);
    }
  }
  return false;
}

/** Bara serverns allowlistade fältnamn; okända nycklar blir `profile`. */
export function sanitizeProfileViolationFields(fields: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const field of fields) {
    const safe = SAFE_VIOLATION_FIELDS.has(field) ? field : UNKNOWN_PROFILE_VIOLATION_FIELD;
    if (seen.has(safe)) continue;
    seen.add(safe);
    result.push(safe);
  }
  return result;
}

function normalizeString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

/** Mod-10 (Luhn), kontrollsiffran i både org.nr och personnummer. */
function isLuhnValid(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[index]);
    if (index % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function normalizeOrgNumber(value: unknown): string | undefined {
  const raw = normalizeString(value, 20);
  if (!raw) return undefined;
  const match = ORG_NUMBER_RAW_RE.exec(raw);
  if (!match) return undefined;
  const digits = `${match[1]}${match[2]}`;
  // Tredje siffran är gruppnummer och är minst 2 för juridiska personer.
  // Ett personnummer bär månaden (01–12) på position 3–4, så dess tredje
  // siffra är alltid 0 eller 1. Det är den enda formskillnaden mellan de två,
  // och därmed det som gör undantaget från guarden försvarbart.
  if (Number(digits[2]) < 2) return undefined;
  if (!isLuhnValid(digits)) return undefined;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

/**
 * Registreringsdatum, lagrat som `YYYY-MM-DD`.
 *
 * Accepterar ett bart datum eller en hel ISO-timestamp (dashen skickar
 * `datetime.isoformat()`), men inget annat: prefixmatchningen släppte tidigare
 * igenom både `2026-02-31` och `2026-07-10 (osäkert)`.
 */
const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function normalizeIsoDate(value: unknown): string | undefined {
  const raw = normalizeString(value, 40);
  if (!raw) return undefined;
  const match = ISO_DATE_RE.exec(raw);
  if (!match) return undefined;
  const [, year, month, day] = match;
  const iso = `${year}-${month}-${day}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  // `new Date` rullar över (31 feb → 3 mars), så jämför tillbaka mot indata.
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() + 1 !== Number(month) ||
    parsed.getUTCDate() !== Number(day)
  ) {
    return undefined;
  }
  return iso;
}

/** True om något värde i grenen bär en personnummerform. */
function branchHasPersonalIdentity(value: unknown, depth: number): boolean {
  if (typeof value === "string") return textHasPersonalIdentityForm(value);
  // Siffror räknas: `8507091234` som JSON-tal är samma läcka som strängen.
  if (typeof value === "number" && Number.isFinite(value)) {
    return textHasPersonalIdentityForm(String(value));
  }
  if (depth >= GUARD_MAX_DEPTH) return false;
  if (Array.isArray(value)) {
    return value.some((item) => branchHasPersonalIdentity(item, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) =>
      branchHasPersonalIdentity(item, depth + 1),
    );
  }
  return false;
}

/**
 * Vilka fält som bär en personnummerformad sifferföljd.
 *
 * Körs på **rå** indata, inte på den normaliserade profilen: normaliseringen
 * släpper okända nycklar, och ett tyst bortfall lär inte avsändaren att den
 * skickade något förbjudet. Returnerar bara allowlistade fältnamn — aldrig
 * värdet och aldrig avsändarstyrda nycklar, som inte ska vidare till loggar
 * eller felsvar. Okända toppnycklar rapporteras som `profile`.
 *
 * Söker igenom nästlade objekt och arrayer till `GUARD_MAX_DEPTH`, men
 * rapporterar bara **toppnivåns** nyckel: en nästlad sökväg är avsändarstyrd
 * text och hör inte i vårt felsvar.
 */
export function findPersonalIdentityViolations(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const violations: string[] = [];

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (GUARD_EXEMPT_FIELDS.has(key)) continue;
    if (branchHasPersonalIdentity(entry, 0)) {
      violations.push(key);
    }
  }

  return sanitizeProfileViolationFields(violations);
}

/** True när `orgNumber` finns men inte är ett organisationsnummer. */
export function hasInvalidOrgNumber(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const raw = (value as Record<string, unknown>).orgNumber;
  if (raw === undefined || raw === null || raw === "") return false;
  const normalized = normalizeOrgNumber(raw);
  return !normalized || !ORG_NUMBER_RE.test(normalized);
}

export function normalizeKostnadsfriCompanyProfile(
  value: unknown,
): KostnadsfriCompanyProfile | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;

  const profile: KostnadsfriCompanyProfile = {
    orgNumber: normalizeOrgNumber(input.orgNumber),
    registeredOffice: normalizeString(input.registeredOffice, 80),
    city: normalizeString(input.city, 80),
    postalCode: normalizeString(input.postalCode, 12),
    streetAddress: normalizeString(input.streetAddress, 160),
    businessDescription: normalizeString(input.businessDescription, 600),
    registeredAt: normalizeIsoDate(input.registeredAt),
  };

  const hasValue = Object.values(profile).some((entry) => entry !== undefined);
  if (!hasValue) return null;

  // Sista linjen: ett fält som passerade guarden men ändå bär en
  // personnummerform lagras inte. Guarden ska ha fällt requesten långt
  // tidigare — det här är skyddet mot en framtida anropsväg som glömmer den.
  for (const [key, entry] of Object.entries(profile)) {
    if (GUARD_EXEMPT_FIELDS.has(key)) continue;
    if (typeof entry === "string" && textHasPersonalIdentityForm(entry)) {
      delete profile[key as keyof KostnadsfriCompanyProfile];
    }
  }

  return Object.values(profile).some((entry) => entry !== undefined) ? profile : null;
}

export function extractKostnadsfriCompanyProfile(
  extraData: Record<string, unknown> | null | undefined,
): KostnadsfriCompanyProfile | null {
  if (!extraData) return null;
  return normalizeKostnadsfriCompanyProfile(extraData.profile);
}

/** Registrets adress i formen `addressSchema` lagrar: gata, `NNN NN`, ort. */
export type KostnadsfriRegisterAddress = BusinessAddress;

/**
 * Formerna nedan prövas mot NFKC-formen, så att helbreddsformer («ＬＧＨ») och
 * «℅» känns igen. Svaret och teckenkontrollerna använder NFC-formen.
 *
 * c/o: «c/o», «C/O», «c / o», «c.o», «c:o», «℅», «care of» och ett fristående
 * «co» («co Andersson», «co. Berg», «Storgatan 1, co Andersson»).
 */
const CARE_OF_RE = /(?<!\p{L})c\s*[/\\.:]\s*o(?!\p{L})|℅|(?<!\p{L})care\s+of(?!\p{L})|(?<!\p{L})co(?:[.:]|\s)/iu;
/** «Box 123», «Postbox 5», «Postfack», «Postlåda», «PL 123»; inte «Boxholm» eller «Boxvägen». */
const POST_BOX_RE = /(?<!\p{L})(?:(?:post)?box|postfack|postlåda|pl)(?!\p{L})/iu;
/** «lgh 1102», «Lgh.1001», «lght», «lgnh», «lägh», «lägenhet», «lägenhetsnr». */
const APARTMENT_RE = /(?<!\p{L})(?:lgh|lght|lgnh|lägh|lägenh\p{L}*)(?!\p{L})/iu;
/**
 * Lantmäteriets lägenhetsnummer utan «lgh»: fyra siffror (våning och lägenhet)
 * efter gatunumret, med komma, bindestreck eller mellanslag: «Gata 12, 1102»,
 * «Gata 12 A 1102», «Gata 12 - 1102». Ett intervall som «Gata 4-6» står kvar.
 */
const TRAILING_APARTMENT_RE = /\d\s*\p{L}?\s*(?:[,\-–]\s*|\s+)\d{4}(?!\d)/u;
/** Våning i ett flerbostadshus kan vara ett hem: «2 tr», «tr 2», «vån 3», «våning 3». */
const FLOOR_RE = /(?<!\p{L})(?:tr|trp|trappa|trappor|vån|våning|vaning)(?!\p{L})/iu;
/** Gatan: bokstäver, gatunummer och vanliga skiljetecken i en adress. */
const STREET_CHARS_RE = /^(?=.*\p{L})(?=.*\d)[\p{L}\d .,'’:&()\-–]+$/u;
/** Orten: bokstäver, mellanslag och bindestreck. */
const CITY_CHARS_RE = /^\p{L}[\p{L} .'’\-–]*$/u;
/**
 * Snävare än `addressSchema` (120/80): profilen klipper långa värden vid 160
 * och 80 tecken, och ett klippt värde ska inte se ut som en hel adress.
 */
const STREET_MAX_CHARS = 80;
const CITY_MAX_CHARS = 40;

/**
 * Registrets adress som underlag för Alinas analys (ägarbeslut 2026-12-12:
 * «Adress får läsas av från leads-källan - absolut»), eller `null`.
 *
 * Bara en hel, välformad adress: gata med nummer, postnummer och ort,
 * validerade med `addressSchema`. Ingen adress för c/o, box, lägenhetsnummer,
 * våning eller ett namn före första kommat, så långt formerna går att känna
 * igen: en mätning i produktionen 2026-12-10 gav 29 % c/o och 5 %
 * lägenhetsnummer. Filtret känner igen former, inte hem: mellan ungefär
 * hälften och sju av tio av de godkända adresserna är också en
 * styrelseledamots egen adress (mätt på lokala leads 2026-12-12). Därför är
 * den bara underlag för analys: den förifylls inte, är ingen besöksadress och
 * når ingen sajt av sig själv. Om Alina nämner den i chatten styrs av regeln i
 * hennes kontext; hennes byggkommando, reparation och snabbändring med gatan
 * stoppas av servern tills kunden bekräftat den i Företagsuppgifter, medan
 * kundens egna ord går igenom (`kostnadsfri/register-address-guard.ts`).
 */
export function registerAddressForAnalysis(
  profile: KostnadsfriCompanyProfile | null | undefined,
): KostnadsfriRegisterAddress | null {
  if (!profile?.streetAddress || !profile.postalCode || !profile.city) return null;
  // NFC först: «å» i NFD (a + ring) är ingen `\p{L}` och fälldes förut.
  const parsed = addressSchema.safeParse({
    street: profile.streetAddress.normalize("NFC"),
    postalCode: profile.postalCode,
    city: profile.city.normalize("NFC"),
  });
  if (!parsed.success) return null;
  const { street, postalCode, city } = parsed.data;
  if (street.length > STREET_MAX_CHARS || city.length > CITY_MAX_CHARS) return null;
  const whole = `${street} ${city}`;
  const probe = whole.normalize("NFKC");
  if ([CARE_OF_RE, POST_BOX_RE, APARTMENT_RE, FLOOR_RE].some((pattern) => pattern.test(probe))) return null;
  const streetProbe = street.normalize("NFKC");
  if (TRAILING_APARTMENT_RE.test(streetProbe)) return null;
  // c/o utan markör: «Anna Andersson, Gata 9» eller «Firma AB, Gata 9». En del
  // före första kommat utan siffra är oftast ett namn, inte gatan. Regeln fäller
  // också «Storgatan, 12», vilket är åt det ofarliga hållet.
  if (streetProbe.includes(",") && !/\d/.test(streetProbe.split(",")[0]!)) return null;
  if (!STREET_CHARS_RE.test(street) || !CITY_CHARS_RE.test(city) || postalCode.startsWith("0")) return null;
  if (textHasPersonalIdentityForm(whole)) return null;
  return { street, postalCode, city };
}

/**
 * True när den **normaliserade** profilen saknas. Speglar SQL-villkoret i
 * `backfillKostnadsfriPageProfile`: saknad/null/primitiv/`{}` *och* ogiltig
 * legacy (nonempty men inte allowlistad) är skrivbart. En giltig pushad
 * profil vinner alltid över fallback.
 */
export function isKostnadsfriProfileSlotEmpty(extraData: unknown): boolean {
  if (!extraData || typeof extraData !== "object" || Array.isArray(extraData)) {
    return true;
  }
  return extractKostnadsfriCompanyProfile(extraData as Record<string, unknown>) === null;
}

/** Negativ sentinel efter miss eller träff utan publicerbar profil. */
export type KostnadsfriProfileFallbackOutcome = "miss" | "empty";

export type KostnadsfriProfileFallback = {
  outcome: KostnadsfriProfileFallbackOutcome;
  checkedAt: string;
};

/** Miss cacheas ett dygn; empty kortare — scrape kan senare rätta underlaget. */
export const KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS = 24 * 60 * 60 * 1000;
export const KOSTNADSFRI_PROFILE_FALLBACK_EMPTY_TTL_MS = 6 * 60 * 60 * 1000;

export function buildKostnadsfriProfileFallback(
  outcome: KostnadsfriProfileFallbackOutcome,
  checkedAt: Date = new Date(),
): KostnadsfriProfileFallback {
  return { outcome, checkedAt: checkedAt.toISOString() };
}

/**
 * True när en negativ lookup-sentinel fortfarande gäller.
 * `unavailable` / timeout / 5xx / läsfel har ingen sentinel.
 * Saknad eller ogiltig `checkedAt` är inte settled — ingen permanent miss.
 */
export function isKostnadsfriProfileFallbackSettled(
  extraData: unknown,
  now: Date | number = Date.now(),
): boolean {
  if (!extraData || typeof extraData !== "object" || Array.isArray(extraData)) {
    return false;
  }
  const fallback = (extraData as Record<string, unknown>).profileFallback;
  if (!fallback || typeof fallback !== "object" || Array.isArray(fallback)) {
    return false;
  }
  const record = fallback as Record<string, unknown>;
  const outcome = record.outcome;
  if (outcome !== "miss" && outcome !== "empty") return false;
  if (typeof record.checkedAt !== "string") return false;
  const checkedAtMs = Date.parse(record.checkedAt);
  if (Number.isNaN(checkedAtMs)) return false;
  const ttlMs =
    outcome === "miss"
      ? KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS
      : KOSTNADSFRI_PROFILE_FALLBACK_EMPTY_TTL_MS;
  const nowMs = typeof now === "number" ? now : now.getTime();
  return nowMs - checkedAtMs < ttlMs;
}
