import type { JsxElementRegistryItem } from "@/lib/builder/jsx-element-registry";
import type { FileNode } from "@/lib/builder/types";

/**
 * Ritar ett element i källan ETT element i sidan, eller flera?
 *
 * Elementmenyns skrivande åtgärder ändrar källelementet. Ligger det i en lista
 * (`items.map(…)`) eller i en komponent som används på flera ställen, ändras
 * alla element som ritas från det (staging 2026-12-11: «Er del:» ändrades i
 * alla fem stegen, och alla nio sidfotslänkar försvann när en togs bort).
 *
 * Två oberoende belägg:
 * - källan (`sourceRepetitionAt`): en läsning av filerna som hittar
 *   upprepningar (`.map`, `.flatMap`, `.forEach`, `.reduce`, `Array.from`,
 *   `for`, `while`) och följer komponenten till varje ställe där den används;
 * - sidan (`readPageTwins`): bryggan räknar element med samma tagg, samma
 *   klasser och samma kedja av föräldrataggar som det klickade.
 *
 * En skrivande åtgärd gissar aldrig: det som inte går att läsa säkert är
 * okänt, och elementmenyn nekar då.
 */

export type SourceFile = { path: string; content?: string };

/** Filerna i ett filträd (mapparna plattas ut). */
export function flattenSourceFiles(nodes: ReadonlyArray<FileNode>): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (items: ReadonlyArray<FileNode>) => {
    for (const item of items) {
      if (item.type === "file") out.push({ path: item.path, content: item.content });
      else if (item.children?.length) walk(item.children);
    }
  };
  walk(nodes);
  return out;
}

/** Varför ett element ritas flera gånger. */
export type RepetitionReason = "list" | "component" | "page";

export type SourceRepetition =
  | { kind: "single" }
  | { kind: "several"; reason: RepetitionReason }
  | { kind: "unknown" };

/** Bryggans räkning i sidan: element nummer `index` (från 1) av `count` likadana. */
export type PageTwins = { count: number; index: number };

export type RepetitionVerdict =
  | { kind: "one" }
  | { kind: "several"; reason: RepetitionReason; count: number | null; index: number | null }
  | { kind: "unknown"; count: number | null; index: number | null };

const REPEAT_METHODS = new Set(["map", "flatMap", "forEach", "reduce", "reduceRight"]);
const WRAPPERS = new Set(["memo", "forwardRef"]);
const DECLARATION_KEYWORDS = new Set(["const", "let", "var"]);
const KEYWORDS = new Set([
  "const", "let", "var", "function", "class", "import", "export", "if", "for", "while", "do",
  "switch", "try", "catch", "finally", "return", "typeof", "case", "else", "in", "of", "new",
  "delete", "void", "throw", "yield", "await", "instanceof", "default", "extends", "async",
  "interface", "enum", "break", "continue",
]);
/** Ord efter vilka ett uttryck börjar: `<` är JSX och `/` ett reguljärt uttryck. */
const EXPRESSION_KEYWORDS = new Set([
  "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield",
  "await", "instanceof", "default", "extends", "export",
]);
/** En ny sats på ny rad avslutar en pilfunktion utan klamrar. */
const STATEMENT_KEYWORDS = new Set([
  "const", "let", "var", "function", "export", "import", "return", "if", "for", "while", "class",
  "interface", "switch", "try", "do",
]);
/** Tecken som får stå i en returtyp mellan `)` och `=>`. */
const RETURN_TYPE_TOKENS = new Set([".", "<", ">", "[", "]", "|", "&", ",", "{", "}", "?"]);

const OPERATOR_RE = /=>|===|!==|==|!=|<=|>=|&&=|\|\|=|\?\?=|&&|\|\||\?\?|\?\.(?!\d)|\.\.\.|\*\*=?|\+\+|--|[-+*%&|^]=/y;
const IDENT_RE = /[A-Za-z_$À-￿][\w$À-￿]*/y;
const NUMBER_RE = /[0-9.][\w.]*/y;
const JSX_NAME_RE = /[A-Za-z_$][\w$.:-]*/y;
const JSX_CLOSE_RE = /<\/\s*([A-Za-z_$][\w$.:-]*)?\s*>/y;

function stickyMatch(re: RegExp, content: string, at: number): string | null {
  re.lastIndex = at;
  return re.exec(content)?.[0] ?? null;
}

type Token = {
  type: "id" | "kw" | "num" | "str" | "re" | "jsx" | "p";
  value: string;
  index: number;
  depth: number;
  /** Radbrytning mellan förra token och den här. */
  newline: boolean;
};

type FunctionRecord = {
  start: number;
  end: number;
  name: string | null;
  isDefault: boolean;
  exported: boolean;
  /** Deklarerad direkt i modulen (inte inuti en annan funktion). */
  topLevel: boolean;
  /** Deklarerad med namn, argument till en upprepning eller ett annat anrop, i JSX, eller annat. */
  context: "named" | "repeat" | "call" | "jsx" | "other";
};

type PendingFunction = { fn: FunctionRecord; depth: number; stage: "params" | "body" };

type CodeFrame = {
  kind: "code";
  close: string;
  open: number;
  callee?: string;
  calleePos?: number;
  repeat?: boolean;
  fnParams?: PendingFunction;
  fnBody?: FunctionRecord;
  loopHead?: boolean;
  loopBody?: boolean;
  jsx?: boolean;
};
type Frame =
  | CodeFrame
  | { kind: "template"; open: number }
  | { kind: "jsxTag"; name: string; open: number }
  | { kind: "jsxChildren"; name: string; open: number };

