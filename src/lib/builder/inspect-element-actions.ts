import type { QuickEditClientOp } from "@/lib/builder/engine-files-patch";
import type { RepetitionVerdict } from "@/lib/builder/element-repetition";
import { imageSourceDiffers, sourceTagNames } from "@/lib/builder/jsx-element-registry";

/**
 * Klassificering av ett element som användaren pekat ut i previewen.
 *
 * Inspektorbron ger elementets DOM-fakta (tagg, egen text, `src`) och
 * JSX-registret ger fil + rad. Den här modulen sätter ihop de två och svarar på
 * EN fråga: vilka direkta åtgärder går faktiskt att utföra på elementet?
 *
 * Svaret måste komma före menyn — annars erbjuder menyn åtgärder som tystnar.
 * Allt här är läs-only och rent: inga nätverksanrop, ingen DOM, inget React.
 */

/** DOM-fakta som det injicerade bron-scriptet skickar upp för ett element. */
export type InspectedElement = {
  tag: string;
  /** Elementets EGNA textnoder (inte barnens) — `null` när det saknas. */
  ownText: string | null;
  /** Hela den synliga texten inklusive barn. */
  text: string | null;
  /** `src` som den ser ut i webbläsaren (kan vara omskriven av bildoptimering). */
  src: string | null;
  childElementCount: number;
};

/** Träffen i koden: fil och rad där elementets starttagg står. */
export type InspectCodeLocation = {
  filePath: string;
  lineNumber: number;
  /** 1-baserad kolumn för starttaggens `<` (registret). Då tas exakt den taggen. */
  column?: number;
};

export type TextEditTarget = {
  filePath: string;
  lineNumber: number;
  /** Exakt sträng i filen som byts ut. */
  find: string;
  /** 1-baserad förekomst i filen (krävs när strängen inte är unik). */
  occurrence: number;
  /** Nuvarande text, för förifyllning av rutan. */
  current: string;
};

export type ImageEditTarget = {
  filePath: string;
  lineNumber: number;
  /** Hela attributet som det står skrivet, t.ex. `src="/hero.png"`. */
  find: string;
  occurrence: number;
  currentSrc: string;
  quote: string;
};

export type DeleteElementTarget = {
  filePath: string;
  lineNumber: number;
  tagName: string;
};

export type InspectAction<T> =
  | { available: true; target: T }
  | { available: false; reason: string };

export type InspectElementActions = {
  editText: InspectAction<TextEditTarget>;
  replaceImage: InspectAction<ImageEditTarget>;
  deleteElement: InspectAction<DeleteElementTarget>;
  /** Ritar källelementet ett eller flera element? Saknas när elementet inte hittades i koden. */
  repetition?: RepetitionVerdict;
};

/** Filändelser där en JSX-nod kan bo (samma dialektregel som borttagningen). */
const JSX_CAPABLE_EXT_RE = /\.(?:[mc]?jsx?|tsx)$/i;

const NO_CODE_MATCH = "Vi hittade inte elementet i sidans kod.";
const FILE_NOT_LOADED = "Sidans kod är inte inläst ännu.";
const TAG_NOT_ON_LINE = "Vi hittade inte elementet i sidans kod.";
const SEVERAL_ON_LINE =
  "Raden har flera element av samma slag, så vi vet inte vilket du menar. Ändra det i kodvyn i stället.";
const TEXT_DIFFERS = "Texten på skärmen ser inte likadan ut som i koden.";
const IMAGE_DIFFERS = "Bilden på skärmen är inte samma som i koden.";

const ASK_ALINA = "Skicka punkten till chatten och be Alina ändra eller ta bort just det här.";
/**
 * Beskeden när källelementet ritar flera element i sidan (staging
 * 2026-12-11: «Er del:» ändrades i alla fem stegen, alla nio sidfotslänkar
 * försvann). Varje besked är sant också när sidan inte räknade.
 */
export const REPETITION_REASONS = {
  listShown: `Elementet är ett av flera som ritas från samma mall i koden, så en ändring här ändrar alla. ${ASK_ALINA}`,
  list: `Elementet ritas från en mall i koden som kan rita flera likadana, så en ändring här kan ändra fler än det här. ${ASK_ALINA}`,
  component: `Elementet ligger i en del som används på flera ställen på sajten, så en ändring här ändrar alla ställena. ${ASK_ALINA}`,
  page: `Elementet ligger i en mall som ritar flera sidor, så en ändring här ändrar alla de sidorna. ${ASK_ALINA}`,
  unknown: "Vi kan inte se säkert att en ändring här bara gäller det här elementet. Skicka punkten till chatten och be Alina ändra eller ta bort det.",
} as const;

