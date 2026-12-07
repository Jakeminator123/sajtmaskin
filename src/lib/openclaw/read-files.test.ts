import { describe, expect, it } from "vitest";
import { COMPONENT_SEARCH_TURN_PREFIX } from "./component-search";
import { parseArmingDirective, parseStopDirective } from "./debug/armed-mandate";
import {
  normalizeOpenClawClientMessages,
  OPENCLAW_CHAT_MAX_CONTENT_CHARS,
} from "./message-validation";
import {
  buildCodeSearchTurn,
  buildCodeSearchUnavailableTurn,
  buildReadFilesLimitTurn,
  buildReadFilesTurn,
  CODE_SEARCH_MAX_HITS,
  compactOpenClawReadHistory,
  normalizeReadPath,
  READ_FILES_MAX_CHARS_PER_FILE,
  READ_FILES_MAX_PATHS,
  READ_FILES_MAX_TOTAL_CHARS,
  readFileRequestsFor,
  searchCodeInFiles,
  selectRequestedFiles,
} from "./read-files";
import { parseOpenClawMessage, type OpenClawAction } from "./text-field-actions";

const FILES = [
  { name: "app/page.tsx", content: "export default function Page() {}" },
  { name: "app/layout.tsx", content: "layout" },
  { name: "components/hero.tsx", content: "x".repeat(50) },
];

describe("normalizeReadPath", () => {
  it("tar bort inledande ./ och / samt backslash", () => {
    expect(normalizeReadPath("./app/page.tsx")).toBe("app/page.tsx");
    expect(normalizeReadPath("/app/page.tsx")).toBe("app/page.tsx");
    expect(normalizeReadPath("app\\page.tsx")).toBe("app/page.tsx");
  });
});

describe("selectRequestedFiles", () => {
  it("plockar begärda filer, rapporterar saknade och dedupar", () => {
    const selection = selectRequestedFiles(FILES, [
      "./app/page.tsx",
      "app/page.tsx",
      "app/missing.tsx",
    ]);
    expect(selection.files.map((file) => file.name)).toEqual(["app/page.tsx"]);
    expect(selection.missing).toEqual(["app/missing.tsx"]);
  });

  it("klipper per fil och totalt, och markerar klippningen", () => {
    const selection = selectRequestedFiles(
      FILES,
      ["components/hero.tsx", "app/page.tsx", "app/layout.tsx"],
      { maxCharsPerFile: 20, maxTotalChars: 30 },
    );
    expect(selection.files[0]).toMatchObject({
      name: "components/hero.tsx",
      content: "x".repeat(20),
      truncated: true,
    });
    // 10 tecken kvar av totalbudgeten räcker inte för page.tsx:s enda rad, som
    // är längre än taket → inget tas och raden väntar på nästa runda (H18);
    // layout hinner inte med.
    expect(selection.files[1].name).toBe("app/page.tsx");
    expect(selection.files[1].content).toBe("");
    expect(selection.files[1].truncated).toBe(true);
    expect(selection.files).toHaveLength(2);
  });

  it("respekterar taket på antal sökvägar", () => {
    const selection = selectRequestedFiles(FILES, ["a", "b", "c", "d"], { maxPaths: 2 });
    expect(selection.files).toHaveLength(0);
    expect(selection.missing).toEqual(["a", "b"]);
  });
});