type Region = { start: number; end: number };

type ImportRecord = {
  spec: string;
  defaultLocal: string | null;
  namespaceLocal: string | null;
  named: Array<{ imported: string; local: string }>;
};

type Reference = { name: string; index: number; kind: "jsx" | "call" | "ref" };

export type FileStructure = {
  /** Argumenten till `.map(…)` m.fl. och kroppen i `for`/`while`. */
  repeatRegions: Region[];
  functions: FunctionRecord[];
  /** Index för `<` i varje JSX-starttagg som läsningen såg. */
  jsxOpenings: Set<number>;
  references: Reference[];
  imports: ImportRecord[];
  /** Specifikationer i `export … from "…"` och `import("…")`. */
  indirectImports: string[];
  defaultExportName: string | null;
  /** Exporterat namn → lokalt namn. */
  exportNames: Map<string, string>;
};

class ScanError extends Error {}

/**
 * Läser en fil. `null` när läsningen inte går ihop (obalanserade klamrar, en
 * sluttagg som inte stämmer, en sträng som inte stängs): då vet vi inte var
 * elementen står, och svaret blir okänt. `jsx: false` för `.ts`-filer, där
 * `<` aldrig är JSX.
 */
export function scanJsxStructure(content: string, options: { jsx?: boolean } = {}): FileStructure | null {
  try {
    return new Scanner(content, options.jsx ?? true).run();
  } catch (error) {
    if (error instanceof ScanError) return null;
    throw error;
  }
}

class Scanner {
  private readonly content: string;
  private readonly jsx: boolean;
  private readonly n: number;
  private readonly tokens: Token[] = [];
  private readonly stack: Frame[] = [{ kind: "code", close: "", open: -1 }];
  private readonly repeatRegions: Region[] = [];
  private readonly functions: FunctionRecord[] = [];
  private readonly jsxOpenings = new Set<number>();
  private readonly jsxTags: Reference[] = [];
  private readonly arrowBodies: Array<{ fn: FunctionRecord; depth: number }> = [];
  private readonly loopStatements: Array<{ start: number; depth: number }> = [];
  private pendingFn: PendingFunction | null = null;
  private pendingArrowBlock: FunctionRecord | null = null;
  private loopBodyPending: { depth: number; at: number } | null = null;
  private newline = false;
  private i = 0;

  constructor(content: string, jsx: boolean) {
    this.content = content;
    this.jsx = jsx;
    this.n = content.length;
  }

  private fail(): never {
    throw new ScanError();
  }

  private top(): Frame {
    return this.stack[this.stack.length - 1]!;
  }

  private depth(): number {
    return this.stack.length;
  }

  private last(): Token | undefined {
    return this.tokens[this.tokens.length - 1];
  }

  private push(type: Token["type"], value: string, index: number): Token {
    const token: Token = { type, value, index, depth: this.depth(), newline: this.newline };
    this.newline = false;
    const loop = this.loopBodyPending;
    if (loop && token.depth === loop.depth && !(type === "p" && value === "{")) {
      // `for (…) sats;` utan klamrar: upprepningen räcker till satsens slut.
      this.loopStatements.push({ start: loop.at, depth: token.depth });
      this.loopBodyPending = null;
    }
    if (type === "kw" && token.newline && STATEMENT_KEYWORDS.has(value)) this.endBodies(token.depth, index, true);
    if (type === "p" && (value === "," || value === ";")) this.endBodies(token.depth, index, true);
    const pending = this.pendingFn;
    if (pending && pending.stage === "body" && pending.depth === token.depth && type === "p" &&
      (value === ";" || value === "," || value === "=>")) {
      this.pendingFn = null;
    }
    this.tokens.push(token);
    return token;
  }

  /** Avslutar pilkroppar och loopsatser på `level` (`sameLevel`) eller djupare. */
  private endBodies(level: number, index: number, sameLevel: boolean) {
    for (let k = this.arrowBodies.length - 1; k >= 0; k -= 1) {
      const body = this.arrowBodies[k]!;
      if (sameLevel ? body.depth >= level : body.depth > level) {
        body.fn.end = index;
        this.functions.push(body.fn);
        this.arrowBodies.splice(k, 1);
      }
    }
    for (let k = this.loopStatements.length - 1; k >= 0; k -= 1) {
      const loop = this.loopStatements[k]!;
      if (sameLevel ? loop.depth >= level : loop.depth > level) {
        this.repeatRegions.push({ start: loop.start, end: index });
        this.loopStatements.splice(k, 1);
      }
    }
  }

  /** Får ett uttryck börja här (`<` som JSX, `/` som reguljärt uttryck)? */
  private expressionMayStart(): boolean {
    const prev = this.last();
    if (!prev) return true;
    if (prev.type === "kw") return EXPRESSION_KEYWORDS.has(prev.value) || !["this", "super"].includes(prev.value);
    if (prev.type !== "p") return false;
    return prev.value !== ")" && prev.value !== "]";
  }