function repetitionReason(verdict: RepetitionVerdict): string | null {
  if (verdict.kind === "one") return null;
  if (verdict.kind === "unknown") return REPETITION_REASONS.unknown;
  if (verdict.reason === "list") return verdict.count ? REPETITION_REASONS.listShown : REPETITION_REASONS.list;
  return REPETITION_REASONS[verdict.reason];
}

const ENTITIES: Array<[RegExp, string]> = [
  [/&nbsp;/g, " "],
  [/&amp;/g, "&"],
  [/&quot;/g, '"'],
  [/&#0*39;|&apos;/g, "'"],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
];

function normalizeVisibleText(value: string): string {
  let out = value;
  for (const [pattern, replacement] of ENTITIES) {
    out = out.replace(pattern, replacement);
  }
  // Non-breaking space i källan renderas som vanligt mellanslag.
  return out.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function lineStartIndex(content: string, lineNumber: number): number {
  let index = 0;
  for (let line = 1; line < lineNumber; line += 1) {
    const next = content.indexOf("\n", index);
    if (next === -1) return -1;
    index = next + 1;
  }
  return index <= content.length ? index : -1;
}

type OpeningTag = {
  /** Taggens namn som det står i källan (`Link` för sidans `a`). */
  name: string;
  /** Index för `<`. */
  start: number;
  /** Index för `>`. */
  end: number;
  attributes: string;
  selfClosing: boolean;
};

/**
 * Hittar starttaggens exakta span. Skannern hoppar över citerade värden och
 * `{…}`-uttryck så ett `>` inuti ett attribut inte avslutar taggen för tidigt.
 */
function scanOpeningTag(content: string, tagStart: number, tag: string): OpeningTag | null {
  let index = tagStart + 1 + tag.length;
  let quote: string | null = null;
  let braceDepth = 0;
  while (index < content.length) {
    const char = content[index];
    if (quote) {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      index += 1;
      continue;
    }
    if (char === "{") {
      braceDepth += 1;
      index += 1;
      continue;
    }
    if (char === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      index += 1;
      continue;
    }
    if (braceDepth === 0 && char === ">") {
      const selfClosing = content[index - 1] === "/";
      const attributesEnd = selfClosing ? index - 1 : index;
      return {
        name: tag,
        start: tagStart,
        end: index,
        attributes: content.slice(tagStart + 1 + tag.length, attributesEnd),
        selfClosing,
      };
    }
    index += 1;
  }
  return null;
}

/**
 * Starttaggen på registrets rad. Sidans tagg kan heta något annat i källan
 * (`a` står som `<Link>`, `img` som `<Image>`), och attributen kan stå på
 * nästa rad (`<button` ensamt på raden). Båda gav «Vi hittade inte elementet»
 * fast punkten till Alina hade rätt fil och rad (staging 2026-12-10, fel 14).
 *
 * Menyns åtgärder skriver kod och får aldrig gissa (granskningen av #2176,
 * F2). Med registrets kolumn tas exakt taggen där. Utan kolumn måste taggen
 * vara ensam bland de godtagna namnen på raden; annars `several`. Namnen
 * jämförs med skiftläge: `<link>` i `<head>` är inte `<Link>`.
 */
function findOpeningTagOnLine(
  content: string,
  location: InspectCodeLocation,
  tag: string,
): { opening: OpeningTag | null; several: boolean; line: string } {
  const start = lineStartIndex(content, location.lineNumber);
  if (start < 0) return { opening: null, several: false, line: "" };
  const lineEndRaw = content.indexOf("\n", start);
  const lineEnd = lineEndRaw === -1 ? content.length : lineEndRaw;
  const line = content.slice(start, lineEnd);
  const names = sourceTagNames(tag).map(escapeRegExp).join("|");
  const pattern = new RegExp(`<(${names})(?=[\\s/>]|$)`, "g");
  const openings: OpeningTag[] = [];
  for (const match of line.matchAll(pattern)) {
    const scanned = scanOpeningTag(content, start + match.index, match[1] ?? tag);
    if (!scanned) continue;
    if (location.column !== undefined) {
      if (match.index + 1 === location.column) return { opening: scanned, several: false, line };
      continue;
    }
    openings.push(scanned);
  }
  if (openings.length > 1) return { opening: null, several: true, line };
  return { opening: openings[0] ?? null, several: false, line };
}

/**
 * Borttagningen på servern tar den minsta noden på raden vars namn är lika
 * utan hänsyn till skiftläge, och den kan inte ta en kolumn. Står fler
 * sådana starttaggar på raden kan den ta fel element.
 */
function deleteTargetIsAlone(line: string, name: string): boolean {
  const wanted = name.toLowerCase();
  let count = 0;
  for (const match of line.matchAll(/<([A-Za-z][\w.-]*)(?=[\s/>]|$)/g)) {
    if ((match[1] ?? "").toLowerCase() === wanted) count += 1;
  }
  return count === 1;
}

/** 1-baserad förekomst av `needle` i `content` med start på `index`. */
function occurrenceAt(content: string, needle: string, index: number): number {
  let count = 0;
  let from = 0;
  while (from <= index) {
    const found = content.indexOf(needle, from);
    if (found === -1 || found > index) break;
    count += 1;
    if (found === index) return count;
    from = found + needle.length;
  }
  return count > 0 ? count : 1;
}

type SourceAttribute = {
  /** Attributet som det står skrivet, t.ex. `src="/hero.png"`. */
  raw: string;
  value: string;
  quote: string;
};

/**
 * Attributet måste stå för sig självt — `(?:^|\s)` i stället för `\b` så att
 * `data-src="…"` inte plockas upp som elementets `src`.
 */
function readLiteralAttribute(attributes: string, name: string): SourceAttribute | null {
  const literal = new RegExp(
    `(?:^|\\s)(${name}\\s*=\\s*(["'])((?:(?!\\2)[^\\\\])*)\\2)`,
    "i",
  );
  const match = attributes.match(literal);
  if (match?.[1] && typeof match[3] === "string") {
    return { raw: match[1], value: match[3], quote: match[2] };
  }
  return null;
}

function hasAttribute(attributes: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name}\\s*=`, "i").test(attributes);
}

function unavailable<T>(reason: string): InspectAction<T> {
  return { available: false, reason };
}

/**
 * Elementets fasta text före första barnet (`null` när den saknas, är ett
 * uttryck eller när elementet har barn i sidan).
 */
function literalBody(element: InspectedElement, content: string, opening: OpeningTag) {
  if (opening.selfClosing || element.childElementCount > 0) return null;
  const bodyStart = opening.end + 1;
  const nextTag = content.indexOf("<", bodyStart);
  const rawBody = content.slice(bodyStart, nextTag === -1 ? content.length : nextTag);
  return { bodyStart, rawBody, dynamic: rawBody.includes("{"), literal: rawBody.trim() };
}

// Bryggan kortar `ownText` till 400 och `text` till 160 tecken (inspect-bridge-script).
const OWN_TEXT_MAX = 400;
const TEXT_MAX = 160;

/** En HTML-entitet som `normalizeVisibleText` inte avkodar (`&copy;`, `&rsquo;`, `&#x27;`). */
const UNDECODED_ENTITY_RE = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;

/**
 * Sidans text mot källans: `same`, `cut` (sidans text är kortad av bryggan
 * och är början av källans), `unknown` (källan har en entitet som inte
 * avkodas, så texterna går inte att jämföra) eller `different`.
 */
function compareVisibleText(element: InspectedElement, literal: string): "same" | "cut" | "unknown" | "different" {
  const visible = element.ownText ?? element.text ?? "";
  const shown = normalizeVisibleText(visible);
  const source = normalizeVisibleText(literal);
  if (shown === source) return "same";
  if (UNDECODED_ENTITY_RE.test(source)) return "unknown";
  const max = element.ownText != null ? OWN_TEXT_MAX : TEXT_MAX;
  return visible.length >= max && source.startsWith(shown) ? "cut" : "different";
}

/**
 * Är källans element det som syns? En fast text eller en fast bildadress som
 * skiljer sig från sidans betyder att träffen kan vara ett annat element. Då
 * nekas ALLA åtgärder, inte bara textändringen (staging 2026-12-11: «Ta bort»
 * var öppen fast «Ändra texten» var gråad för samma element).
 */
function identityProblem(element: InspectedElement, content: string, opening: OpeningTag): string | null {
  const body = literalBody(element, content, opening);
  if (body && !body.dynamic && body.literal && compareVisibleText(element, body.literal) === "different") {
    return TEXT_DIFFERS;
  }
  if (element.tag === "img") {
    const src = readLiteralAttribute(opening.attributes, "src");
    if (src && !src.value.includes("&") && imageSourceDiffers(element.src, src.value.replace(/\s+/g, " ").trim())) {
      return IMAGE_DIFFERS;
    }
  }
  return null;
}

/**
 * Vilka direkta åtgärder som går att utföra på det utpekade elementet.
 * Otillgängliga åtgärder får en kort orsak i klarspråk — menyn visar dem
 * gråade i stället för att dölja dem.
 *
 * Alla tre skrivande åtgärderna vilar på samma bedömning: rätt tagg på raden,
 * samma text eller bild som i sidan, och att källelementet ritar ETT element
 * (`repetitionAt`, se element-repetition.ts). Först därefter gäller varje
 * åtgärds egna villkor.
 */
export function classifyInspectedElement(params: {
  element: InspectedElement;
  location: InspectCodeLocation | null;
  fileContent: string | null;
  /** Domen för starttaggen som börjar på `index` i filen. */
  repetitionAt: (index: number) => RepetitionVerdict;
}): InspectElementActions {
  const { element, location, fileContent, repetitionAt } = params;

  if (!location) {
    return {
      editText: unavailable(NO_CODE_MATCH),
      replaceImage: unavailable(NO_CODE_MATCH),
      deleteElement: unavailable(NO_CODE_MATCH),
    };
  }

  const allUnavailable = (reason: string, repetition?: RepetitionVerdict): InspectElementActions => ({
    editText: unavailable(reason),
    replaceImage: unavailable(reason),
    deleteElement: unavailable(reason),
    ...(repetition && { repetition }),
  });

  // Utan filens innehåll går det inte att se vilken tagg på raden som avses.
  if (!fileContent) return allUnavailable(FILE_NOT_LOADED);

  const { opening, several, line } = findOpeningTagOnLine(fileContent, location, element.tag);
  if (several) return allUnavailable(SEVERAL_ON_LINE);
  if (!opening) return allUnavailable(TAG_NOT_ON_LINE);

  const repetition = repetitionAt(opening.start);
  const identity = identityProblem(element, fileContent, opening);
  if (identity) return allUnavailable(identity, repetition);
  const repeated = repetitionReason(repetition);
  if (repeated) return allUnavailable(repeated, repetition);

  const deleteElement: InspectAction<DeleteElementTarget> = !JSX_CAPABLE_EXT_RE.test(location.filePath)
    ? unavailable("Elementet ligger i en fil där det inte går att ta bort delar.")
    : !deleteTargetIsAlone(line, opening.name)
      ? unavailable(SEVERAL_ON_LINE)
      : {
          available: true,
          // Borttagningen letar efter taggen som den står i källan (`Link`, inte `a`).
          target: { filePath: location.filePath, lineNumber: location.lineNumber, tagName: opening.name },
        };

  return {
    editText: classifyText(element, location, fileContent, opening),
    replaceImage: classifyImage(element, location, fileContent, opening),
    deleteElement,
    repetition,
  };
}

function classifyText(
  element: InspectedElement,
  location: InspectCodeLocation,
  content: string,
  opening: OpeningTag,
): InspectAction<TextEditTarget> {
  if (opening.selfClosing) {
    return unavailable("Det här elementet har ingen text.");
  }
  if (element.childElementCount > 0) {
    return unavailable("Elementet innehåller andra element i stället för egen text.");
  }

  const body = literalBody(element, content, opening);
  if (!body) return unavailable("Det här elementet har ingen text.");
  const { bodyStart, rawBody, literal } = body;
  if (body.dynamic) {
    return unavailable("Texten hämtas från en annan del av koden.");
  }

  if (!literal) {
    return unavailable("Det här elementet har ingen text.");
  }

  // Olika text är redan nekad (identityProblem). En kortad text pekar ut
  // elementet, men rutan kan inte visa och spara den säkert. En entitet som
  // inte avkodas säger inget om elementet, men texten går inte att jämföra:
  // bara textändringen nekas (som före 2d).
  const comparison = compareVisibleText(element, literal);
  if (comparison === "cut") {
    return unavailable("Texten är för lång för att ändras här. Skicka punkten till chatten och be Alina ändra den.");
  }
  if (comparison === "unknown") return unavailable(TEXT_DIFFERS);
  const literalIndex = bodyStart + rawBody.indexOf(literal);
  return {
    available: true,
    target: {
      filePath: location.filePath,
      lineNumber: location.lineNumber,
      find: literal,
      occurrence: occurrenceAt(content, literal, literalIndex),
      current: literal,
    },
  };
}

function classifyImage(
  element: InspectedElement,
  location: InspectCodeLocation,
  content: string,
  opening: OpeningTag,
): InspectAction<ImageEditTarget> {
  if (element.tag !== "img") {
    return unavailable("Det här elementet är ingen bild.");
  }
  const attribute = readLiteralAttribute(opening.attributes, "src");
  if (!attribute) {
    if (hasAttribute(opening.attributes, "src")) {
      return unavailable("Bildens adress hämtas från en annan del av koden.");
    }
    return unavailable("Bilden saknar en adress som går att byta här.");
  }

  const attributeIndex = content.indexOf(attribute.raw, opening.start);
  return {
    available: true,
    target: {
      filePath: location.filePath,
      lineNumber: location.lineNumber,
      find: attribute.raw,
      occurrence: occurrenceAt(content, attribute.raw, attributeIndex),
      currentSrc: attribute.value,
      quote: attribute.quote,
    },
  };
}

/** Tecken som skulle göra JSX-texten osyntaktisk om de skrevs rakt in. */
const FORBIDDEN_TEXT_CHARS = /[<>{}]/;

/** `null` = texten går att spara. Annars en orsak i klarspråk. */
export function validateInspectTextInput(next: string): string | null {
  if (FORBIDDEN_TEXT_CHARS.test(next)) {
    return "Tecknen < > { } går inte att använda här.";
  }
  return null;
}

export function buildTextEditOps(
  target: TextEditTarget,
  nextText: string,
): QuickEditClientOp[] {
  const trimmed = nextText.trim();
  if (trimmed === target.find) return [];
  return [
    {
      kind: "replace_text",
      path: target.filePath,
      find: target.find,
      replace: trimmed,
      occurrence: target.occurrence,
    },
  ];
}

/** `null` = adressen går att spara. Annars en orsak i klarspråk. */
export function validateInspectImageInput(next: string, quote: string): string | null {
  const trimmed = next.trim();
  if (!trimmed) return "Bildadressen kan inte vara tom.";
  if (trimmed.includes(quote) || FORBIDDEN_TEXT_CHARS.test(trimmed)) {
    return "Bildadressen innehåller tecken som inte fungerar här.";
  }
  return null;
}

export function buildImageEditOps(
  target: ImageEditTarget,
  nextSrc: string,
): QuickEditClientOp[] {
  const trimmed = nextSrc.trim();
  if (!trimmed || trimmed === target.currentSrc) return [];
  return [
    {
      kind: "replace_text",
      path: target.filePath,
      find: target.find,
      replace: `src=${target.quote}${trimmed}${target.quote}`,
      occurrence: target.occurrence,
    },
  ];
}

export function buildDeleteElementOps(target: DeleteElementTarget): QuickEditClientOp[] {
  return [
    {
      kind: "delete_jsx_node",
      path: target.filePath,
      lineNumber: target.lineNumber,
      tagName: target.tagName,
    },
  ];
}

/**
 * Serverns avslagskoder översatta till klarspråk. `jsx_delete_unsafe` är den
 * viktiga: borttagningen utfördes INTE, så texten får inte antyda att något
 * gick sönder på riktigt.
 */
export function describeInspectQuickEditError(result: {
  error?: string;
  reason?: string;
}): string {
  const reason = result.reason || result.error;
  switch (reason) {
    case "jsx_delete_unsupported":
      return "Det här elementet går inte att ta bort härifrån.";
    case "jsx_delete_unsafe":
      return "Borttagningen hade gjort sidan trasig, så den utfördes inte.";
    case "no_match":
      return "Vi hittade inte texten i koden längre. Ladda om previewen och försök igen.";
    case "ambiguous_match":
      return "Samma text finns på flera ställen i filen — ändra den i kodvyn i stället.";
    case "no_change":
      return "Ingenting ändrades.";
    case "protected_path":
    case "unsafe_path":
      return "Den här filen går inte att ändra härifrån.";
    case "base_busy":
      return "Versionen kontrolleras just nu. Vänta en stund och försök igen.";
    case "lease_unavailable":
      return "Versionlåset kunde inte bevisas just nu. Vänta en stund och försök igen.";
    case "stale_base_version":
      return "En nyare version finns redan. Ladda om för att fortsätta från den senaste.";
    case "integrations_base":
      return "Den här versionen är byggd med integrationer och ändras via chatten i stället.";
    default:
      return result.error || "Ändringen kunde inte sparas.";
  }
}
