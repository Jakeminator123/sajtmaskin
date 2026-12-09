/**
 * Kodnavigering för Sajtagenten: `read_files`.
 *
 * Agenten ser alltid filmanifestet för den öppna builderchatten (namn, typ,
 * storlek) och ber sedan om de filer den behöver läsa innan den svarar.
 * Klienten hämtar innehållet från filer-API:t (ägarverifierat) och skickar
 * tillbaka det som en intern tur `[Filinnehåll] …`, så modellen kan svara
 * med faktisk kod framför sig i stället för att gissa.
 *
 * Ren modul: urval, budget och formatering är testbara utan nätverk. Reglerna:
 * högst {@link READ_FILES_MAX_PATHS} filer per runda, högst
 * {@link READ_FILES_MAX_ROUNDS} rundor per användarfråga, och en teckenbudget
 * som klipper stora filer i stället för att svälla prompten.
 *
 * H11: klippningen sker på hela rader. Filhuvudet säger vilka rader agenten
 * ser («rad a–b av N») och var nästa runda ska börja (`startLine`), så en stor
 * fil kan läsas klart över flera rundor. Begärda filer som inte rymdes i
 * rundan redovisas som ej lästa i stället för att tappas tyst.
 * `search_code` söker i samma ägarverifierade filer och ger `sökväg:rad`.
 *
 * Budgeten härleds från chat-transportens tak per meddelande
 * (`OPENCLAW_CHAT_MAX_CONTENT_CHARS`): klienten klipper varje meddelande där
 * och servern avvisar allt över. En tur som är större skulle klippas TYST, och
 * modellen få beskedet att den läst allt. Därför ligger hela turen — rubrik,
 * filhuvuden och innehåll — under taket, och det låses av ett test.
 */

import { isAgentLookupTurn } from "./agent-message-kind";
import { compactWebLookupTurn } from "./web-lookup";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "./message-validation";

export const READ_FILES_MAX_PATHS = 4;
export const READ_FILES_MAX_ROUNDS = 3;
/** Rubrik + filhuvuden + saknade-rad ryms i marginalen. */
const READ_FILES_TURN_OVERHEAD_CHARS = 800;
export const READ_FILES_MAX_TOTAL_CHARS =
  OPENCLAW_CHAT_MAX_CONTENT_CHARS - READ_FILES_TURN_OVERHEAD_CHARS;
export const READ_FILES_MAX_CHARS_PER_FILE = 6_000;

/** Prefix för den interna turen; `agent-message-kind.ts` visar den som statusrad. */
export const READ_FILES_TURN_PREFIX = "[Filinnehåll]";

export interface ReadableFile {
  name: string;
  content: string;
}

/** Radintervall i en fil, 1-baserat och inklusive. Saknas en gräns gäller filens början/slut. */
export interface ReadFileRange {
  startLine?: number;
  endLine?: number;
}

export interface ReadFileRequest extends ReadFileRange {
  path: string;
}

export interface SelectedFile {
  name: string;
  content: string;
  /** Innehållet slutar före det begärda intervallets slut (teckenbudgeten). */
  truncated: boolean;
  /** Första och sista raden i `content`, 1-baserade. */
  startLine?: number;
  endLine?: number;
  /** Filens radantal. */
  totalLines?: number;
  /** Sista raden i det begärda intervallet. */
  rangeEndLine?: number;
  /** Sista raden är längre än budgeten och visas bara delvis. */
  lineCut?: boolean;
}

export interface ReadFilesSelection {
  files: SelectedFile[];
  missing: string[];
  /** Begärda sökvägar som inte lästes i rundan (teckenbudgeten eller taket på antal filer). */
  skipped?: string[];
}

/** Samma normalisering som manifestet: inga inledande `./`, `/` eller backslash. */
export function normalizeReadPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");
}

/** Agentens radintervall per sökväg → begäran per fil (`read_files`-blockets form). */
export function readFileRequestsFor(action: {
  paths: readonly string[];
  ranges?: Readonly<Record<string, ReadFileRange>>;
}): Array<string | ReadFileRequest> {
  return action.paths.map((path) => {
    const range = action.ranges?.[path];
    return range ? { path, ...range } : path;
  });
}