  private nextSignificant(from: number): number {
    const { content, n } = this;
    let k = from;
    while (k < n) {
      const c = content[k]!;
      if (/\s/.test(c)) {
        k += 1;
      } else if (c === "/" && content[k + 1] === "/") {
        const end = content.indexOf("\n", k);
        k = end === -1 ? n : end;
      } else if (c === "/" && content[k + 1] === "*") {
        const end = content.indexOf("*/", k + 2);
        k = end === -1 ? n : end + 2;
      } else {
        return k;
      }
    }
    return n;
  }

  private newFunction(start: number): FunctionRecord {
    return { start, end: this.n, name: null, isDefault: false, exported: false, topLevel: false, context: "other" };
  }

  /** Namn och sammanhang för en funktion vars första token har position `startPos`. */
  private describeFunction(fn: FunctionRecord, startPos: number) {
    const frame = this.top();
    if (frame.kind === "code" && frame.close === ")" && frame.repeat) {
      fn.context = "repeat";
      return;
    }
    if (frame.kind === "code" && frame.close === ")" && frame.callee && frame.calleePos !== undefined) {
      if (!WRAPPERS.has(frame.callee)) {
        fn.context = "call";
        return;
      }
      // `const Namn = memo((…) => …)` och `React.forwardRef(…)`.
      let calleeStart = frame.calleePos;
      if (this.tokens[calleeStart - 1]?.value === "." && this.tokens[calleeStart - 2]?.type === "id") calleeStart -= 2;
      if (this.nameFromDeclaration(fn, calleeStart)) return;
      this.markDefaultExport(fn, calleeStart);
      if (fn.context !== "named") fn.context = "call";
      return;
    }
    if (frame.kind === "code" && frame.jsx) {
      fn.context = "jsx";
      return;
    }
    if (this.tokens[startPos - 1]?.value === "=") {
      this.nameFromDeclaration(fn, startPos);
      return;
    }
    this.markDefaultExport(fn, startPos);
  }

  /** `export default` direkt före position `startPos`. */
  private markDefaultExport(fn: FunctionRecord, startPos: number) {
    const before = this.tokens[startPos - 1];
    if (before?.value !== "default" || this.tokens[startPos - 2]?.value !== "export") return;
    fn.name = "default";
    fn.isDefault = true;
    fn.exported = true;
    fn.topLevel = before.depth === 1;
    fn.context = "named";
  }

  /** `const NAMN = …` före position `startPos`: funktionen heter NAMN. */
  private nameFromDeclaration(fn: FunctionRecord, startPos: number): boolean {
    const equals = this.tokens[startPos - 1];
    if (!equals || equals.value !== "=" || equals.type !== "p") return false;
    const level = equals.depth;
    for (let k = startPos - 2, steps = 0; k >= 0 && steps < 60; k -= 1, steps += 1) {
      const token = this.tokens[k]!;
      if (token.depth < level) return false;
      if (token.depth > level) continue;
      if (token.type === "kw" && DECLARATION_KEYWORDS.has(token.value)) {
        const nameToken = this.tokens[k + 1];
        if (nameToken?.type !== "id") return false;
        fn.name = nameToken.value;
        fn.exported = this.tokens[k - 1]?.value === "export";
        fn.topLevel = token.depth === 1;
        fn.context = "named";
        return true;
      }
      if (token.type === "kw" || token.value === ";" || token.value === "," || token.value === "=") return false;
    }
    return false;
  }

  private pushCode(close: string, index: number): CodeFrame {
    const frame: CodeFrame = { kind: "code", close, open: index };
    this.stack.push(frame);
    return frame;
  }

  private popCode(index: number): CodeFrame {
    const frame = this.stack.pop();
    if (!frame || frame.kind !== "code" || this.stack.length === 0) this.fail();
    const code = frame as CodeFrame;
    // Pilkroppar och loopsatser inuti ramen slutar här.
    this.endBodies(this.stack.length, index, false);
    if (code.repeat || code.loopBody) this.repeatRegions.push({ start: code.open, end: index + 1 });
    if (code.fnParams) code.fnParams.stage = "body";
    if (code.fnBody) {
      code.fnBody.end = index + 1;
      this.functions.push(code.fnBody);
    }
    return code;
  }

  private readJsxTagStart(index: number): number {
    const name = stickyMatch(JSX_NAME_RE, this.content, index + 1) ?? "";
    this.jsxOpenings.add(index);
    if (name) this.jsxTags.push({ name, index, kind: "jsx" });
    this.stack.push({ kind: "jsxTag", name, open: index });
    return index + 1 + name.length;
  }

  /** Ett helt JSX-element är klart: i kod räknas det som ett värde. */
  private jsxElementDone(index: number) {
    if (this.top().kind === "code") this.push("jsx", "", index);
  }

  run(): FileStructure {
    const { content, n } = this;
    while (this.i < n) {
      const frame = this.top();
      if (frame.kind === "template") this.stepTemplate();
      else if (frame.kind === "jsxTag") this.stepJsxTag(frame);
      else if (frame.kind === "jsxChildren") this.stepJsxChildren(frame);
      else this.stepCode(frame, content[this.i]!);
    }
    if (this.stack.length !== 1) this.fail();
    this.endBodies(1, n, true);
    return {
      repeatRegions: this.repeatRegions,
      functions: this.functions,
      jsxOpenings: this.jsxOpenings,
      references: [...this.jsxTags, ...readReferences(this.tokens)],
      ...readModuleBindings(this.tokens),
    };
  }