describe("buildReadFilesTurn", () => {
  it("formaterar filer med sökväg och nämner saknade", () => {
    const turn = buildReadFilesTurn(
      selectRequestedFiles(FILES, ["app/page.tsx", "nope.tsx"]),
    );
    expect(turn.startsWith("[Filinnehåll]")).toBe(true);
    expect(turn).toContain("--- app/page.tsx ---\nexport default function Page() {}");
    expect(turn).toContain("Filer som inte finns i versionen: nope.tsx.");
  });

  it("säger ifrån när inget kunde läsas", () => {
    const turn = buildReadFilesTurn({ files: [], missing: ["x.tsx"] });
    expect(turn).toContain("Ingen av de begärda filerna finns");
    expect(turn).toContain("x.tsx");
  });

  it("ryms alltid under chat-transportens tak så inget klipps tyst på vägen till modellen", () => {
    // Värsta fallet: maxantal filer, alla större än budgeten, sökvägar vid
    // parserns namntak (200 tecken), plus saknade sökvägar med långa namn.
    // Transporten (`normalizeOpenClawClientMessages`) får inte ändra ett enda
    // tecken, oavsett hur namnen ser ut.
    for (const nameLength of [40, 100, 150, 200]) {
      const big = Array.from({ length: READ_FILES_MAX_PATHS }, (_, index) => ({
        name: `${"d".repeat(nameLength - 8)}/f${index}.tsx`,
        content: "y".repeat(50_000),
      }));
      const selection = selectRequestedFiles(big, [
        ...big.map((file) => file.name),
        `${"m".repeat(nameLength - 4)}.tsx`,
        `${"n".repeat(nameLength - 4)}.tsx`,
      ]);
      const turn = buildReadFilesTurn(selection);
      expect(turn.length, `namnlängd ${nameLength}`).toBeLessThanOrEqual(
        OPENCLAW_CHAT_MAX_CONTENT_CHARS,
      );
      const [normalized] = normalizeOpenClawClientMessages([{ role: "user", content: turn }]);
      expect(normalized.content).toBe(turn);
      expect(turn).toContain("klippt vid teckenbudgeten");
      expect(turn).toContain(`--- ${big[0].name}`);
    }
  });

  it("är interna turer som varken armerar eller stoppar", () => {
    for (const turn of [
      buildReadFilesTurn(selectRequestedFiles(FILES, ["app/page.tsx"])),
      buildReadFilesLimitTurn(),
    ]) {
      expect(parseArmingDirective(turn)).toBeNull();
      expect(parseStopDirective(turn)).toBe(false);
    }
  });
});

// H11: 220 rader à 49 tecken plus radbrytning = 11 000 tecken, som scaffoldsidan
// saas-landing (10 970 b). Före H11 nåddes aldrig något efter tecken 6 000.
const BIG_LINES = Array.from(
  { length: 220 },
  (_, index) => `line ${String(index + 1).padStart(3, "0")} ${"z".repeat(40)}`,
);
const BIG_PAGE = { name: "app/page.tsx", content: `${BIG_LINES.join("\n")}\n` };

function actionFrom(json: object): OpenClawAction | null {
  return parseOpenClawMessage(`Jag läser vidare.\n<openclaw-action>${JSON.stringify(json)}</openclaw-action>`).action;
}

function readTurnFor(files: { name: string; content: string }[], action: OpenClawAction | null): string {
  if (action?.type !== "read_files") throw new Error("väntade read_files");
  return buildReadFilesTurn(selectRequestedFiles(files, readFileRequestsFor(action)));
}

/**
 * Gör som agenten: följ filhuvudets `startLine N` för en fil tills inget
 * pekar vidare, och returnera det som visades i varje runda.
 */
function followReadMarkers(files: { name: string; content: string }[], name: string, firstTurn: string): string[] {
  const seen: string[] = [];
  let turn: string | null = firstTurn;
  for (let round = 0; turn !== null; round += 1) {
    expect(round, "markörerna ska ta slut").toBeLessThan(5);
    const at = turn.indexOf(`--- ${name}`);
    expect(at, `huvudet för ${name}`).toBeGreaterThanOrEqual(0);
    const headerEnd = turn.indexOf(" ---\n", at) + " ---\n".length;
    const body = turn.slice(headerEnd).split("\n\n")[0];
    if (body) seen.push(body);
    const next = /startLine (\d+)/.exec(turn.slice(at, headerEnd));
    turn = next
      ? readTurnFor(files, actionFrom({ type: "read_files", paths: [{ path: name, startLine: Number(next[1]) }] }))
      : null;
  }
  return seen;
}

