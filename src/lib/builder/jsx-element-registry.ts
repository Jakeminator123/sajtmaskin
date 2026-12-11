import type { FileNode } from "@/lib/builder/types";

export type JsxElementRegistryItem = {
  id: string;
  tag: string;
  className: string | null;
  idAttribute: string | null;
  text: string | null;
  /** Bildens fasta `alt` och `src` (bara `img` och `Image`; aldrig ur `{…}`). */
  alt?: string | null;
  src?: string | null;
  filePath: string;
  lineNumber: number;
  /** 1-baserad kolumn för taggens `<` på raden. Elementmenyn tar exakt den taggen. */
  column?: number;
};

// Attributen får innehålla `{…}` med `>` i (`onClick={() => välj(dag)}`,
// `${i > 0 ? … : …}`), två nivåer djupt. Förut tog taggen slut vid pilens `>`
// och resten av attributen blev elementets «text».
const JSX_TAG_RE = /<([A-Za-z][\w.-]*)\b((?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\/?>/g;

/**
 * Komponenter i mallarna som blir en känd tagg i sidan (BYGGEN-10: `Link`,
 * `Image` och `Button` i alla fem sajterna, inga `motion.*`). Andra
 * komponenter med versal registreras inte: deras tagg i sidan går inte att
 * veta, och de ska inte kunna vinna över ett element med rätt tagg.
 * `asChild` (Radix Slot) ritar barnet i stället; se buildJsxElementRegistry.
 */
const COMPONENT_TAGS: Record<string, string> = { Link: "a", Image: "img", Button: "button" };

function renderedTag(name: string): string | null {
  if (/^[a-z]/.test(name)) return name.toLowerCase();
  return COMPONENT_TAGS[name] ?? null;
}

/**
 * Namnen som en tagg i sidan kan ha i källan: `a` står som `<a>` eller
 * `<Link>`. Elementmenyn letar efter starttaggen på registrets rad och måste
 * godta samma namn som registret (fel 14: `<Link>` gav «Vi hittade inte
 * elementet» fast punkten till Alina hade rätt fil och rad).
 */
export function sourceTagNames(tag: string): string[] {
  const lower = tag.toLowerCase();
  return [lower, ...Object.keys(COMPONENT_TAGS).filter((name) => COMPONENT_TAGS[name] === lower)];
}

function flattenFileNodes(nodes: FileNode[]): FileNode[] {
  const flat: FileNode[] = [];
  const walk = (items: FileNode[]) => {
    for (const item of items) {
      if (item.type === "file") {
        flat.push(item);
        continue;
      }
      if (item.children?.length) {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return flat;
}

const SOURCE_TEXT_MAX = 140;
const HTML_ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * Den statiska texten före elementets första barn. Bara text utanför `{…}`
 * räknas. Ett uttryck som inte stängs före nästa tagg (`{items.map((i) => (`,
 * `{visa &&`) är kod, inte text: allt från det ostängda `{` släpps. Annars
 * blev koden elementets «text» och rätt element hoppades över i
 * matchCapturedElement för att texten inte liknade sidans.
 */
function normalizeText(value: string): string | null {
  let staticText = "";
  let depth = 0;
  for (const char of value) {
    if (char === "{") depth += 1;
    else if (char === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) staticText += char;
    if (char === "}" && depth === 0) staticText += " ";
  }
  const cleaned = staticText
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      const lower = name.toLowerCase();
      if (!lower.startsWith("#")) return HTML_ENTITIES[lower] ?? entity;
      const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number(lower.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, SOURCE_TEXT_MAX);
}

function getStaticAttribute(attrs: string, name: "className" | "class" | "id"): string | null {
  const attrRegex = new RegExp(
    `\\b${name}\\s*=\\s*(?:\\{\\s*)?(["'\`])([\\s\\S]*?)\\1(?:\\s*\\})?`,
    "i",
  );
  const match = attrs.match(attrRegex);
  if (!match?.[2]) return null;
  // I en mall (`…${villkor ? "a" : ""}`) är bara texten utanför `${…}` säker.
  const value = match[1] === "`" ? withoutTemplateExpressions(match[2]) : match[2];
  return value.replace(/\s+/g, " ").trim() || null;
}

// Entiteter som JSX avkodar i attributsträngar och som syns i bildtexter.
const ATTRIBUTE_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", hellip: "…", ndash: "–", mdash: "—",
  middot: "·", rarr: "→", larr: "←", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", euro: "€", times: "×", eacute: "é",
  aring: "å", auml: "ä", ouml: "ö", Aring: "Å", Auml: "Ä", Ouml: "Ö",
};

/**
 * Avkodar entiteterna i en attributsträng som JSX gör (`&amp;` blir `&`).
 * `null` när en entitet är okänd: då går värdet i sidan inte att veta.
 */
function decodeAttributeEntities(value: string): string | null {
  let unknown = false;
  const decoded = value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (entity, name: string) => {
    if (!name.startsWith("#")) {
      const named = ATTRIBUTE_ENTITIES[name];
      if (named === undefined) unknown = true;
      return named ?? entity;
    }
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (!(code > 0 && code <= 0x10ffff)) unknown = true;
    return unknown ? entity : String.fromCodePoint(code);
  });
  return unknown ? null : decoded;
}

/**
 * Ett fast `alt` eller `src` som sidan visar det: `alt="…"` och `alt='…'`
 * med entiteterna avkodade som JSX gör, eller `alt={"…"}`; `alt=""` ger `""`.
 * `null` betyder okänt: ett uttryck (`src={bild.url}`, en mall), inget
 * attribut, spridda attribut (`{...bild}`) som kan sätta värdet, en okänd
 * entitet eller en strängliteral med `\` (en JS-escape som `å`).
 * Attributet måste stå för sig självt, så `data-src` räknas inte.
 */
function getFixedImageAttribute(attrs: string, name: "alt" | "src"): string | null {
  if (/\{\s*\.\.\./.test(attrs)) return null;
  const match = attrs.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*(?:"([^"]*)"|'([^']*)')\\s*\\})`),
  );
  if (!match) return null;
  const quoted = match[1] ?? match[2];
  const literal = match[3] ?? match[4] ?? "";
  const value = quoted !== undefined ? decodeAttributeEntities(quoted) : literal.includes("\\") ? null : literal;
  return value === null ? null : value.replace(/\s+/g, " ").trim();
}

/**
 * Mallens fasta klasser. En klass som sitter ihop med `${…}`
 * (`grid-cols-${n}`) är inte fast och släpps helt (F10).
 */
function withoutTemplateExpressions(value: string): string {
  let out = "";
  let depth = 0;
  let glued = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i] ?? "";
    if (depth === 0 && char === "$" && value[i + 1] === "{") {
      depth = 1;
      i += 1;
      out = out.replace(/\S+$/, "");
    } else if (depth > 0) {
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      if (depth === 0) glued = true;
    } else if (glued && /\S/.test(char)) {
      continue;
    } else {
      glued = false;
      out += char;
    }
  }
  return out;
}