  private stepTemplate() {
    const { content } = this;
    const c = content[this.i]!;
    if (c === "\\") {
      this.i += 2;
    } else if (c === "`") {
      this.stack.pop();
      this.i += 1;
      if (this.top().kind === "code") this.push("str", "`", this.i - 1);
    } else if (c === "$" && content[this.i + 1] === "{") {
      this.push("p", "${", this.i);
      this.pushCode("}", this.i + 1);
      this.i += 2;
    } else {
      this.i += 1;
    }
  }

  private stepJsxTag(frame: { name: string }) {
    const { content } = this;
    const c = content[this.i]!;
    if (c === "\"" || c === "'") {
      const end = content.indexOf(c, this.i + 1);
      if (end === -1) this.fail();
      this.i = end + 1;
    } else if (c === "{") {
      this.push("p", "{", this.i);
      this.pushCode("}", this.i).jsx = true;
      this.i += 1;
    } else if (c === "/" && content[this.i + 1] === ">") {
      this.stack.pop();
      this.i += 2;
      this.jsxElementDone(this.i - 1);
    } else if (c === ">") {
      this.stack.pop();
      this.stack.push({ kind: "jsxChildren", name: frame.name, open: this.i });
      this.i += 1;
    } else if (c === "<") {
      this.fail();
    } else {
      this.i += 1;
    }
  }

  private stepJsxChildren(frame: { name: string }) {
    const { content } = this;
    const c = content[this.i]!;
    if (c === "{") {
      this.push("p", "{", this.i);
      this.pushCode("}", this.i).jsx = true;
      this.i += 1;
    } else if (c === "<" && content[this.i + 1] === "/") {
      JSX_CLOSE_RE.lastIndex = this.i;
      const close = JSX_CLOSE_RE.exec(content);
      if (!close || (close[1] ?? "") !== frame.name) this.fail();
      this.stack.pop();
      this.i += close![0].length;
      this.jsxElementDone(this.i - 1);
    } else if (c === "<") {
      if (!/[A-Za-z_$>]/.test(content[this.i + 1] ?? "")) this.fail();
      this.i = this.readJsxTagStart(this.i);
    } else {
      this.i += 1;
    }
  }