/** Filens rader; en avslutande radbrytning ger ingen extra tom rad. */
function splitFileLines(content: string): string[] {
  const lines = content.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Ta hela rader från `start` (index) fram till `end` (exklusivt) inom
 * `budget` tecken. Ryms inte ens första raden tas inget (`next === start`),
 * så nästa runda börjar på samma rad och får se den hel. Bara när
 * `mayCutFirstLine` gäller (raden ensam är längre än taket per fil och kan
 * aldrig visas hel) visas början av den (`lineCut`), så en minifierad rad
 * inte låser läsningen.
 */
function takeLines(
  lines: readonly string[],
  start: number,
  end: number,
  budget: number,
  mayCutFirstLine: boolean,
): { text: string; next: number; lineCut: boolean } {
  let text = "";
  let index = start;
  while (index < end) {
    const piece = index > start ? `\n${lines[index]}` : lines[index];
    if (text.length + piece.length > budget) break;
    text += piece;
    index += 1;
  }
  if (index === start && start < end && budget > 0 && mayCutFirstLine) {
    return { text: lines[start].slice(0, budget), next: start + 1, lineCut: true };
  }
  return { text, next: index, lineCut: false };
}

function positiveLine(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.trunc(value) : undefined;
}

/**
 * Plocka ut de begärda filerna ur versionens fillista. Okända sökvägar
 * rapporteras som saknade (modellen ska inte få tro att de lästes). Budgeten
 * klipper på hela rader per fil och totalt; en klippt fil bär sitt radintervall
 * så turen kan säga var nästa runda börjar. Ryms inte filens första rad i det
 * som är kvar av rundan tas inget ur filen (huvudet pekar på samma rad) och
 * rundan slutar där. Sökvägar som inte ryms (taket på antal eller slut på
 * budget) hamnar i `skipped`.
 */
export function selectRequestedFiles(
  files: readonly ReadableFile[],
  requests: readonly (string | ReadFileRequest)[],
  limits: {
    maxPaths?: number;
    maxCharsPerFile?: number;
    maxTotalChars?: number;
  } = {},
): ReadFilesSelection {
  const maxPaths = limits.maxPaths ?? READ_FILES_MAX_PATHS;
  const maxCharsPerFile = limits.maxCharsPerFile ?? READ_FILES_MAX_CHARS_PER_FILE;
  const maxTotalChars = limits.maxTotalChars ?? READ_FILES_MAX_TOTAL_CHARS;
  /** En rad som ensam är längre än så här kan aldrig läsas hel i en runda. */
  const lineCap = Math.min(maxCharsPerFile, maxTotalChars);
  const byName = new Map(files.map((file) => [normalizeReadPath(file.name), file]));
  const seen = new Set<string>();
  const selected: SelectedFile[] = [];
  const missing: string[] = [];
  const skipped: string[] = [];
  let used = 0;
  let exhausted = false;

  for (const raw of requests) {
    const request: ReadFileRequest = typeof raw === "string" ? { path: raw } : raw;
    const path = normalizeReadPath(request.path);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    if (selected.length + missing.length >= maxPaths || exhausted || used >= maxTotalChars) {
      skipped.push(path);
      continue;
    }
    const file = byName.get(path);
    if (!file) {
      missing.push(path);
      continue;
    }
    const lines = splitFileLines(file.content);
    const totalLines = lines.length;
    const startLine = positiveLine(request.startLine) ?? 1;
    const requestedEnd = positiveLine(request.endLine);
    const rangeEndLine = Math.min(totalLines, Math.max(startLine, requestedEnd ?? totalLines));
    if (startLine > totalLines) {
      // Utanför filen: tomt innehåll, och huvudet säger hur lång filen är.
      selected.push({ name: path, content: "", truncated: false, startLine, endLine: totalLines, totalLines, rangeEndLine: totalLines });
      continue;
    }
    const budget = Math.min(maxCharsPerFile, maxTotalChars - used);
    // H18: en rad längre än taket klipps bara när hela taket är kvar av rundan.
    // Annars väntar den på nästa runda, där den visas så långt taket räcker,
    // i stället för att markören hoppar över resten av raden.
    const taken = takeLines(
      lines,
      startLine - 1,
      rangeEndLine,
      budget,
      lines[startLine - 1].length > lineCap && budget >= lineCap,
    );
    // Inget fick plats: huvudet säger «läs från startLine» och resten av rundan är slut.
    if (taken.next < startLine) exhausted = true;
    used += taken.text.length;
    selected.push({
      name: path,
      content: taken.text,
      truncated: taken.lineCut || taken.next < rangeEndLine,
      startLine,
      // Sista visade raden; `startLine - 1` när inget fick plats.
      endLine: taken.next,
      totalLines,
      rangeEndLine,
      lineCut: taken.lineCut,
    });
  }

  return { files: selected, missing, skipped };
}

const TURN_INTRO = `${READ_FILES_TURN_PREFIX} Här är innehållet i de filer du bad om; filhuvudet säger vilka rader du ser. Svara nu på användarens fråga med koden framför dig; citera sökvägar.`;
const PART_SEPARATOR = "\n\n";

interface FileWindow {
  name: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  rangeEndLine: number;
  truncated: boolean;
  lineCut: boolean;
}

function fileWindow(file: SelectedFile): FileWindow {
  const totalLines = file.totalLines ?? splitFileLines(file.content).length;
  const startLine = file.startLine ?? 1;
  const endLine = file.endLine ?? totalLines;
  return {
    name: file.name,
    startLine,
    endLine,
    totalLines,
    rangeEndLine: file.rangeEndLine ?? totalLines,
    truncated: file.truncated,
    lineCut: file.lineCut ?? false,
  };
}

/**
 * Filhuvudet. En hel fil får det korta huvudet; ett utsnitt säger vilka rader
 * det är och, om budgeten tog slut, var nästa runda ska börja.
 */
function fileHeader(view: FileWindow): string {
  const { name, startLine, endLine, totalLines, rangeEndLine } = view;
  if (startLine > totalLines) {
    return `--- ${name} (filen har bara ${totalLines} rader) ---\n`;
  }
  if (endLine < startLine) {
    return `--- ${name} (inget fick plats — läs från startLine ${startLine} i nästa runda) ---\n`;
  }
  if (startLine === 1 && endLine >= totalLines && !view.truncated) {
    return `--- ${name} ---\n`;
  }
  let note = `rad ${startLine}–${endLine} av ${totalLines}`;
  if (view.truncated) {
    note += ", klippt vid teckenbudgeten";
    if (view.lineCut) {
      note += ` mitt i rad ${endLine} (raden är längre än taket per fil; resten av rad ${endLine} visas inte)`;
    }
    if (endLine < rangeEndLine) note += ` — läs vidare med startLine ${endLine + 1}`;
  }
  return `--- ${name} (${note}) ---\n`;
}

/**
 * Längsta huvud filen kan få efter en extra klippning här: radnumren kan
 * bara bli mindre, så samma tal med alla markörer på är en övre gräns.
 */
function worstCaseHeaderLength(view: FileWindow): number {
  if (view.startLine > view.totalLines) return fileHeader(view).length;
  const partial = fileHeader({
    ...view,
    truncated: true,
    lineCut: true,
    rangeEndLine: Math.max(view.rangeEndLine, view.endLine + 1),
  }).length;
  const empty = fileHeader({ ...view, endLine: view.startLine - 1, truncated: true }).length;
  return Math.max(partial, empty);
}

/**
 * Klipp ett utsnitt ytterligare på hela rader så turen ryms under taket. Bara
 * en rad som ensam är längre än taket per fil (i urvalet redan klippt,
 * `lineCut`) får klippas mitt i, och bara när hela taket ryms (H18); annars
 * tas inget och huvudet pekar på samma rad, så nästa runda visar den så långt
 * taket räcker.
 */
function trimWindow(file: SelectedFile, view: FileWindow, budget: number): { content: string; view: FileWindow } {
  if (file.content.length <= budget) return { content: file.content, view };
  const lines = file.content.split("\n");
  const mayCutFirstLine =
    (view.lineCut || lines[0].length > READ_FILES_MAX_CHARS_PER_FILE) &&
    budget >= READ_FILES_MAX_CHARS_PER_FILE;
  const taken = takeLines(lines, 0, lines.length, budget, mayCutFirstLine);
  const lastTaken = taken.next >= lines.length;
  return {
    content: taken.text,
    view: {
      ...view,
      // Inget fick plats → endLine före startLine, och huvudet säger det.
      endLine: view.startLine + taken.next - 1,
      truncated: true,
      lineCut: taken.lineCut || (lastTaken && view.lineCut),
    },
  };
}

const MAX_LISTED_SKIPPED = 8;

function skippedLine(skipped: readonly string[]): string | null {
  if (skipped.length === 0) return null;
  const listed = skipped.slice(0, MAX_LISTED_SKIPPED).join(", ");
  const more = skipped.length > MAX_LISTED_SKIPPED ? ` och ${skipped.length - MAX_LISTED_SKIPPED} till` : "";
  return `Ej lästa i den här rundan (taket på ${READ_FILES_MAX_PATHS} filer eller teckenbudgeten): ${listed}${more}. ` +
    "Du har inte sett dem; be om dem i nästa runda om de behövs.";
}

/**
 * Den interna turen modellen får tillbaka. Får inte tolkas som armering/stopp.
 *
 * Taket gäller den FÄRDIGA turen, inte bara filinnehållet: rubriken,
 * filhuvudena (med sina sökvägar, som kan vara långa) och raderna om saknade
 * och ej lästa filer räknas av först, och innehållet får det som blir över.
 * Därför kan ingen kombination av namnlängder och klippningar trycka turen
 * över `OPENCLAW_CHAT_MAX_CONTENT_CHARS` — det låses av ett test.
 */
export function buildReadFilesTurn(selection: ReadFilesSelection): string {
  const notRead = skippedLine(selection.skipped ?? []);
  if (selection.files.length === 0) {
    return (
      `${READ_FILES_TURN_PREFIX} Ingen av de begärda filerna finns i versionen.` +
      (selection.missing.length > 0 ? ` Saknas: ${selection.missing.join(", ")}.` : "") +
      (notRead ? ` ${notRead}` : "") +
      " Svara utifrån manifestet och säg vad du inte kunde läsa."
    );
  }
  const missingLine =
    selection.missing.length > 0
      ? `Filer som inte finns i versionen: ${selection.missing.join(", ")}.`
      : null;
  const tailLines = [missingLine, notRead].filter((line): line is string => Boolean(line));

  // Fasta kostnader: intro, separatorer, varje filhuvud i sin längsta form
  // och raderna om saknade och ej lästa filer.
  const views = selection.files.map(fileWindow);
  let fixed = TURN_INTRO.length;
  for (const line of tailLines) fixed += PART_SEPARATOR.length + line.length;
  for (const view of views) fixed += PART_SEPARATOR.length + worstCaseHeaderLength(view);
  let remaining = Math.max(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS - fixed);

  const parts: string[] = [TURN_INTRO];
  selection.files.forEach((file, index) => {
    const trimmed = trimWindow(file, views[index], remaining);
    remaining -= trimmed.content.length;
    parts.push(`${fileHeader(trimmed.view)}${trimmed.content}`);
  });
  parts.push(...tailLines);
  return parts.join(PART_SEPARATOR);
}

/** Beskedet när agenten slagit i rundtaket för en och samma användarfråga. */
export function buildReadFilesLimitTurn(): string {
  return (
    `${READ_FILES_TURN_PREFIX} Gränsen på ${READ_FILES_MAX_ROUNDS} läsrundor per fråga är nådd.` +
    " Svara nu med det du redan har läst, och säg om något behöver läsas i en ny fråga."
  );
}

// ---------------------------------------------------------------------------
// H11: kodsökning (`search_code`)
//
// Söker i exakt de filer `read_files` får: klienten hämtar dem från samma
// ägarverifierade filer-API för samma version och filrevision, och funktionen
// här ser bara den listan. Ren text, skiftlägesokänsligt, inga reguljära
// uttryck. Svaret är en `[Filinnehåll]`-tur och delar rundtaket.
// ---------------------------------------------------------------------------

export const CODE_SEARCH_MAX_HITS = 20;
const CODE_SEARCH_EXCERPT_MAX_CHARS = 160;
const CODE_SEARCH_EXCERPT_LEAD_CHARS = 60;

export interface CodeSearchRequest {
  query: string;
  /** Filer eller mappar att söka i; tomt = hela versionen. */
  paths?: readonly string[];
}

export interface CodeSearchHit {
  path: string;
  line: number;
  excerpt: string;
}

export interface CodeSearchResult {
  query: string;
  scope: string[];
  filesSearched: number;
  totalHits: number;
  hits: CodeSearchHit[];
}

function inSearchScope(path: string, scope: readonly string[]): boolean {
  if (scope.length === 0) return true;
  return scope.some((entry) => path === entry || path.startsWith(entry.endsWith("/") ? entry : `${entry}/`));
}

function searchExcerpt(line: string, matchIndex: number): string {
  const indent = line.length - line.trimStart().length;
  const text = line.trim();
  if (text.length <= CODE_SEARCH_EXCERPT_MAX_CHARS) return text;
  const at = Math.max(0, matchIndex - indent);
  const start = Math.max(0, Math.min(at - CODE_SEARCH_EXCERPT_LEAD_CHARS, text.length - CODE_SEARCH_EXCERPT_MAX_CHARS));
  const end = start + CODE_SEARCH_EXCERPT_MAX_CHARS;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** Träffar per rad i versionens filer, i filernas ordning, högst `maxHits`. */
export function searchCodeInFiles(
  files: readonly ReadableFile[],
  request: CodeSearchRequest,
  maxHits: number = CODE_SEARCH_MAX_HITS,
): CodeSearchResult {
  const query = request.query.trim();
  const needle = query.toLowerCase();
  const scope = (request.paths ?? []).map(normalizeReadPath).filter(Boolean);
  const hits: CodeSearchHit[] = [];
  let totalHits = 0;
  let filesSearched = 0;
  for (const file of files) {
    const path = normalizeReadPath(file.name);
    if (!path || !inSearchScope(path, scope)) continue;
    filesSearched += 1;
    if (!needle) continue;
    splitFileLines(file.content).forEach((line, index) => {
      const at = line.toLowerCase().indexOf(needle);
      if (at < 0) return;
      totalHits += 1;
      if (hits.length < maxHits) hits.push({ path, line: index + 1, excerpt: searchExcerpt(line, at) });
    });
  }
  return { query, scope, filesSearched, totalHits, hits };
}

const CODE_SEARCH_HOWTO =
  "Varje rad är sökväg:rad: utdrag. Läs raderna runt en träff med read_files och startLine/endLine innan du citerar eller ändrar koden.";

/** Den interna turen med sökträffarna; ryms alltid under transportens tak. */
export function buildCodeSearchTurn(result: CodeSearchResult): string {
  const where = result.scope.length > 0 ? ` i ${result.scope.join(", ")}` : "";
  const head = `${READ_FILES_TURN_PREFIX} Kodsökning efter "${result.query}"${where} (${result.filesSearched} filer)`;
  if (result.totalHits === 0) {
    return `${head}: inga träffar. Pröva ett annat ord ur sidans text eller kod, eller läs filen med read_files.`
      .slice(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS);
  }
  const hitLines = result.hits.map((hit) => `${hit.path}:${hit.line}: ${hit.excerpt}`);
  const compose = (shown: number): string => {
    const summary = shown < result.totalHits
      ? `visar ${shown} av ${result.totalHits} träffar (smalna av med paths eller ett längre sökord)`
      : `${result.totalHits} ${result.totalHits === 1 ? "träff" : "träffar"}`;
    return [`${head}: ${summary}. ${CODE_SEARCH_HOWTO}`, ...hitLines.slice(0, shown)].join("\n");
  };
  let shown = hitLines.length;
  let turn = compose(shown);
  while (turn.length > OPENCLAW_CHAT_MAX_CONTENT_CHARS && shown > 0) {
    shown -= 1;
    turn = compose(shown);
  }
  return turn.slice(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS);
}

/** Filerna gick inte att hämta: säg det i stället för att påstå att inget hittades. */
export function buildCodeSearchUnavailableTurn(): string {
  return `${READ_FILES_TURN_PREFIX} Filerna gick inte att hämta just nu, så kodsökningen kunde inte köras.` +
    " Svara utifrån manifestet och säg att du inte kunde söka i koden.";
}

// ---------------------------------------------------------------------------
// H23: äldre läsrundor rensas ur det som skickas till modellen
//
// En `[Filinnehåll]`-tur kan vara nästan 8 000 tecken. Sparade läsrundor från
// tidigare frågor följde med i varje anrop och tog plats från själva samtalet.
// När historiken byggs för ett anrop ersätts de med en kort markering som
// säger vad som lästes; bara läsrundorna efter kundens senaste tur skickas i
// full längd. Kundens senaste tur är samma tur som modellvalet läser
// (`latestOpenClawCustomerTurn`): Alinas egna uppslag, `[Filinnehåll]` och
// `[Registerträffar]`, börjar ingen ny runda. Kundens och Alinas egna
// meddelanden rörs aldrig, och det som sparas i chatten är oförändrat.
// ---------------------------------------------------------------------------

/** Kortare läsresultat (gränsbesked, «ingen fil hittades») är redan korta och behålls. */
const READ_TURN_COMPACT_MIN_CHARS = 600;
const MAX_LISTED_READ_FILES = 8;
const FILE_HEADER_LINE = /^--- (.+?) ---$/gm;

function isReadFilesTurn(message: { role: string; content: string }): boolean {
  return message.role === "user" && message.content.trimStart().startsWith(READ_FILES_TURN_PREFIX);
}

/** Vad en läsrunda innehöll, i en rad: filerna med radintervall, eller sökfrasen. */
function describeReadTurn(content: string): string {
  const search = /^\[Filinnehåll\] (Kodsökning efter "[^"\n]*"[^:\n]*)/.exec(content.trimStart());
  if (search) return search[1].trim();
  const files: string[] = [];
  for (const match of content.matchAll(FILE_HEADER_LINE)) {
    const header = match[1];
    const range = /^(.+?) \((rad \d+–\d+ av \d+)/.exec(header);
    const name = range ? `${range[1]} (${range[2]})` : header.replace(/ \(.*\)$/, "");
    if (!files.includes(name)) files.push(name);
  }
  if (files.length === 0) return "filinnehåll";
  const listed = files.slice(0, MAX_LISTED_READ_FILES).join(", ");
  return files.length > MAX_LISTED_READ_FILES
    ? `${listed} och ${files.length - MAX_LISTED_READ_FILES} filer till`
    : listed;
}

const COMPACTED_READ_TURN_HEAD = `${READ_FILES_TURN_PREFIX} Läsrunda rensad ur samtalet för att spara plats.`;
const COMPACTED_WHERE_FULL_CODE = "Hela koden finns under [GENERERADE FILER] i byggkontexten.";
const COMPACTED_WHERE_READ_AGAIN = "Innehållet kan ha ändrats; läs filen igen med read_files om du behöver det.";

function compactedReadTurn(content: string, fullCodeAttached: boolean): string {
  const where = fullCodeAttached ? COMPACTED_WHERE_FULL_CODE : COMPACTED_WHERE_READ_AGAIN;
  return `${COMPACTED_READ_TURN_HEAD} Du läste: ${describeReadTurn(content)}. ${where}`;
}

/**
 * Historiken som skickas till modellen. Läsrundor före kundens senaste tur
 * blir en kort markering. En registersökning (`[Registerträffar]`) hör till
 * samma fråga som läsrundan före den, så filerna Alina läste för frågan finns
 * kvar när hon svarar. Med `fullCodeAttached` (hela koden i byggkontexten)
 * gäller det även den pågående rundan, så samma kod inte skickas två gånger.
 * Klienten rensar först och servern sedan: en markering som redan är rensad
 * känns igen och behåller sin fillista, också när långa sökvägar gör den
 * längre än gränsen för rensning. Bara slutmeningen byts när hela koden
 * följer med.
 * Med `maxMessages` släpps de rensade markeringarna, äldst först, innan
 * klienten klipper till de senaste meddelandena, så att kundens och Alinas
 * meddelanden får platserna.
 */
export function compactOpenClawReadHistory<T extends { role: string; content: string }>(
  messages: readonly T[],
  options: { fullCodeAttached?: boolean; maxMessages?: number } = {},
): T[] {
  let currentRoundStart = messages.length;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "user" && message.content.trim() && !isAgentLookupTurn(message.content)) {
      currentRoundStart = index + 1;
      break;
    }
  }
  const stale = new Set<number>();
  const compacted = messages.map((message, index) => {
    if (!isReadFilesTurn(message)) {
      // Webbsökningar och sidläsningar (B1) följer bara med sin egen fråga.
      const web = index < currentRoundStart && message.role === "user" ? compactWebLookupTurn(message.content) : null;
      if (!web) return message;
      stale.add(index);
      return { ...message, content: web };
    }
    const isStale = index < currentRoundStart || options.fullCodeAttached === true;
    if (!isStale) return message;
    if (index < currentRoundStart) stale.add(index);
    const fullCodeAttached = options.fullCodeAttached === true;
    if (message.content.trimStart().startsWith(COMPACTED_READ_TURN_HEAD)) {
      if (!fullCodeAttached || !message.content.includes(COMPACTED_WHERE_READ_AGAIN)) return message;
      return { ...message, content: message.content.replace(COMPACTED_WHERE_READ_AGAIN, COMPACTED_WHERE_FULL_CODE) };
    }
    if (message.content.length < READ_TURN_COMPACT_MIN_CHARS) return message;
    return { ...message, content: compactedReadTurn(message.content, fullCodeAttached) };
  });

  const maxMessages = options.maxMessages;
  if (maxMessages === undefined) return compacted;
  let overflow = compacted.filter((message) => message.content.trim()).length - maxMessages;
  if (overflow <= 0) return compacted;
  return compacted.filter((message, index) => {
    if (overflow > 0 && stale.has(index)) {
      overflow -= 1;
      return false;
    }
    return true;
  });
}