function getLineNumber(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

// Självstängande taggar först i innehållet (`<Icon … />`, `<br />`).
const LEADING_SELF_CLOSING_RE = /^(?:\s*<[A-Za-z][\w.-]*\b(?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\/>)+/;

/**
 * Texten före elementets första barn. En ikon före texten
 * (`<Link><CalendarPlus /> Boka tid</Link>`) hoppas över; förut blev texten
 * null och en kortare länk vars ord fanns i sidans text vann (granskningen av
 * #2164, F2).
 */
function extractPossibleText(content: string, fromIndex: number): string | null {
  const rest = content.slice(fromIndex, fromIndex + 600);
  const afterIcons = rest.slice(rest.match(LEADING_SELF_CLOSING_RE)?.[0].length ?? 0);
  const beforeNextTag = afterIcons.slice(0, 220).split("<")[0] || "";
  return normalizeText(beforeNextTag);
}

function isEligibleFile(path: string): boolean {
  return /\.(tsx|jsx)$/i.test(path);
}

export function buildJsxElementRegistry(files: FileNode[]): JsxElementRegistryItem[] {
  const result: JsxElementRegistryItem[] = [];
  const flatFiles = flattenFileNodes(files);

  for (const file of flatFiles) {
    if (!isEligibleFile(file.path) || !file.content) continue;
    const content = file.content;
    const matches = content.matchAll(JSX_TAG_RE);
    // `<Button asChild className="…"><Link>` ritar en `<a>` med knappens
    // klasser. Klasserna förs till nästa tagg, som är barnet.
    let slotClassName: string | null = null;

    for (const match of matches) {
      const name = match[1] ?? "";
      const attrs = match[2] || "";
      const wholeTag = match[0] || "";
      const index = match.index ?? -1;

      if (!name || index < 0) continue;

      const ownClassName = getStaticAttribute(attrs, "className") || getStaticAttribute(attrs, "class");
      const inheritedClassName: string | null = slotClassName;
      slotClassName = null;
      if (/^[A-Z]/.test(name) && !wholeTag.endsWith("/>") &&
        /(?:^|\s)asChild(?:\s*=\s*\{\s*true\s*\})?(?=[\s/]|$)/.test(attrs)) {
        slotClassName = [inheritedClassName, ownClassName].filter(Boolean).join(" ") || null;
        continue;
      }
      const tag = renderedTag(name);
      if (!tag) continue;

      const className = [inheritedClassName, ownClassName].filter(Boolean).join(" ") || null;
      const idAttribute = getStaticAttribute(attrs, "id");
      const isSelfClosing = wholeTag.endsWith("/>");
      const text = isSelfClosing ? null : extractPossibleText(content, index + wholeTag.length);
      const lineNumber = getLineNumber(content, index);
      const image = tag === "img";

      result.push({
        id: `${file.path}:${lineNumber}:${result.length}`,
        tag,
        className,
        idAttribute,
        text,
        ...(image && { alt: getFixedImageAttribute(attrs, "alt"), src: getFixedImageAttribute(attrs, "src") }),
        filePath: file.path,
        lineNumber,
        column: index - (content.lastIndexOf("\n", index - 1) + 1) + 1,
      });
    }
  }

  return result.sort((a, b) => {
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    return a.lineNumber - b.lineNumber;
  });
}

export function filterJsxElementRegistry(
  items: JsxElementRegistryItem[],
  query: string,
): JsxElementRegistryItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return items;
  return items.filter((item) => {
    const haystack = [
      item.tag,
      item.className || "",
      item.idAttribute || "",
      item.text || "",
      item.filePath,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(trimmed);
  });
}

export type CapturedElementHint = {
  tag?: string;
  id?: string | null;
  className?: string | null;
  text?: string | null;
  selector?: string | null;
  /** Bildens `alt` och `src` i sidan (bryggan kortar dem till 160 tecken). */
  alt?: string | null;
  src?: string | null;
};

export type RegistryMatch = {
  item: JsxElementRegistryItem;
  score: number;
};

/**
 * Lika poäng i toppen, men alla toppkandidater står i samma fil: filen är
 * säker, raden är en av `lineNumbers`.
 */
export type SourceLineCandidates = {
  filePath: string;
  lineNumbers: number[];
};

export type RegistryMatchResult = {
  match: RegistryMatch | null;
  candidates: SourceLineCandidates | null;
};

/** Fler lika rader än så i samma fil ger ingen träff alls. */
export const SOURCE_LINE_CANDIDATES_MAX = 10;

function classOverlap(a: string, b: string): number {
  const setA = new Set(a.split(/\s+/).filter(Boolean));
  const setB = new Set(b.split(/\s+/).filter(Boolean));
  let hits = 0;
  for (const cls of setA) {
    if (setB.has(cls)) hits += 1;
  }
  if (setA.size === 0) return 0;
  return hits / Math.max(setA.size, setB.size);
}

function classesShown(hintClassName: string, sourceClassName: string): boolean {
  const shown = new Set(hintClassName.split(/\s+/).filter(Boolean));
  return sourceClassName.split(/\s+/).filter(Boolean).every((cls) => shown.has(cls));
}

const SCORE_EPSILON = 1e-9;

// Bryggan kortar sidans text till 80 eller 160 tecken (inspect-bridge-script).
const HINT_TEXT_MAX = 80;

function words(value: string): string[] {
  return value.toLowerCase().replace(/&[a-z]+;/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Hur väl källans statiska text stämmer med sidans text. Källans text är det
 * som står före elementets första barn, så sidan visar den plus barnens och
 * uttryckens text. Varje ord i källan måste därför finnas i sidan. Ett ord
 * som sidan inte visar betyder ett annat element: «boka direkt hos Cal.com»
 * är inte knappen «Boka en provlektion», och spanen «Till turneringarna» är
 * inte länken «Turneringar» (staging 2026-12-10, fel 4a och 4b). Förut räckte
 * ett gemensamt ord, eller att sidans text fanns inuti källans.
 */
function textSimilarity(hintText: string, sourceText: string): number {
  const hint = words(hintText);
  // Registret kortar källans text till 140 tecken; det sista ordet kan vara halvt.
  const source = words(sourceText).slice(0, sourceText.length >= SOURCE_TEXT_MAX ? -1 : undefined);
  // Text med bara tecken («&», «–», «·») ger inga ord. Då gäller bara samma
  // sträng; förut blev likheten 0 och rätt element sållades bort (F7).
  if (hint.length === 0 || source.length === 0) {
    const shownText = hintText.replace(/\s+/g, " ").trim();
    return shownText && shownText === sourceText.replace(/\s+/g, " ").trim() ? 1 : 0;
  }
  if (hint.join(" ") === source.join(" ")) return 1;
  const shown = new Set(hint);
  if (source.every((word) => shown.has(word))) return 0.7;
  // Sidans text kan vara avkortad av bryggan: då räcker att det som kom med
  // (utom det sista, kanske halva, ordet) står först i källan.
  if (hintText.trim().length >= HINT_TEXT_MAX && hint.length > 1) {
    const kept = hint.slice(0, -1);
    if (kept.every((word, i) => source[i] === word)) return 0.7;
  }
  return 0;
}

// Bryggan kortar `alt` och `src` till 160 tecken (inspect-bridge-script).
const HINT_ATTRIBUTE_MAX = 160;

type ImageValueCheck = "same" | "different" | "unknown";

const PAGE_BASE = "http://sidan.invalid";
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);
const normalizeSpace = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * Jämför sidans `alt` eller `src` med källans fasta värde. Uteslutning kräver
 * SÄKER olikhet (granskningen av #2176, R2-2): allt som kan vara samma värde
 * efter avkodning eller omskrivning är `unknown`. `unknown` också när något
 * av dem saknas: källan har ett uttryck eller spridda attribut, eller bryggan
 * skickade inget. Bryggan kortar värden till 160 tecken: ett kortat värde
 * jämförs som början av källans.
 *
 * `src` kan skrivas om av bildoptimeringen. `/_next/image?url=…` (också med
 * basväg eller CDN-värd) gäller adressen i `url`; går den inte att avkoda är
 * den okänd. En egen bildladdare (R2-3): en frågeparameter vars avkodade
 * värde är källans adress räknas som lika; en annan värd än källans
 * rotrelativa adress, eller en adress som innehåller källans, är okänd.
 */
function compareImageValue(
  name: "alt" | "src",
  shown: string | null | undefined,
  source: string | null | undefined,
): ImageValueCheck {
  if (shown === undefined || source === null || source === undefined) return "unknown";
  // Bryggan skickar `null` för ett tomt eller saknat attribut. Ett tomt `alt`
  // är ett värde; en bild utan `src` i sidan säger inget om källan.
  if (shown === null && name === "src") return "unknown";
  // Kortat före trimningen: bryggans 160 tecken kan sluta med ett mellanslag.
  const truncated = (shown ?? "").length >= HINT_ATTRIBUTE_MAX;
  const value = normalizeSpace(shown ?? "");
  const equal = (page: string) => page === source || (truncated && source.startsWith(page));
  if (equal(value)) return "same";
  if (name === "alt") return "different";

  let url: URL;
  try {
    url = new URL(value, PAGE_BASE);
  } catch {
    // Ingen bildladdare ger en ogiltig adress ur en giltig.
    return value.includes(source) ? "unknown" : "different";
  }
  if (url.pathname.endsWith("/_next/image")) {
    const inner = url.searchParams.get("url");
    if (!inner || inner.includes(REPLACEMENT_CHARACTER)) return "unknown";
    // En kortad adress kan sluta mitt i en `%xx`; den kom då inte med.
    return equal(normalizeSpace(truncated ? inner.replace(/%[0-9a-f]?$/i, "") : inner)) ? "same" : "different";
  }
  if ([...url.searchParams.values()].some((param) => normalizeSpace(param) === source)) return "same";
  const rootRelative = source.startsWith("/") && !source.startsWith("//");
  if ((url.origin !== PAGE_BASE && rootRelative) || value.includes(source)) return "unknown";
  return "different";
}

/**
 * Visar sidan SÄKERT en annan bild än källans fasta `src`? Samma regel som
 * bildtvillingarna: omskrivningar och kortade värden är okända, inte olika.
 */
export function imageSourceDiffers(shown: string | null | undefined, source: string): boolean {
  return compareImageValue("src", shown, source) === "different";
}

/**
 * Delad topp bland bilder: ta bort toppkandidater vars FASTA `alt` eller
 * `src` skiljer sig från sidans. Okända värden stannar. `confirmed` räknar
 * hur många fasta värden som stämmer.
 */
function imageTwinsLeft(hint: CapturedElementHint, tops: RegistryMatch[]) {
  const left: { entry: RegistryMatch; confirmed: number }[] = [];
  for (const entry of tops) {
    const checks = [
      compareImageValue("alt", hint.alt, entry.item.alt),
      compareImageValue("src", hint.src, entry.item.src),
    ];
    if (checks.includes("different")) continue;
    left.push({ entry, confirmed: checks.filter((check) => check === "same").length });
  }
  return left;
}

const NO_MATCH: RegistryMatchResult = { match: null, candidates: null };

function withoutColumn(entry: RegistryMatch): RegistryMatch {
  const item = { ...entry.item };
  delete item.column;
  return { ...entry, item };
}

/**
 * Källfälten i en punkt till chatten. Säker träff: fil och rad. Rätt fil,
 * osäker rad: filen och kandidatraderna, ingen rad. Annars `fallbackPath`
 * (sidans egen källmärkning) utan rad, men bara om den inte motsäger
 * kandidaternas fil.
 */
export function focusPointSourceFields(
  result: RegistryMatchResult,
  fallbackPath: string | null = null,
): { sourcePath: string | null; sourceLine: number | null; sourceLineCandidates?: number[] } {
  if (result.match) {
    return { sourcePath: result.match.item.filePath, sourceLine: result.match.item.lineNumber };
  }
  const candidates = result.candidates;
  if (candidates && (!fallbackPath || fallbackPath === candidates.filePath)) {
    return { sourcePath: candidates.filePath, sourceLine: null, sourceLineCandidates: [...candidates.lineNumbers] };
  }
  return { sourcePath: fallbackPath, sourceLine: null };
}

export function matchCapturedElement(
  registry: JsxElementRegistryItem[],
  hint: CapturedElementHint,
): RegistryMatch | null {
  return matchCapturedElementWithCandidates(registry, hint).match;
}

/**
 * Som matchCapturedElement, men med kandidatraderna när toppen är delad och
 * alla toppkandidater står i samma fil («rätt fil, osäker rad»). Står de i
 * olika filer blir det ingen träff alls: fel fil är värre än ingen.
 */
export function matchCapturedElementWithCandidates(
  registry: JsxElementRegistryItem[],
  hint: CapturedElementHint,
): RegistryMatchResult {
  if (!hint.tag || ["html", "body", "head", "style", "script"].includes(hint.tag)) return NO_MATCH;
  if (registry.length === 0) return NO_MATCH;

  const scored: RegistryMatch[] = [];

  for (const item of registry) {
    let score = 0;

    if (item.tag === hint.tag) {
      score += 30;
    } else {
      continue;
    }

    const idMatches = Boolean(hint.id && item.idAttribute && hint.id === item.idAttribute);
    if (idMatches) {
      score += 50;
    }

    if (hint.className && item.className) {
      // Samma princip som för texten: källans fasta klasser står alltid i
      // sidan. En klass som sidan saknar betyder ett annat element. Utan
      // regeln vann sidfotslänken «Turneringar» på texten över menylänken
      // `<Link>{label}</Link>` vars klasser stämde (granskningen av #2164, F1).
      if (!idMatches && !classesShown(hint.className, item.className)) continue;
      score += classOverlap(hint.className, item.className) * 40;
    } else if (!hint.className && item.className && !idMatches) {
      // Ett element utan klass i sidan kan inte vara ett med fasta klasser (F8).
      continue;
    }

    if (hint.text && item.text) {
      const similarity = textSimilarity(hint.text, item.text);
      // Olika synlig text är ett annat element. Utan regeln vann en skiplänk
      // `<a>` i app/layout.tsx på tagg och delade klasser över knappen
      // `<Button asChild><Link>` i app/page.tsx (staging 2026-12-10).
      // Ett `id` som stämmer väger tyngre: källans starttext kan bytas när
      // sidan körs («Laddar…» blir «Öppet nu»).
      if (similarity === 0 && !idMatches) continue;
      score += similarity * 35;
    }

    if (score <= 30) continue;
    scored.push({ item, score });
  }

  if (scored.length === 0) return NO_MATCH;
  const top = Math.max(...scored.map((entry) => entry.score));
  const tops = scored.filter((entry) => top - entry.score <= SCORE_EPSILON);
  if (tops.length === 1) return { match: tops[0] ?? null, candidates: null };

  // Delad topp. Bilder med samma klasser (fel 15) skiljs åt av fasta `alt`
  // och `src`, aldrig av poäng: en kandidat vars fasta värde skiljer sig från
  // sidans är en annan bild. Står exakt en kvar och den har ett fast värde
  // som stämmer är den säker.
  let left = tops;
  if (hint.tag === "img") {
    const twins = imageTwinsLeft(hint, tops);
    const [only] = twins;
    if (twins.length === 1 && only && only.confirmed > 0) return { match: only.entry, candidates: null };
    left = twins.map((twin) => twin.entry);
  }
  const [first] = left;
  if (!first) return NO_MATCH;
  const lineNumbers = [...new Set(left.map((entry) => entry.item.lineNumber))].sort((a, b) => a - b);
  const oneFile = left.every((entry) => entry.item.filePath === first.item.filePath);
  if (left.length === 1 || !oneFile || lineNumbers.length > SOURCE_LINE_CANDIDATES_MAX) return NO_MATCH;
  // Flera element på samma rad i samma fil: fil och rad är säkra, men inte
  // vilket av dem. En delad topp ger aldrig en kolumn (granskningen av #2176,
  // R2-1): utan kolumn nekar elementmenyn när raden har flera möjliga taggar.
  if (lineNumbers.length === 1) return { match: withoutColumn(first), candidates: null };
  // Annars går de inte att skilja: hellre rätt fil och kandidatraderna än
  // den första i sorteringen. Filen ges bara när den är entydig.
  return { match: null, candidates: { filePath: first.item.filePath, lineNumbers } };
}