  private stepCode(frame: CodeFrame, c: string) {
    const { content, n } = this;
    const i = this.i;
    if (c === "\n") {
      this.newline = true;
      this.i += 1;
      return;
    }
    if (/\s/.test(c)) {
      this.i += 1;
      return;
    }
    if (c === "/" && content[i + 1] === "/") {
      const end = content.indexOf("\n", i);
      this.i = end === -1 ? n : end;
      return;
    }
    if (c === "/" && content[i + 1] === "*") {
      const end = content.indexOf("*/", i + 2);
      if (end === -1) this.fail();
      if (content.slice(i, end).includes("\n")) this.newline = true;
      this.i = end + 2;
      return;
    }
    if (c === "\"" || c === "'") {
      let k = i + 1;
      while (k < n && content[k] !== c) {
        if (content[k] === "\\") k += 1;
        else if (content[k] === "\n") this.fail();
        k += 1;
      }
      if (k >= n) this.fail();
      this.push("str", content.slice(i + 1, k), i);
      this.i = k + 1;
      return;
    }
    if (c === "`") {
      this.stack.push({ kind: "template", open: i });
      this.i += 1;
      return;
    }
    if (c === "/" && content[i + 1] !== "=" && this.expressionMayStart()) {
      this.readRegex(i);
      return;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(content[i + 1] ?? ""))) {
      const number = stickyMatch(NUMBER_RE, content, i)!;
      this.push("num", number, i);
      this.i += number.length;
      return;
    }
    const word = stickyMatch(IDENT_RE, content, i);
    if (word) {
      this.readWord(word, i);
      return;
    }
    const operator = stickyMatch(OPERATOR_RE, content, i);
    if (operator === "=>") {
      this.readArrow(i);
      return;
    }
    if (operator) {
      this.push("p", operator === "?." ? "." : operator, i);
      this.i += operator.length;
      return;
    }
    if (c === "<" && this.jsx && this.expressionMayStart() && /[A-Za-z_$>]/.test(content[i + 1] ?? "")) {
      this.i = this.readJsxTagStart(i);
      return;
    }
    if (c === "(" || c === "[" || c === "{") {
      this.openBracket(c, i);
      return;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (frame.close !== c) this.fail();
      const code = this.popCode(i);
      this.push("p", c, i);
      if (code.loopHead) this.loopBodyPending = { depth: this.depth(), at: i + 1 };
      this.i += 1;
      return;
    }
    this.push("p", c, i);
    this.i += 1;
  }

  private readRegex(start: number) {
    const { content, n } = this;
    let k = start + 1;
    let inClass = false;
    while (k < n) {
      const r = content[k]!;
      if (r === "\n") this.fail();
      if (r === "\\") k += 1;
      else if (r === "[") inClass = true;
      else if (r === "]") inClass = false;
      else if (r === "/" && !inClass) break;
      k += 1;
    }
    if (k >= n) this.fail();
    k += 1;
    while (k < n && /[a-z]/i.test(content[k]!)) k += 1;
    this.push("re", content.slice(start, k), start);
    this.i = k;
  }

  private readWord(word: string, index: number) {
    const prev = this.last();
    const member = prev?.type === "p" && prev.value === ".";
    const isKeyword = !member && KEYWORDS.has(word);
    this.push(isKeyword ? "kw" : "id", word, index);
    this.i = index + word.length;
    if (isKeyword && word === "function") {
      const asyncBefore = prev?.type === "kw" && prev.value === "async";
      const startPos = this.tokens.length - (asyncBefore ? 2 : 1);
      const fn = this.newFunction(this.tokens[startPos]!.index);
      this.describeFunction(fn, startPos);
      if (fn.context === "other") {
        // `function Namn()` som sats; namnet kommer härnäst.
        fn.topLevel = this.depth() === 1;
        fn.exported = this.tokens[startPos - 1]?.value === "export";
      }
      this.pendingFn = { fn, depth: this.depth(), stage: "params" };
      return;
    }
    const pending = this.pendingFn;
    if (!isKeyword && pending && pending.stage === "params" && pending.fn.start <= index && prev &&
      ((prev.type === "kw" && prev.value === "function") || prev.value === "*")) {
      // En deklaration bär sitt namn; ett funktionsuttryck behåller sitt sammanhang.
      if (pending.fn.context === "other" || pending.fn.isDefault) {
        pending.fn.name = word;
        pending.fn.context = "named";
      }
      return;
    }
    if (isKeyword && word === "do" && this.content[this.nextSignificant(this.i)] === "{") {
      this.loopBodyPending = { depth: this.depth(), at: this.i };
    }
  }

  private readArrow(index: number) {
    const tokens = this.tokens;
    const prev = this.last();
    let startPos = -1;
    if (prev?.type === "p" && prev.value === ")") {
      startPos = findOpenPos(tokens, tokens.length - 1);
    } else if (prev) {
      // `(…): Typ =>`: leta upp parentesen före returtypen.
      for (let k = tokens.length - 1, steps = 0; k >= 0 && steps < 40; k -= 1, steps += 1) {
        const token = tokens[k]!;
        if (token.depth < prev.depth) break;
        if (token.depth > prev.depth) continue;
        if (token.value === ":" && tokens[k - 1]?.value === ")") {
          startPos = findOpenPos(tokens, k - 1);
          break;
        }
        // `void` och strängtyper står också i returtyper; en returtyp börjar
        // inte på en tidigare rad.
        const typeWord = token.type === "id" || token.type === "str" ||
          (token.type === "kw" && (token.value === "void" || token.value === "typeof"));
        if (!typeWord && !RETURN_TYPE_TOKENS.has(token.value)) break;
        if (token.newline) break;
      }
      if (startPos < 0 && prev.type === "id") startPos = tokens.length - 1;
    }
    if (startPos < 0) this.fail();
    if (tokens[startPos - 1]?.type === "kw" && tokens[startPos - 1]?.value === "async") startPos -= 1;
    const fn = this.newFunction(tokens[startPos]!.index);
    this.describeFunction(fn, startPos);
    this.push("p", "=>", index);
    this.i = index + 2;
    if (this.content[this.nextSignificant(this.i)] === "{") this.pendingArrowBlock = fn;
    else this.arrowBodies.push({ fn, depth: this.depth() });
  }

  private openBracket(c: string, index: number) {
    const prev = this.last();
    const prev2 = this.tokens[this.tokens.length - 2];
    const prev3 = this.tokens[this.tokens.length - 3];
    const token = this.push("p", c, index);
    const frame = this.pushCode(c === "(" ? ")" : c === "[" ? "]" : "}", index);
    if (c === "(") {
      if (prev?.type === "id") {
        frame.callee = prev.value;
        frame.calleePos = this.tokens.length - 2;
        if (prev2?.value === "." && REPEAT_METHODS.has(prev.value)) frame.repeat = true;
        if (prev.value === "from" && prev2?.value === "." && prev3?.value === "Array") frame.repeat = true;
      }
      if (prev?.type === "kw" && (prev.value === "for" || prev.value === "while")) frame.loopHead = true;
      const pending = this.pendingFn;
      if (pending && pending.stage === "params" && pending.depth === token.depth) frame.fnParams = pending;
    } else if (c === "{") {
      const pending = this.pendingFn;
      if (this.pendingArrowBlock) {
        frame.fnBody = this.pendingArrowBlock;
        this.pendingArrowBlock = null;
      } else if (pending && pending.stage === "body" && pending.depth === token.depth) {
        frame.fnBody = pending.fn;
        this.pendingFn = null;
      } else if (this.loopBodyPending && this.loopBodyPending.depth === token.depth) {
        frame.loopBody = true;
        this.loopBodyPending = null;
      }
    }
    this.i = index + 1;
  }
}

/** Tokenpositionen för parentesen som `closePos` stänger. */
function findOpenPos(tokens: Token[], closePos: number): number {
  const close = tokens[closePos]!;
  for (let k = closePos - 1; k >= 0; k -= 1) {
    const token = tokens[k]!;
    if (token.depth === close.depth && token.type === "p" && token.value === "(") return k;
  }
  return -1;
}

const DECLARING_KEYWORDS = new Set(["const", "let", "var", "function", "class", "interface", "enum"]);

/**
 * Identifierare som används som värde: anrop eller referens. Inte medlemmar
 * (`a.namn`), egenskaper på namnet (`Namn.displayName`), nycklar,
 * deklarationer, importer eller exporter.
 */