describe("H11: read_files med radintervall och fortsättning", () => {
  it("läser en fil på 11 000 tecken i sin helhet över flera rundor via startLine", () => {
    expect(BIG_PAGE.content).toHaveLength(11_000);
    const seen: string[] = [];
    let action = actionFrom({ type: "read_files", paths: ["app/page.tsx"] });
    for (let round = 0; round < 3 && action; round += 1) {
      const turn = readTurnFor([BIG_PAGE], action);
      expect(turn.length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
      const header = /--- app\/page\.tsx(?: \((.*)\))? ---\n/.exec(turn);
      expect(header).not.toBeNull();
      seen.push(turn.slice(header!.index + header![0].length));
      const next = /läs vidare med startLine (\d+)/.exec(header![1] ?? "");
      action = next
        ? actionFrom({ type: "read_files", paths: [{ path: "app/page.tsx", startLine: Number(next[1]) }] })
        : null;
    }
    expect(seen).toHaveLength(2);
    expect(seen.join("\n")).toBe(BIG_LINES.join("\n"));
  });

  it("tar emot start- och slutrad och visar just de raderna med radnummer i huvudet", () => {
    const action = actionFrom({
      type: "read_files",
      paths: [{ path: "app/page.tsx", startLine: 10, endLine: 12 }, "app/layout.tsx"],
    });
    expect(action).toEqual({
      type: "read_files",
      paths: ["app/page.tsx", "app/layout.tsx"],
      ranges: { "app/page.tsx": { startLine: 10, endLine: 12 } },
    });
    const turn = readTurnFor([BIG_PAGE, { name: "app/layout.tsx", content: "layout" }], action);
    expect(turn).toContain(`--- app/page.tsx (rad 10–12 av 220) ---\n${BIG_LINES.slice(9, 12).join("\n")}\n\n`);
    expect(turn).toContain("--- app/layout.tsx ---\nlayout");
  });

  it("godtar startLine direkt i blocket för en enda fil och säger till när starten ligger efter filens slut", () => {
    expect(actionFrom({ type: "read_files", paths: ["app/page.tsx"], startLine: 121, endLine: 5 })).toEqual({
      type: "read_files",
      paths: ["app/page.tsx"],
      ranges: { "app/page.tsx": { startLine: 121 } },
    });
    const turn = readTurnFor([BIG_PAGE], actionFrom({ type: "read_files", paths: [{ path: "app/page.tsx", startLine: 400 }] }));
    expect(turn).toContain("--- app/page.tsx (filen har bara 220 rader) ---");
  });

  it("redovisar begärda filer som inte ryms i teckenbudgeten eller taket som ej lästa", () => {
    const files = [
      { name: "app/page.tsx", content: "p".repeat(9_000) },
      { name: "components/hero.tsx", content: "h".repeat(2_000) },
      { name: "components/contact.tsx", content: "c" },
      { name: "components/footer.tsx", content: "f" },
      { name: "app/layout.tsx", content: "l" },
      { name: "app/om-oss/page.tsx", content: "o" },
    ];
    const selection = selectRequestedFiles(files, files.map((file) => file.name));
    expect(selection.files.map((file) => file.name)).toEqual(["app/page.tsx", "components/hero.tsx"]);
    expect(selection.skipped).toEqual([
      "components/contact.tsx",
      "components/footer.tsx",
      "app/layout.tsx",
      "app/om-oss/page.tsx",
    ]);
    const turn = buildReadFilesTurn(selection);
    expect(turn).toContain("Ej lästa i den här rundan");
    for (const name of selection.skipped ?? []) expect(turn).toContain(name);

    const small = Array.from({ length: READ_FILES_MAX_PATHS + 1 }, (_, index) => ({
      name: `components/s${index}.tsx`,
      content: "x",
    }));
    const capped = selectRequestedFiles(small, small.map((file) => file.name));
    expect(capped.files).toHaveLength(READ_FILES_MAX_PATHS);
    expect(capped.skipped).toEqual([`components/s${READ_FILES_MAX_PATHS}.tsx`]);
    expect(buildReadFilesTurn(capped)).toContain(`components/s${READ_FILES_MAX_PATHS}.tsx`);
  });

  it("klipper inte mitt i en rad som bara inte ryms i rundans återstående budget; markören ger hela raden i nästa runda", () => {
    // Granskarens repro: page.tsx och a.tsx tar nästan hela rundan, och
    // contact.tsx börjar med en className-rad på cirka 300 tecken.
    const pageLines = Array.from({ length: 100 }, (_, index) => `p${String(index).padStart(3, "0")} ${"p".repeat(54)}`);
    const contactLines = [
      `<section className="${"flex items-center ".repeat(16)}">`,
      "  <h2>Kontakt</h2>",
      "</section>",
    ];
    const files = [
      { name: "app/page.tsx", content: pageLines.join("\n") },
      { name: "components/a.tsx", content: Array.from({ length: 20 }, () => "a".repeat(54)).join("\n") },
      { name: "components/contact.tsx", content: contactLines.join("\n") },
      { name: "components/footer.tsx", content: "<footer />" },
    ];
    expect(files[0].content.length + files[1].content.length).toBe(7_098);
    expect(contactLines[0].length).toBeGreaterThan(READ_FILES_MAX_TOTAL_CHARS - 7_098);

    const selection = selectRequestedFiles(files, files.map((file) => file.name));
    expect(selection.files.map((file) => file.name)).toEqual(["app/page.tsx", "components/a.tsx", "components/contact.tsx"]);
    expect(selection.files[2]).toMatchObject({ content: "", startLine: 1, endLine: 0, lineCut: false });
    // Rundan slutar vid filen som inte fick plats; resten redovisas som ej läst.
    expect(selection.skipped).toEqual(["components/footer.tsx"]);
    const turn = buildReadFilesTurn(selection);
    expect(turn).toContain("--- components/contact.tsx (inget fick plats — läs från startLine 1 i nästa runda) ---");
    expect(turn).not.toContain("mitt i rad");

    const seen = followReadMarkers(files, "components/contact.tsx", turn);
    expect(seen.join("\n")).toBe(contactLines.join("\n"));
  });

  it("klipper inte heller mitt i en rad när turens filhuvuden och listor tar platsen", () => {
    // Fyra filer med sökvägar vid namntaket plus åtta ej lästa: de fasta
    // kostnaderna lämnar mindre än en hel rad på 5 900 tecken till första filen.
    const files = Array.from({ length: 12 }, (_, index) => ({
      name: `${"d".repeat(190)}/f${String(index).padStart(2, "0")}.tsx`,
      content: index === 0 ? `${"a".repeat(5_900)}\nslut` : "x",
    }));
    const turn = readTurnFor(files, actionFrom({ type: "read_files", paths: files.map((file) => file.name) }));
    expect(turn.length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
    expect(turn).toContain(`--- ${files[0].name} (inget fick plats — läs från startLine 1 i nästa runda) ---`);
    expect(turn).not.toContain("mitt i rad");

    const seen = followReadMarkers(files, files[0].name, turn);
    expect(seen.join("\n")).toBe(files[0].content);
  });

  it("säger att resten av en rad längre än taket per fil inte visas, och var nästa rad börjar", () => {
    const logo = { name: "components/logo.tsx", content: `const d = "${"M0 0L1 1".repeat(1_000)}";\nexport default d;` };
    const turn = readTurnFor([logo], actionFrom({ type: "read_files", paths: [logo.name] }));
    expect(turn).toContain(
      "--- components/logo.tsx (rad 1–1 av 2, klippt vid teckenbudgeten mitt i rad 1 " +
        "(raden är längre än taket per fil; resten av rad 1 visas inte) — läs vidare med startLine 2) ---",
    );
  });

  it("klipper inte en rad längre än taket till det som är kvar av rundan; raden väntar på nästa runda (H18)", () => {
    // a.tsx tar 2 000 tecken, så logo.tsx får 5 200 kvar av rundan. Klippt
    // där pekade markören på rad 2 och tecknen 5 200–6 000 gick aldrig att läsa.
    const first = { name: "components/a.tsx", content: Array.from({ length: 40 }, () => "a".repeat(49)).join("\n") };
    const logoLine = `const d = "${"M0 0L1 1".repeat(1_000)}";`;
    const logo = { name: "components/logo.tsx", content: `${logoLine}\nexport default d;` };
    expect(first.content).toHaveLength(2_000 - 1);
    const turn = readTurnFor([first, logo], actionFrom({ type: "read_files", paths: [first.name, logo.name] }));
    expect(turn).toContain("--- components/logo.tsx (inget fick plats — läs från startLine 1 i nästa runda) ---");

    const seen = followReadMarkers([first, logo], logo.name, turn);
    expect(seen.join("\n")).toBe(`${logoLine.slice(0, READ_FILES_MAX_CHARS_PER_FILE)}\nexport default d;`);
  });

  it("klipper inte heller en rad längre än taket under transporttaket; raden väntar på nästa runda (H18)", () => {
    // Samma fasta kostnader som ovan lämnar mindre än 6 000 tecken till första
    // filen, vars första rad redan klipptes vid taket per fil i urvalet.
    const longLine = "a".repeat(8_000);
    const files = Array.from({ length: 12 }, (_, index) => ({
      name: `${"d".repeat(190)}/f${String(index).padStart(2, "0")}.tsx`,
      content: index === 0 ? `${longLine}\nslut` : "x",
    }));
    const turn = readTurnFor(files, actionFrom({ type: "read_files", paths: files.map((file) => file.name) }));
    expect(turn.length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
    expect(turn).toContain(`--- ${files[0].name} (inget fick plats — läs från startLine 1 i nästa runda) ---`);

    const seen = followReadMarkers(files, files[0].name, turn);
    expect(seen.join("\n")).toBe(`${longLine.slice(0, READ_FILES_MAX_CHARS_PER_FILE)}\nslut`);
  });

  it("ryms under transporttaket med radintervall och tolv långa sökvägar varav flera ej lästa", () => {
    const body = Array.from({ length: 400 }, (_, line) => `${line} ${"y".repeat(60)}`).join("\n");
    const files = Array.from({ length: 12 }, (_, index) => ({ name: `${"d".repeat(185)}/f${index}.tsx`, content: body }));
    const action = actionFrom({
      type: "read_files",
      paths: files.map((file, index) => ({ path: file.name, startLine: 1 + index * 7, endLine: 9_999 })),
    });
    const turn = readTurnFor(files, action);
    expect(turn.length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
    const [normalized] = normalizeOpenClawClientMessages([{ role: "user", content: turn }]);
    expect(normalized.content).toBe(turn);
    expect(turn).toContain("läs vidare med startLine");
    expect(turn).toContain("Ej lästa i den här rundan");
  });
});

describe("H11: search_code i versionens filer", () => {
  const SITE = [
    { name: "app/page.tsx", content: "import Hero from '@/components/hero';\nexport default function Page() {\n  return <Hero />;\n}\n" },
    {
      name: "components/contact.tsx",
      content: "export function Contact() {\n  return <section>\n    <h2>Öppettider</h2>\n    <p>Mån–fre 9–17</p>\n  </section>;\n}\n",
    },
    { name: "components/footer.tsx", content: "<p>öppettider finns på kontaktsidan</p>" },
  ];

  it("ger sökväg:rad för varje träff utan hänsyn till skiftläge", () => {
    const result = searchCodeInFiles(SITE, { query: "öppettider" });
    expect(result.hits).toEqual([
      { path: "components/contact.tsx", line: 3, excerpt: "<h2>Öppettider</h2>" },
      { path: "components/footer.tsx", line: 1, excerpt: "<p>öppettider finns på kontaktsidan</p>" },
    ]);
    const turn = buildCodeSearchTurn(result);
    expect(turn.startsWith('[Filinnehåll] Kodsökning efter "öppettider" (3 filer): 2 träffar.')).toBe(true);
    expect(turn).toContain("components/contact.tsx:3: <h2>Öppettider</h2>");
    expect(parseArmingDirective(turn)).toBeNull();
    expect(parseStopDirective(turn)).toBe(false);
  });

  it("söker bara i angivna filer eller mappar", () => {
    const file = searchCodeInFiles(SITE, { query: "öppettider", paths: ["components/footer.tsx"] });
    expect(file.filesSearched).toBe(1);
    expect(file.hits.map((hit) => hit.path)).toEqual(["components/footer.tsx"]);
    const folder = searchCodeInFiles(SITE, { query: "export", paths: ["components"] });
    expect(folder.filesSearched).toBe(2);
    expect(folder.hits).toEqual([{ path: "components/contact.tsx", line: 1, excerpt: "export function Contact() {" }]);
    expect(buildCodeSearchTurn(searchCodeInFiles(SITE, { query: "saknas" }))).toContain("inga träffar");
  });

  it(`visar högst ${CODE_SEARCH_MAX_HITS} träffar, säger hur många som fanns och ryms under taket`, () => {
    const many = [{
      name: `${"d".repeat(190)}/big.tsx`,
      content: Array.from({ length: 60 }, () => `  const value = "${"x".repeat(400)}";`).join("\n"),
    }];
    const result = searchCodeInFiles(many, { query: "value" });
    expect(result.totalHits).toBe(60);
    expect(result.hits).toHaveLength(CODE_SEARCH_MAX_HITS);
    for (const hit of result.hits) expect(hit.excerpt.length).toBeLessThanOrEqual(162);
    const turn = buildCodeSearchTurn(result);
    expect(turn.length).toBeLessThanOrEqual(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
    expect(turn).toMatch(/visar \d+ av 60 träffar/);
    const [normalized] = normalizeOpenClawClientMessages([{ role: "user", content: turn }]);
    expect(normalized.content).toBe(turn);
  });

  it("säger att sökningen inte kunde köras när filerna inte gick att hämta", () => {
    expect(buildCodeSearchUnavailableTurn()).toContain("kodsökningen kunde inte köras");
  });

  it("tolkar search_code-blocket och släpper osäkra sökvägar", () => {
    expect(actionFrom({ type: "search_code", query: " Öppettider ", paths: ["components/", "../hemligt", "/etc"] })).toEqual({
      type: "search_code",
      query: "Öppettider",
      paths: ["components/"],
    });
    for (const query of ["x", "rad ett\nrad två", 42]) {
      const parsed = parseOpenClawMessage(
        `<openclaw-action>${JSON.stringify({ type: "search_code", query })}</openclaw-action>`,
      );
      expect(parsed.action).toBeNull();
      expect(parsed.actionError).toContain("Kodsökningen");
    }
  });
});

describe("H23: äldre läsrundor rensas ur det som skickas", () => {
  const bigFile = { name: "app/page.tsx", content: Array.from({ length: 400 }, (_, i) => `rad ${i} ${"x".repeat(30)}`).join("\n") };
  const readTurn = (name = "app/page.tsx") =>
    buildReadFilesTurn(selectRequestedFiles([{ ...bigFile, name }, { name: "components/hero.tsx", content: "hero ".repeat(200) }], [name, "components/hero.tsx"]));
  const searchTurn = () => buildCodeSearchTurn(searchCodeInFiles([bigFile], { query: "rad 1" }));

  function conversation() {
    return [
      { role: "user", content: "Vad står i hero?" },
      { role: "assistant", content: "Jag tittar i app/page.tsx." },
      { role: "user", content: readTurn() },
      { role: "assistant", content: "Jag söker." },
      { role: "user", content: searchTurn() },
      { role: "assistant", content: "Hero säger hej." },
      { role: "user", content: "Och sidfoten?" },
      { role: "assistant", content: "Jag tittar i components/footer.tsx." },
      { role: "user", content: readTurn("components/footer.tsx") },
    ];
  }

  it("ersätter tidigare läsrundor med en markering och behåller den pågående i full längd", () => {
    const input = conversation();
    const sent = compactOpenClawReadHistory(input);
    expect(sent).toHaveLength(input.length);
    expect(sent[2].content).toMatch(/^\[Filinnehåll\] Läsrunda rensad ur samtalet för att spara plats\. Du läste: app\/page\.tsx \(rad 1–\d+ av 400\), components\/hero\.tsx\. Innehållet kan ha ändrats/);
    expect(sent[4].content).toMatch(/^\[Filinnehåll\] Läsrunda rensad .* Du läste: Kodsökning efter "rad 1" \(1 filer\)\./);
    expect(sent[8]).toEqual(input[8]);
    // Kundens och Alinas egna meddelanden är orörda.
    for (const index of [0, 1, 3, 5, 6, 7]) expect(sent[index]).toBe(input[index]);
    expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(input).length / 2);
  });

  it("rensar även den pågående rundan när hela koden redan finns i byggkontexten", () => {
    const sent = compactOpenClawReadHistory(conversation(), { fullCodeAttached: true });
    expect(sent[8].content).toContain("Du läste: components/footer.tsx");
    expect(sent[8].content).toContain("Hela koden finns under [GENERERADE FILER]");
  });

  it("behåller filerna Alina läste när en registersökning följer i samma fråga", () => {
    const registryTurn = `${COMPONENT_SEARCH_TURN_PREFIX} Här är registrens träffar för dina sökfraser. pricing: 3 träffar.`;
    const round = [
      { role: "user", content: "Föreslå en bättre prissektion som passar min startsida" },
      { role: "assistant", content: "Jag läser startsidan." },
      { role: "user", content: readTurn() },
      { role: "assistant", content: "Jag söker i katalogen." },
      { role: "user", content: registryTurn },
    ];
    // Registersökningen är Alinas eget uppslag, inte en ny fråga från kunden.
    expect(compactOpenClawReadHistory(round)).toEqual(round);
    // Samma följd över taket släpper inget: läsrundan hör till den pågående frågan.
    expect(compactOpenClawReadHistory(round, { maxMessages: 4 })).toEqual(round);

    // Kundens nästa fråga gör läsrundan gammal; registerträffarna rörs inte.
    const next = [...round, { role: "assistant", content: "Här är ett förslag." }, { role: "user", content: "Tack, och sidfoten?" }];
    const sent = compactOpenClawReadHistory(next);
    expect(sent[2].content).toMatch(/^\[Filinnehåll\] Läsrunda rensad ur samtalet/);
    expect(sent[4]).toBe(next[4]);
  });

  it("rensar inte en redan rensad markering igen när sökvägarna är långa (klienten först, servern sedan)", () => {
    const longPaths = Array.from({ length: 8 }, (_, index) =>
      `src/components/sections/very-long-component-name-number-${index}.tsx`);
    const read = `[Filinnehåll] Här är innehållet.\n\n${longPaths
      .map((path) => `--- ${path} (rad 1–200 av 900) ---\n${"x".repeat(200)}`).join("\n")}`;
    const conversation = [
      { role: "user", content: "Fråga" },
      { role: "user", content: read },
      { role: "assistant", content: "Svar." },
      { role: "user", content: "Nästa fråga" },
    ];
    // Klientens markering är längre än gränsen för rensning.
    const fromClient = compactOpenClawReadHistory(conversation, { maxMessages: 40 });
    expect(fromClient[1].content.length).toBeGreaterThan(600);
    // Servern rensar samma historik igen, med och utan hela koden i kontexten.
    for (const fullCodeAttached of [false, true]) {
      const fromServer = compactOpenClawReadHistory(fromClient, { fullCodeAttached });
      const marker = fromServer[1].content;
      for (const path of longPaths) expect(marker).toContain(`${path} (rad 1–200 av 900)`);
      expect(marker).not.toContain("Du läste: filinnehåll");
      expect(marker.match(/Läsrunda rensad/g)).toHaveLength(1);
      expect(marker).toContain(fullCodeAttached
        ? "Hela koden finns under [GENERERADE FILER]"
        : "läs filen igen med read_files");
      if (fullCodeAttached) expect(marker).not.toContain("läs filen igen med read_files");
    }
    // Utan hela koden är markeringen oförändrad.
    expect(compactOpenClawReadHistory(fromClient)[1]).toBe(fromClient[1]);

    // En kort markering från klienten får också rätt slutmening när hela koden följer med.
    const short = compactOpenClawReadHistory([
      { role: "user", content: "Fråga" },
      { role: "user", content: readTurn() },
      { role: "user", content: "Nästa fråga" },
    ]);
    expect(short[1].content.length).toBeLessThan(600);
    const shortOnServer = compactOpenClawReadHistory(short, { fullCodeAttached: true })[1].content;
    expect(shortOnServer).toContain("Hela koden finns under [GENERERADE FILER]");
    expect(shortOnServer).not.toContain("läs filen igen med read_files");
  });

  it("behåller korta läsbesked och ändrar inget utan läsrundor", () => {
    const short = [{ role: "user", content: "Fråga" }, { role: "user", content: buildReadFilesLimitTurn() }, { role: "user", content: "Ny fråga" }];
    expect(compactOpenClawReadHistory(short)).toEqual(short);
    const plain = [{ role: "user", content: "Hej" }, { role: "assistant", content: "Hej!" }];
    expect(compactOpenClawReadHistory(plain)).toEqual(plain);
  });

  it("släpper rensade läsrundor först när samtalet är längre än taket, så samtalet får platserna", () => {
    const rounds = Array.from({ length: 8 }, (_, round) => [
      { role: "user", content: `Fråga ${round}` },
      { role: "assistant", content: `Jag läser ${round}.` },
      { role: "user", content: readTurn() },
      { role: "assistant", content: `Jag läser mer ${round}.` },
      { role: "user", content: readTurn() },
      { role: "assistant", content: `Svar ${round}.` },
    ]).flat();
    expect(rounds).toHaveLength(48);
    const sent = normalizeOpenClawClientMessages(compactOpenClawReadHistory(rounds, { maxMessages: 40 }));
    expect(sent).toHaveLength(40);
    // Alla 32 meddelanden från kunden och Alina finns kvar; läsrundorna fick ge plats.
    const conversationOnly = rounds.filter((message) => !message.content.startsWith("[Filinnehåll]"));
    expect(sent.filter((message) => !message.content.startsWith("[Filinnehåll]"))).toEqual(conversationOnly);
    // Den senaste läsrundan (pågående frågan) skickas i full längd.
    expect(sent.at(-2)).toEqual(rounds.at(-2));
    expect(sent.at(-1)).toEqual(rounds.at(-1));
  });
});