function readReferences(tokens: Token[]): Reference[] {
  const out: Reference[] = [];
  let skipUntil = -1;
  let exportBlock = false;
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k]!;
    if (token.type === "kw" && token.value === "import" && tokens[k + 1]?.value !== "(") {
      let j = k + 1;
      while (j < tokens.length && tokens[j]!.type !== "str") j += 1;
      skipUntil = j;
    }
    if (token.type === "kw" && token.value === "export" && tokens[k + 1]?.value === "{") exportBlock = true;
    if (exportBlock && token.value === "}") exportBlock = false;
    if (k <= skipUntil || exportBlock || token.type !== "id") continue;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (prev?.value === "." || prev?.value === "typeof" || next?.value === ".") continue;
    if (prev?.type === "kw" && DECLARING_KEYWORDS.has(prev.value)) continue;
    if (prev?.value === "default" && tokens[k - 2]?.value === "export") continue;
    if (next?.value === ":" && (prev?.value === "{" || prev?.value === ",")) continue;
    if (prev?.value === "*" && tokens[k - 2]?.value === "function") continue;
    out.push({ name: token.value, index: token.index, kind: next?.value === "(" ? "call" : "ref" });
  }
  return out;
}

function readModuleBindings(tokens: Token[]) {
  const imports: ImportRecord[] = [];
  const indirectImports: string[] = [];
  const exportNames = new Map<string, string>();
  let defaultExportName: string | null = null;
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k]!;
    if (token.type !== "kw") continue;
    if (token.value === "import" && tokens[k + 1]?.value === "(") {
      const spec = tokens[k + 2];
      if (spec?.type === "str") indirectImports.push(spec.value);
      continue;
    }
    if (token.depth !== 1) continue;
    if (token.value === "import") {
      let j = k + 1;
      while (j < tokens.length && tokens[j]!.type !== "str") j += 1;
      const spec = tokens[j]?.value;
      const clause = tokens.slice(k + 1, j);
      if (!spec || (clause[0]?.type === "id" && clause[0].value === "type")) continue;
      imports.push(readImportClause(spec, clause));
      continue;
    }
    if (token.value !== "export") continue;
    const next = tokens[k + 1];
    if (next?.value === "default") {
      const value = tokens[k + 2];
      const after = tokens[k + 3];
      if (value?.type === "id" && (!after || after.value === ";" || after.newline)) defaultExportName = value.value;
      // `export default memo(Namn)`.
      if (value?.type === "id" && WRAPPERS.has(value.value) && after?.value === "(" &&
        tokens[k + 4]?.type === "id" && tokens[k + 5]?.value === ")") {
        defaultExportName = tokens[k + 4]!.value;
      }
      continue;
    }
    if (next?.value === "*") {
      const from = tokens.slice(k + 1, k + 8).find((part) => part.type === "str");
      if (from) indirectImports.push(from.value);
      continue;
    }
    if (next?.value !== "{") continue;
    let j = k + 2;
    const pairs: Array<[string, string]> = [];
    while (j < tokens.length && tokens[j]!.value !== "}") {
      const part = tokens[j]!;
      if ((part.type === "id" || part.type === "kw") && part.value !== "type") {
        if (tokens[j + 1]?.value === "as" && tokens[j + 2]) {
          pairs.push([tokens[j + 2]!.value, part.value]);
          j += 3;
          continue;
        }
        pairs.push([part.value, part.value]);
      }
      j += 1;
    }
    const from = tokens[j + 1]?.value === "from" ? tokens[j + 2] : undefined;
    if (from?.type === "str") {
      indirectImports.push(from.value);
      continue;
    }
    for (const [exported, local] of pairs) {
      if (exported === "default") defaultExportName = local;
      else exportNames.set(exported, local);
    }
  }
  return { imports, indirectImports, exportNames, defaultExportName };
}

function readImportClause(spec: string, clause: Token[]): ImportRecord {
  const record: ImportRecord = { spec, defaultLocal: null, namespaceLocal: null, named: [] };
  let inBraces = false;
  for (let c = 0; c < clause.length; c += 1) {
    const part = clause[c]!;
    if (part.value === "{") {
      inBraces = true;
    } else if (part.value === "}") {
      inBraces = false;
    } else if (!inBraces && part.value === "*" && clause[c + 2]?.type === "id") {
      record.namespaceLocal = clause[c + 2]!.value;
      c += 2;
    } else if (!inBraces && part.type === "id" && part.value !== "from" && !record.defaultLocal) {
      record.defaultLocal = part.value;
    } else if (inBraces && (part.type === "id" || part.type === "kw") && part.value !== "type") {
      if (clause[c + 1]?.value === "as" && clause[c + 2]) {
        record.named.push({ imported: part.value, local: clause[c + 2]!.value });
        c += 2;
      } else {
        record.named.push({ imported: part.value, local: part.value });
      }
    }
  }
  return record;
}

const STRUCTURE_CACHE_MAX = 400;
const jsxCache = new Map<string, FileStructure | null>();
const scriptCache = new Map<string, FileStructure | null>();

const JSX_FILE_RE = /\.(?:[mc]?jsx|tsx)$/i;
const SCRIPT_FILE_RE = /\.(?:[mc]?[jt]sx?)$/i;

function structureOf(path: string, content: string): FileStructure | null {
  const jsx = JSX_FILE_RE.test(path) || /\.[mc]?js$/i.test(path);
  const cache = jsx ? jsxCache : scriptCache;
  if (cache.has(content)) return cache.get(content) ?? null;
  if (cache.size >= STRUCTURE_CACHE_MAX) cache.clear();
  const structure = scanJsxStructure(content, { jsx });
  cache.set(content, structure);
  return structure;
}

/** Filer som Next.js ritar själv (App Router). Standardexporten är sidan. */
const FRAMEWORK_ENTRY_RE =
  /(?:^|\/)app\/(?:.*\/)?(?:page|layout|template|default|not-found|error|global-error|loading)\.(?:[jt]sx?)$/;
/** En sida under `[slug]` ritas för varje adress. */
const DYNAMIC_SEGMENT_RE = /(?:^|\/)\[[^/]*\]\//;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function joinPath(dir: string, spec: string): string {
  const parts = dir ? dir.split("/") : [];
  for (const part of spec.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

const RESOLVE_SUFFIXES = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

/** Filen som en import pekar på, eller `null` (ett paket eller en fil som inte finns). */
function resolveImport(fromPath: string, spec: string, paths: Set<string>): string | null {
  let bases: string[];
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const dir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
    bases = [joinPath(dir, spec)];
  } else if (spec.startsWith("@/") || spec.startsWith("~/")) {
    bases = [spec.slice(2), `src/${spec.slice(2)}`];
  } else {
    return null;
  }
  for (const base of bases) {
    for (const suffix of RESOLVE_SUFFIXES) {
      if (paths.has(base + suffix)) return base + suffix;
    }
  }
  return null;
}

/** Importer som en fil som inte går att läsa ändå visar (sista utvägen). */
const LOOSE_IMPORT_RE = /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

type SiteIndex = { files: Map<string, string>; paths: Set<string> };

function indexSite(files: ReadonlyArray<SourceFile>): SiteIndex {
  const map = new Map<string, string>();
  for (const file of files) {
    if (typeof file.content === "string") map.set(normalizePath(file.path), file.content);
  }
  return { files: map, paths: new Set(map.keys()) };
}

const SINGLE: SourceRepetition = { kind: "single" };
const UNKNOWN: SourceRepetition = { kind: "unknown" };
const several = (reason: RepetitionReason): SourceRepetition => ({ kind: "several", reason });

/** Hur långt en komponent följs uppåt (komponent i komponent i sida). */
const MAX_USAGE_DEPTH = 10;

/**
 * Källprovet: ritar starttaggen som börjar på `index` i `filePath` ett eller
 * flera element? Okänt när läsningen inte räcker för att veta.
 */
export function sourceRepetitionAt(
  files: ReadonlyArray<SourceFile>,
  filePath: string,
  index: number,
): SourceRepetition {
  const site = indexSite(files);
  const path = normalizePath(filePath);
  const content = site.files.get(path);
  if (content === undefined || !JSX_FILE_RE.test(path)) return UNKNOWN;
  const structure = structureOf(path, content);
  // Läsningen måste ha sett en JSX-tagg exakt här; annars är den ur fas.
  if (!structure || !structure.jsxOpenings.has(index)) return UNKNOWN;
  return repetitionAt(site, path, index, 0, new Set());
}

function inRegion(regions: Region[], index: number): boolean {
  return regions.some((region) => region.start < index && index < region.end);
}

function repetitionAt(site: SiteIndex, path: string, index: number, level: number, seen: Set<string>): SourceRepetition {
  if (level > MAX_USAGE_DEPTH) return UNKNOWN;
  const structure = structureOf(path, site.files.get(path) ?? "");
  if (!structure) return UNKNOWN;
  if (inRegion(structure.repeatRegions, index)) return several("list");

  // Den innersta funktionen runt elementet bestämmer vem som ritar det.
  let unit: FunctionRecord | undefined;
  for (const fn of structure.functions) {
    if (fn.start <= index && index < fn.end && (!unit || fn.start > unit.start)) unit = fn;
  }
  if (!unit) return UNKNOWN;
  if (unit.context === "repeat") return several("list");
  if (unit.context !== "named" || !unit.name) return UNKNOWN;

  const key = `${path}#${unit.start}`;
  if (seen.has(key)) return UNKNOWN;
  seen.add(key);

  const isDefault = unit.isDefault || (unit.topLevel && structure.defaultExportName === unit.name);
  const usages = usagesOf(site, path, structure, unit, isDefault);
  if (usages === "unknown") return UNKNOWN;
  if (usages === "list") return several("list");
  if (isDefault && FRAMEWORK_ENTRY_RE.test(path)) {
    // Ramverket ritar sidan en gång per adress; importeras den dessutom ritas den fler gånger.
    if (usages.length > 0) return several("component");
    return DYNAMIC_SEGMENT_RE.test(path) ? several("page") : SINGLE;
  }
  if (usages.length === 0) return UNKNOWN;
  if (usages.length > 1) return several("component");
  const usage = usages[0]!;
  return repetitionAt(site, usage.path, usage.index, level + 1, seen);
}

type UsageSite = { path: string; index: number };

/**
 * Var `unit` ritas: varje `<Namn` och `Namn(` i filen och i filerna som
 * importerar den. Används namnet på annat sätt (som värde, via en namnrymd,
 * en vidareexport eller en dynamisk import) går det inte att veta.
 */
function usagesOf(
  site: SiteIndex,
  path: string,
  structure: FileStructure,
  unit: FunctionRecord,
  isDefault: boolean,
): UsageSite[] | "unknown" | "list" {
  const name = unit.name!;
  const sites: UsageSite[] = [];
  const collect = (filePath: string, fileStructure: FileStructure, local: string, own?: FunctionRecord) => {
    for (const reference of fileStructure.references) {
      if (reference.name !== local) continue;
      // Komponenten ritar sig själv: hur många gånger går inte att veta.
      if (own && reference.index >= own.start && reference.index < own.end) return "unknown" as const;
      if (inRegion(fileStructure.repeatRegions, reference.index)) return "list" as const;
      if (reference.kind === "ref") return "unknown" as const;
      sites.push({ path: filePath, index: reference.index });
    }
    return null;
  };

  if (name !== "default") {
    const local = collect(path, structure, name, unit);
    if (local) return local;
  }
  if (!unit.topLevel) return sites;

  const exportedAs = new Set<string>();
  if (unit.exported && name !== "default") exportedAs.add(name);
  for (const [exported, local] of structure.exportNames) if (local === name) exportedAs.add(exported);
  if (exportedAs.size === 0 && !isDefault) return sites;

  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  const dirPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const needle = base === "index" ? dirPath.slice(dirPath.lastIndexOf("/") + 1) : base;
  for (const [otherPath, content] of site.files) {
    if (otherPath === path || !SCRIPT_FILE_RE.test(otherPath)) continue;
    // Billig sållning: en fil som importerar modulen nämner dess namn.
    if (needle && !content.includes(needle)) continue;
    const other = structureOf(otherPath, content);
    if (!other) {
      // En fil som inte går att läsa kan ändå importera komponenten.
      for (const match of content.matchAll(LOOSE_IMPORT_RE)) {
        if (resolveImport(otherPath, match[1]!, site.paths) === path) return "unknown";
      }
      continue;
    }
    if (other.indirectImports.some((spec) => resolveImport(otherPath, spec, site.paths) === path)) return "unknown";
    for (const record of other.imports) {
      if (resolveImport(otherPath, record.spec, site.paths) !== path) continue;
      if (record.namespaceLocal) return "unknown";
      const locals: string[] = [];
      if (isDefault && record.defaultLocal) locals.push(record.defaultLocal);
      for (const named of record.named) {
        if (named.imported === "default" ? isDefault : exportedAs.has(named.imported)) locals.push(named.local);
      }
      for (const local of locals) {
        const found = collect(otherPath, other, local);
        if (found) return found;
      }
    }
  }
  return sites;
}

/** Bryggans `twins` kommer från sidan och är opålitliga: bara rimliga heltal. */
export function readPageTwins(value: unknown): PageTwins | null {
  if (!value || typeof value !== "object") return null;
  const { count, index } = value as { count?: unknown; index?: unknown };
  if (typeof count !== "number" || typeof index !== "number") return null;
  if (!Number.isInteger(count) || !Number.isInteger(index)) return null;
  if (count < 1 || count > 10_000 || index < 1 || index > count) return null;
  return { count, index };
}

function classesOf(value: string | null | undefined): string[] {
  return (value ?? "").split(/\s+/).filter(Boolean);
}

/**
 * Hur många element i källan som kan rita ett element med den här taggen och
 * de här klasserna (samma regel som registret: källans fasta klasser står i
 * sidan; ett element utan fasta klasser kan vara vilket som helst).
 */
function sourceCandidates(registry: JsxElementRegistryItem[], tag: string, pageClassName: string | null): number {
  const shown = new Set(classesOf(pageClassName));
  let count = 0;
  for (const item of registry) {
    if (item.tag !== tag) continue;
    if (classesOf(item.className).every((cls) => shown.has(cls))) count += 1;
  }
  return count;
}

/**
 * Domen för elementmenyn. Källan avgör; sidan är kontrollen och ger
 * ordningen till Alina.
 * - Källan säger flera: flera (sidans antal och plats när sidan ser fler än ett).
 * - Källan säger ett och sidan ser ett, eller sidan räknade inte (äldre
 *   förhandsvisning): ett.
 * - Källan säger ett men sidan ser fler likadana än källan har element som kan
 *   rita dem: källan har missat en upprepning, alltså okänt.
 * - Källan okänd: okänt, också när sidan bara ser ett (komponenten kan stå på
 *   en annan sida eller i en annan del av sidan).
 */
export function judgeElementRepetition(params: {
  files: ReadonlyArray<SourceFile>;
  registry: JsxElementRegistryItem[];
  filePath: string;
  index: number;
  element: { tag: string; className?: string | null; twins?: unknown };
}): RepetitionVerdict {
  const page = readPageTwins(params.element.twins);
  const count = page && page.count > 1 ? page.count : null;
  const index = page && page.count > 1 ? page.index : null;
  const source = sourceRepetitionAt(params.files, params.filePath, params.index);
  if (source.kind === "several") return { kind: "several", reason: source.reason, count, index };
  if (source.kind === "unknown") return { kind: "unknown", count, index };
  if (!page || page.count === 1) return { kind: "one" };
  const candidates = sourceCandidates(params.registry, params.element.tag, params.element.className ?? null);
  return page.count <= candidates ? { kind: "one" } : { kind: "unknown", count, index };
}
