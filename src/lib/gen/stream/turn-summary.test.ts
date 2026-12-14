import { describe, expect, it } from "vitest";
import { appendStreamWarning } from "@/lib/builder/stream-warning";
import {
  appendTurnSummary,
  buildTurnSummary,
  buildTurnSummaryReceipt,
  CAPABILITIES_NOT_ADDED_NOTE,
  composePersistedAssistantContent,
  describeRevertedChange,
  extractUsefulModelProse,
  hasCapabilitiesNotAddedNote,
  hasModelProseSummary,
  SITE_EFFECTS_KEPT_NOTE,
  summarizeVersionChanges,
  TURN_SUMMARY_TECHNICAL_PREFIX,
} from "./turn-summary";

const file = (path: string, content: string) => ({ path, content });

describe("hasModelProseSummary", () => {
  it("is false for pure CodeProject output", () => {
    const content =
      '```css file="app/globals.css"\n@import "tailwindcss";\n```\n\n```tsx file="app/page.tsx"\nexport default function Page() { return <main>Hej</main>; }\n```\n';
    expect(hasModelProseSummary(content)).toBe(false);
  });

  it("is false for stream-form file headers and <Thinking> leftovers", () => {
    const content =
      '<Thinking>plan plan plan plan plan plan plan plan</Thinking>\ntsx file="app/page.tsx"\nexport default function Page() {}\n';
    expect(hasModelProseSummary(content)).toBe(false);
  });

  it("is true when the model wrote a real explanation outside the code", () => {
    const content =
      'Jag har byggt en landningssida med hero, tjänster och kontaktformulär.\n\n```tsx file="app/page.tsx"\nexport default function Page() {}\n```\n';
    expect(hasModelProseSummary(content)).toBe(true);
  });
});

describe("summarizeVersionChanges", () => {
  it("splits created / modified / unchanged by path and content", () => {
    const previous = [file("app/page.tsx", "a"), file("app/globals.css", "b"), file("lib/x.ts", "c")];
    const next = [
      file("app/page.tsx", "a"),
      file("app/globals.css", "B"),
      file("lib/x.ts", "c"),
      file("components/new.tsx", "n"),
    ];
    expect(summarizeVersionChanges(next, previous)).toEqual({
      created: ["components/new.tsx"],
      modified: ["app/globals.css"],
      unchangedCount: 2,
    });
  });

  it("treats every file as created when there is no previous version", () => {
    const next = [file("app/page.tsx", "a"), file("./app/layout.tsx", "b")];
    expect(summarizeVersionChanges(next, null)).toEqual({
      created: ["app/page.tsx", "app/layout.tsx"],
      modified: [],
      unchangedCount: 0,
    });
  });
});

describe("buildTurnSummary", () => {
  it("returns null when there are no files", () => {
    expect(buildTurnSummary({ generationMode: "init", files: [] })).toBeNull();
  });

  // Omskrivet 2026-11-11 (UX-granskningen): kvittot citerar inte längre
  // beställningen, lovar inte att ändringen syns och lägger filnamn och
  // automatiska rättningar i ett eget stycke som chatten fäller ihop.
  it("describes an init build with pages and building blocks in plain Swedish", () => {
    const summary = buildTurnSummary({
      generationMode: "init",
      userPrompt: "Bygg en modern kundplattform för Content Online.",
      files: [
        file("app/page.tsx", "x"),
        file("app/subscriptions/page.tsx", "x"),
        file("app/usage/page.tsx", "x"),
        file("app/requests/page.tsx", "x"),
        file("components/stats-card.tsx", "x"),
        file("package.json", "{}"),
        file("tsconfig.json", "{}"),
      ],
      plannedRoutes: [
        { path: "/", name: "Overview" },
        { path: "/subscriptions", name: "Subscriptions" },
        { path: "/usage", name: "Usage" },
        { path: "/requests", name: "Requests" },
      ],
      dossierLabels: ["Dashboard-diagram"],
      autofixFixCount: 20,
    });
    expect(summary).not.toBeNull();
    const [main, technical] = (summary as string).split(`\n\n${TURN_SUMMARY_TECHNICAL_PREFIX} `);
    expect(main).toMatch(/^Klart — jag har byggt en första version av sajten och sparat den\./);
    expect(main).not.toContain("Content Online");
    expect(main).toContain("4 sidor: Overview, Subscriptions, Usage och Requests");
    expect(main).toContain("Den använder byggblocket Dashboard-diagram.");
    // Ärlig om exempeluppgifter som generatorn fyllt i.
    expect(main).toContain("öppettider, priser, kontaktuppgifter och omdömen");
    expect(main).toContain("exempel");
    // Ingen riktning: på mobil är förhandsvisningen en egen flik (riggen 2026-11-11).
    expect(main).toMatch(/Förhandsvisningen startar och kan ta en stund/);
    expect(main).not.toContain("till höger");
    // No developer vocabulary in the visible part.
    expect(main).not.toMatch(/autofix|preflight|scaffold|dossier|tsx|småfel|filer/i);
    // Housekeeping files (package.json, tsconfig.json) are not "files I made".
    expect(technical).toBe(
      "Projektet har nu 5 filer totalt. Jag rättade 20 småfel i koden automatiskt (sådant som saknade importer).",
    );
  });

  it("uses names only for saved pages and still counts an unplanned page", () => {
    const summary = buildTurnSummary({
      generationMode: "init",
      files: [
        file("src/app/page.tsx", "x"),
        file("src/app/(marketing)/pricing/page.tsx", "x"),
        file("src/app/(marketing)/varsam-service/page.jsx", "x"),
        file("src/app/(marketing)/homepage.tsx", "x"),
      ],
      plannedRoutes: [
        { path: "/", name: "Startsida" },
        { path: "pricing/", name: "Pricing" },
        { path: "/kontakt", name: "Contact" },
      ],
    });
    expect(summary).toContain("3 sidor: Startsida, Priser och /varsam-service.");
    expect(summary).toContain("Projektet har nu 4 filer totalt.");
    expect(summary).not.toContain("skapades");
  });

  it("counts the Tenn draft as one page when contact was only planned and a placeholder API exists", () => {
    const summary = buildTurnSummary({
      generationMode: "init",
      files: [file("app/api/placeholder/route.ts", "x"), file("app/page.tsx", "x")],
      plannedRoutes: [{ path: "/", name: "Startsida" }, { path: "/kontakt", name: "Kontakt" }],
    });
    expect(summary).toContain("Sajten har 1 sida: Startsida.");
    expect(summary).not.toContain("Kontakt.");
  });

  it("describes a follow-up by the parts of the site that changed, without quoting the request", () => {
    const previous = [
      file("app/globals.css", "old"),
      file("components/stats-card.tsx", "old"),
      file("app/page.tsx", "same"),
      file("package.json", "{}"),
    ];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt: "snyggare bara",
      files: [
        file("app/globals.css", "new"),
        file("components/stats-card.tsx", "new"),
        file("app/page.tsx", "same"),
        file("package.json", '{"x":1}'),
      ],
      previousFiles: previous,
    });
    expect(summary).not.toContain("snyggare bara");
    expect(summary).toContain("Jag ändrade sajtens gemensamma stil och en annan del av sajten.");
    expect(summary).toContain(`${TURN_SUMMARY_TECHNICAL_PREFIX} Ändrade filer: globals.css och stats-card.tsx.`);
    expect(summary).not.toContain("package.json");
    expect(summary).toMatch(/Vill du ändra något mer\?/);
  });

  it("describes the Café Lindgren receipt honestly (preview test 2026-11-11)", () => {
    const previous = [file("app/globals.css", "old"), file("app/page.tsx", "old")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt:
        "Lägg till en sektion med tre kundomdömen på startsidan och gör knapparna mörkgröna.",
      files: [file("app/globals.css", "new"), file("app/page.tsx", "new")],
      previousFiles: previous,
      autofixFixCount: 1,
    });
    expect(summary).toBe(
      "Klart — jag har sparat en ny version av sajten. Jag ändrade startsidan och sajtens gemensamma stil. " +
        "Förhandsvisningen byter till den nya versionen när den är redo, vilket kan ta en stund. Vill du ändra något mer?" +
        `\n\n${TURN_SUMMARY_TECHNICAL_PREFIX} Ändrade filer: globals.css och page.tsx. ` +
        "Jag rättade ett småfel i koden automatiskt (sådant som saknade importer).",
    );
    // Lovar inte att ändringen redan syns.
    expect(summary).not.toMatch(/uppdateras till höger|syns nu|visas nu/);
  });

  it("names pages by route and new pages as added", () => {
    const previous = [file("app/page.tsx", "old"), file("app/(site)/meny/page.tsx", "old")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      files: [
        file("app/page.tsx", "old"),
        file("app/(site)/meny/page.tsx", "new"),
        file("src/app/priser/page.tsx", "x"),
      ],
      previousFiles: previous,
    });
    expect(summary).toContain("Jag ändrade sidan /meny, och lade till sidan /priser.");
  });

  it("lists new files and the added building block for a capability follow-up", () => {
    const previous = [file("app/layout.tsx", "old"), file("package.json", "{}")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt: "Gör en liten 3d-grejj på en ölburk som hoovrar i miten på alla idr",
      files: [
        file("app/layout.tsx", "new"),
        file("components/floating-beer-can.tsx", "x"),
        file("components/three-canvas-shell.tsx", "x"),
        file("package.json", '{"three":"1"}'),
      ],
      previousFiles: previous,
      dossierLabels: ["3D-scen (React Three Fiber)"],
      autofixFixCount: 2,
    });
    expect(summary).toContain("Jag ändrade den gemensamma layouten, och lade till 2 nya delar.");
    expect(summary).toContain("Jag lade till byggblocket 3D-scen (React Three Fiber).");
    expect(summary).toContain(
      "Ändrade filer: layout.tsx. Nya filer: floating-beer-can.tsx och three-canvas-shell.tsx.",
    );
    expect(summary).toContain("Jag rättade 2 småfel i koden automatiskt");
  });

  it("never quotes a long request and caps the named file list", () => {
    const longPrompt = "Bygg ".repeat(40);
    const previous = Array.from({ length: 8 }, (_, i) => file(`components/c${i}.tsx`, "old"));
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt: longPrompt,
      files: previous.map((f) => file(f.path, "new")),
      previousFiles: previous,
    });
    expect(summary).not.toContain("Bygg Bygg");
    expect(summary).toContain("Jag ändrade 8 delar av sajten.");
    expect(summary).toContain("Ändrade filer: c0.tsx, c1.tsx, c2.tsx och 5 till.");
  });

  it("is honest about files kept by the shrink/structural guards", () => {
    const previous = [file("app/page.tsx", "old"), file("components/hero.tsx", "old")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt: "byt hero till intro",
      files: [file("app/page.tsx", "new"), file("components/hero.tsx", "old")],
      previousFiles: previous,
      rejectedStructural: [{ file: "components/hero.tsx" }],
    });
    expect(summary).toContain("Jag sparade de delar av ändringen som kunde genomföras.");
    expect(summary).toContain("Jag utelämnade ändringarna i hero.tsx");
    expect(summary).not.toContain("Klart");
  });

  // Bugbot på #2087: en borttagen fil är en ändring, så kvittot får inte säga
  // att sajten är kvar som förut eller ge vaktens skäl för hela ändringen.
  it("does not call the site unchanged when a file was dropped while a guard fired", () => {
    const previous = [file("app/page.tsx", "same"), file("components/old.tsx", "old")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      files: [file("app/page.tsx", "same")],
      previousFiles: previous,
      rejectedStructural: [{ file: "app/page.tsx", droppedElements: [{ kind: "form" }] }],
    });
    expect(summary).not.toContain("Sajten är kvar som förut");
    expect(summary).not.toContain("Ändringsskyddet stoppade den");
    expect(summary).toContain("Jag utelämnade ändringarna i page.tsx");
  });

  it("says so when nothing changed", () => {
    const previous = [file("app/page.tsx", "same")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      files: [file("app/page.tsx", "same")],
      previousFiles: previous,
    });
    expect(summary).toContain("inga filer behövde ändras");
    expect(summary).not.toContain("Förhandsvisningen");
    expect(summary).not.toContain(TURN_SUMMARY_TECHNICAL_PREFIX);
  });

  it("describes a repair pass and a blocked preview", () => {
    const previous = [file("app/page.tsx", "old")];
    const summary = buildTurnSummary({
      generationMode: "followUp",
      repairPassIndex: 1,
      files: [file("app/page.tsx", "fixed")],
      previousFiles: previous,
      previewBlocked: true,
    });
    expect(summary).toContain("Jag har gjort en automatisk rättning av den senaste versionen.");
    expect(summary).toContain(`${TURN_SUMMARY_TECHNICAL_PREFIX} Rättade filer: page.tsx.`);
    // Viktiga fel ligger kvar i den synliga delen.
    const main = (summary as string).split("\n\n")[0];
    expect(main).toContain("Förhandsvisningen kunde inte startas");
  });

  it("writes one small fix in correct Swedish", () => {
    const summary = buildTurnSummary({
      generationMode: "init",
      files: [file("app/page.tsx", "x")],
      autofixFixCount: 1,
    });
    expect(summary).toContain("Jag rättade ett småfel i koden automatiskt");
    expect(summary).not.toContain("1 småfel");
  });

  it("names residual verifier findings without burying them as 'Klart'", () => {
    const summary = buildTurnSummary({
      generationMode: "followUp",
      userPrompt: "fixa menyer",
      files: [file("app/page.tsx", "new")],
      previousFiles: [file("app/page.tsx", "old")],
      unresolvedFindings: [
        {
          id: "navigation-placeholder-actions",
          detail: "Headerlänkar pekar fortfarande på href=\"#\".",
        },
      ],
    });
    expect(summary).toContain("Min automatiska kontroll hittade en sak som jag inte lyckades rätta");
    expect(summary).toContain("Kvar att rätta: Headerlänkar pekar fortfarande på href=\"#\".");
  });

  it("skips unresolved findings on automatic repair passes", () => {
    const summary = buildTurnSummary({
      generationMode: "followUp",
      repairPassIndex: 1,
      files: [file("app/page.tsx", "fixed")],
      previousFiles: [file("app/page.tsx", "old")],
      unresolvedFindings: [{ id: "footer-dead-links", detail: "Footern har döda länkar." }],
    });
    expect(summary).not.toContain("Min automatiska kontroll");
    expect(summary).not.toContain("Kvar att rätta");
  });

  it("counts in correct Swedish and keeps file names in the details drawer", () => {
    const summary = buildTurnSummary({
      generationMode: "followUp",
      files: [file("app/page.tsx", "new")],
      previousFiles: [file("app/page.tsx", "old")],
      unresolvedFindings: [
        { id: "footer-dead-links", detail: "components/site-footer.tsx: /#filosofi saknar mål" },
        { id: "missing-required-prop", detail: "components/site-header.tsx: knapp utan text." },
        { id: "a", detail: "tredje" },
        { id: "b", detail: "fjärde" },
      ],
    }) as string;
    const [visible, technical] = summary.split("\n\n");
    expect(visible).toContain("hittade 4 saker som jag inte lyckades rätta");
    expect(visible).not.toContain("site-footer");
    expect(technical).toContain(
      "Kvar att rätta: (1) components/site-footer.tsx: /#filosofi saknar mål. (2) components/site-header.tsx: knapp utan text. (3) tredje. Och 1 till.",
    );
  });
});

describe("appendTurnSummary", () => {
  it("appends the summary after a blank line and leaves code untouched", () => {
    const code = '```tsx file="app/page.tsx"\nexport default function Page() {}\n```\n\n';
    const out = appendTurnSummary(code, "Klart — jag har byggt sajten.");
    expect(out).toBe(
      '```tsx file="app/page.tsx"\nexport default function Page() {}\n```\n\nKlart — jag har byggt sajten.\n',
    );
  });

  it("is a no-op for a null summary", () => {
    expect(appendTurnSummary("abc", null)).toBe("abc");
  });
});

const BEFORE = "Jag har byggt en landningssida med hero, tjänster och kontaktformulär.";
const AFTER = "Hör av dig om du vill ändra färgerna eller texterna.";
const EXPLANATION = `${BEFORE}\n\n${AFTER}`;
const SECRET = "SECRET_MARKER=sk_live_should_not_leak";
const WARNING = "Anslutningen bröts innan svaret var klart.";
const FALLBACK = "Klart — jag har byggt en första version av sajten.";

function fence(lang: string, path: string, body: string): string {
  return `\`\`\`${lang} file="${path}"\n${body}\n\`\`\``;
}

function times(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("extractUsefulModelProse", () => {
  it("does not recover file contents after an inline fence inside generated code", () => {
    const raw = `${EXPLANATION}\n\n${fence("tsx", "app/page.tsx", 'const markdownFence = "```";\nconst RAW_FILE_CONTENT = "must stay inside the file";')}`;
    expect(extractUsefulModelProse(raw)).toBe(EXPLANATION);
  });

  it("keeps Swedish paragraphs before and after a closed fence", () => {
    const raw = `${BEFORE}\n\n${fence("tsx", "app/page.tsx", "export default function Page() { return null; }")}\n\n${AFTER}`;
    expect(extractUsefulModelProse(raw)).toBe(EXPLANATION);
  });

  it("drops a closed thinking block and keeps the explanation", () => {
    const plan = "Planera hero, tjänster och formulär utan att visa kedjan. ".repeat(3);
    const raw = `<Thinking>${plan}</Thinking>\n\n${EXPLANATION}`;
    const prose = extractUsefulModelProse(raw);
    expect(prose).toBe(EXPLANATION);
    expect(prose).not.toContain("Planera");
    expect(prose).not.toContain("Thinking");
  });

  it("cuts an open code fence and does not keep its tail", () => {
    const tail = `const OPEN_FENCE_TAIL = ${"x".repeat(80)};`;
    const raw = `${EXPLANATION}\n\n\`\`\`tsx file="app/page.tsx"\n${tail}`;
    const prose = extractUsefulModelProse(raw);
    expect(prose).toBe(EXPLANATION);
    expect(prose).not.toContain("OPEN_FENCE_TAIL");
    expect(hasModelProseSummary(raw)).toBe(true);
  });

  it("cuts a bare stream header and does not treat the long code tail as prose", () => {
    const tail = `const BARE_STREAM_TAIL = ${"y".repeat(160)};`;
    const onlyCode = `tsx file="app/page.tsx"\n${tail}`;
    expect(extractUsefulModelProse(onlyCode)).toBeNull();
    expect(hasModelProseSummary(onlyCode)).toBe(false);

    const withProse = `${EXPLANATION}\n${onlyCode}`;
    const prose = extractUsefulModelProse(withProse);
    expect(prose).toBe(EXPLANATION);
    expect(prose).not.toContain("BARE_STREAM_TAIL");
  });

  it("keeps a Swedish sentence that mentions file=\"…\" mid-line", () => {
    const sentence =
      'Jag la logiken i file="app/page.tsx" så att den körs på servern och inte bara i klienten.';
    expect(extractUsefulModelProse(sentence)).toBe(sentence);
  });

  it("omits an env-file secret from fenced and bare stream tails", () => {
    const fenced = [
      EXPLANATION,
      fence("env", ".env.local", SECRET),
      fence("tsx", "app/page.tsx", "export default function Page() { return null; }"),
    ].join("\n\n");
    const bare = `${BEFORE}\n\nenv file=".env.local"\n${SECRET}\nNEXT_PUBLIC_DEMO=1\n`;
    expect(extractUsefulModelProse(fenced)).toBe(EXPLANATION);
    expect(extractUsefulModelProse(fenced)).not.toContain("SECRET_MARKER");
    expect(extractUsefulModelProse(fenced)).not.toContain("sk_live");
    expect(extractUsefulModelProse(bare)).toBe(BEFORE);
    expect(extractUsefulModelProse(bare)).not.toContain("SECRET_MARKER");
  });
});

describe("composePersistedAssistantContent", () => {
  const repaired = fence("tsx", "src/app/page.tsx", "export default function Page() { return <h1>REPAIRED_FINAL_HERO</h1>; }");
  const original = fence("tsx", "src/app/page.tsx", "export default function Page() { return <h1>ORIGINAL_UNREPAIRED_HERO</h1>; }");

  it("does not repeat final prose or pull raw code back in", () => {
    const extra = "Den här råtexten ska inte läggas till när final redan förklarar.";
    const rebuilt = `${EXPLANATION}\n\n${repaired}`;
    const raw = `${EXPLANATION}\n\n${extra}\n\n${original}`;
    const { content, turnSummary } = composePersistedAssistantContent({
      rawContent: raw,
      rebuiltContent: rebuilt,
      fallbackSummary: FALLBACK,
    });
    expect(turnSummary).toBeNull();
    expect(times(content, EXPLANATION)).toBe(1);
    expect(content).not.toContain(extra);
    expect(content).not.toContain("ORIGINAL_UNREPAIRED_HERO");
    expect(content).toContain("REPAIRED_FINAL_HERO");
    expect(content).not.toContain("Klart — jag har byggt");
  });

  it("keeps protected merge results beside final model prose", () => {
    const receipt = buildTurnSummaryReceipt({
      generationMode: "followUp",
      files: [file("app/page.tsx", "same")],
      previousFiles: [file("app/page.tsx", "same")],
      rejectedStructural: [{ file: "app/page.tsx" }],
    });
    const { content, turnSummary } = composePersistedAssistantContent({
      rawContent: original,
      rebuiltContent: `${EXPLANATION}\n\n${repaired}`,
      ...receipt,
    });
    // Allt backades: orsaken står i klartext, filnamnet i detaljerna.
    expect(turnSummary).toContain("Jag kunde inte genomföra ändringen. Sajten är kvar som förut.");
    expect(turnSummary).toContain("Ändringsskyddet stoppade den för att skydda befintligt innehåll.");
    expect(turnSummary).toContain(`${TURN_SUMMARY_TECHNICAL_PREFIX} Återställda filer: page.tsx.`);
    expect(turnSummary).not.toContain("inga filer behövde ändras");
    expect(content.trimEnd().endsWith(turnSummary as string)).toBe(true);
    expect(times(content, EXPLANATION)).toBe(1);
  });

  it("recovers adequate raw prose once and keeps a stream warning once", () => {
    const raw = appendStreamWarning(
      [
        `<Thinking>${"hemlig kedja ".repeat(8)}</Thinking>`,
        EXPLANATION,
        fence("env", ".env.local", SECRET),
        original,
        `\`\`\`tsx file="app/open.tsx"\nconst OPEN_FENCE_TAIL = ${"z".repeat(40)};`,
      ].join("\n\n"),
      WARNING,
    );
    const { content, turnSummary } = composePersistedAssistantContent({
      rawContent: raw,
      rebuiltContent: repaired,
      fallbackSummary: FALLBACK,
    });
    expect(turnSummary).toBeNull();
    expect(times(content, EXPLANATION)).toBe(1);
    expect(content.startsWith(`${EXPLANATION}\n\n`)).toBe(true);
    expect(content).toContain("REPAIRED_FINAL_HERO");
    expect(content.trimEnd().endsWith(`Varning: ${WARNING}`)).toBe(true);
    expect(times(content, `Varning: ${WARNING}`)).toBe(1);
    expect(content).not.toContain("Klart — jag har byggt");
    expect(content).not.toContain("ORIGINAL_UNREPAIRED_HERO");
    expect(content).not.toContain("SECRET_MARKER");
    expect(content).not.toContain("OPEN_FENCE_TAIL");
    expect(content).not.toContain("hemlig kedja");
  });

  it("appends the fallback once when a long code tail and a warning are not an explanation", () => {
    const raw = appendStreamWarning(
      `tsx file="app/page.tsx"\nconst BARE_STREAM_TAIL = ${"q".repeat(180)};`,
      WARNING,
    );
    const rebuilt = appendStreamWarning(repaired, WARNING);
    const { content, turnSummary } = composePersistedAssistantContent({
      rawContent: raw,
      rebuiltContent: rebuilt,
      fallbackSummary: FALLBACK,
    });
    expect(turnSummary).toBe(FALLBACK);
    expect(times(content, FALLBACK)).toBe(1);
    expect(times(content, `Varning: ${WARNING}`)).toBe(1);
    expect(content.trimEnd().endsWith(`Varning: ${WARNING}`)).toBe(true);
    expect(content).toContain("REPAIRED_FINAL_HERO");
    expect(content).not.toContain("BARE_STREAM_TAIL");
    expect(hasModelProseSummary(raw)).toBe(false);
  });
});

// Plan 2026-12-08 §5.6, D2: the safe default's card is a sentence in the receipt.
describe("capabilities not added (D2)", () => {
  const pages = [file("app/page.tsx", "<main>Hej</main>")];
  const previous = [file("app/page.tsx", "<main>Hej</main>")];
  const changed = [file("app/page.tsx", "<main>Hej igen</main>")];
  const count = (text: string | null, note: string) => (text ?? "").split(note).length - 1;

  it("says the first build is the base, once, and the follow-up that nothing new was added", () => {
    const init = buildTurnSummaryReceipt({ generationMode: "init", files: pages, capabilitiesNotAdded: true });
    expect(count(init.fallbackSummary, CAPABILITIES_NOT_ADDED_NOTE.init)).toBe(1);
    expect(init.fallbackSummary).not.toContain(CAPABILITIES_NOT_ADDED_NOTE.followUp);
    expect(count(init.outcomeSummary, CAPABILITIES_NOT_ADDED_NOTE.init)).toBe(1);

    const followUp = buildTurnSummaryReceipt({
      generationMode: "followUp", files: changed, previousFiles: previous, capabilitiesNotAdded: true,
    });
    expect(count(followUp.fallbackSummary, CAPABILITIES_NOT_ADDED_NOTE.followUp)).toBe(1);
    expect(followUp.fallbackSummary).not.toContain(CAPABILITIES_NOT_ADDED_NOTE.init);
    expect(count(followUp.outcomeSummary, CAPABILITIES_NOT_ADDED_NOTE.followUp)).toBe(1);
  });

  // F1 on #2163: the safe default still adds a clicked block; the receipt
  // must not say that nothing was added next to «Jag lade till byggblocket …».
  it("never says nothing was added when the receipt names a clicked block", () => {
    const followUp = buildTurnSummaryReceipt({
      generationMode: "followUp", files: changed, previousFiles: previous, dossierLabels: ["Karusell"],
      capabilitiesNotAdded: true,
    });
    expect(followUp.fallbackSummary).toContain("Jag lade till byggblocket Karusell.");
    expect(count(followUp.fallbackSummary, CAPABILITIES_NOT_ADDED_NOTE.followUpWithBlocks)).toBe(1);
    expect(count(followUp.outcomeSummary, CAPABILITIES_NOT_ADDED_NOTE.followUpWithBlocks)).toBe(1);
    expect(followUp.fallbackSummary).not.toContain(CAPABILITIES_NOT_ADDED_NOTE.followUp);
    expect(followUp.fallbackSummary).not.toMatch(/nya funktioner lades inte till/);

    const init = buildTurnSummaryReceipt({
      generationMode: "init", files: pages, dossierLabels: ["Karusell"], capabilitiesNotAdded: true,
    });
    expect(init.fallbackSummary).toContain("Den använder byggblocket Karusell.");
    expect(count(init.fallbackSummary, CAPABILITIES_NOT_ADDED_NOTE.init)).toBe(1);
    expect(init.fallbackSummary).not.toMatch(/lades inte till/);
  });

  it("keeps the note next to the model's own explanation, once", () => {
    const receipt = buildTurnSummaryReceipt({
      generationMode: "followUp", files: changed, previousFiles: previous, capabilitiesNotAdded: true,
    });
    const { content } = composePersistedAssistantContent({
      rawContent: "", rebuiltContent: "Jag gjorde rubriken större och bytte färg på knappen.\n\n```tsx file=\"app/page.tsx\"\nx\n```\n",
      ...receipt,
    });
    expect(count(content, CAPABILITIES_NOT_ADDED_NOTE.followUp)).toBe(1);
    expect(hasCapabilitiesNotAddedNote(content)).toBe(true);
  });

  it("leaves the receipt exactly as before without the flag, and on a repair pass", () => {
    const without = buildTurnSummaryReceipt({ generationMode: "followUp", files: changed, previousFiles: previous });
    const flagFalse = buildTurnSummaryReceipt({
      generationMode: "followUp", files: changed, previousFiles: previous, capabilitiesNotAdded: false,
    });
    expect(flagFalse).toEqual(without);
    expect(hasCapabilitiesNotAddedNote(without.fallbackSummary ?? "")).toBe(false);
    const repair = buildTurnSummaryReceipt({
      generationMode: "followUp", repairPassIndex: 1, files: changed, previousFiles: previous, capabilitiesNotAdded: true,
    });
    expect(hasCapabilitiesNotAddedNote(repair.fallbackSummary ?? "")).toBe(false);
  });

  it("uses no internal words", () => {
    for (const note of Object.values(CAPABILITIES_NOT_ADDED_NOTE)) {
      expect(note).not.toMatch(/tolk|interpret|capabilit|förmåg|dossier/i);
    }
  });
});

// L4 PR G: the pin of the base's effect list counts as a guard. A follow-up
// whose only change, to `lib/site-effects.ts`, was put back is its base.
describe("describeRevertedChange with the effect list put back", () => {
  const base = [file("app/page.tsx", "export default function Page() { return <main />; }"),
    file("lib/site-effects.ts", "export const siteEffects = [];")];

  it("reports the base kept, with the note as its reason, said once in the receipt", () => {
    expect(describeRevertedChange({ files: base, previousFiles: base, siteEffectsKept: true }))
      .toEqual({ reason: SITE_EFFECTS_KEPT_NOTE });
    const receipt = buildTurnSummary({ generationMode: "followUp", files: base, previousFiles: base, siteEffectsKept: true }) ?? "";
    expect(receipt).toContain(`Sajten är kvar som förut. ${SITE_EFFECTS_KEPT_NOTE}`);
    expect(receipt.split(SITE_EFFECTS_KEPT_NOTE)).toHaveLength(2);
  });

  it("is no revert when another file was saved, or when nothing was put back", () => {
    const changed = [file("app/page.tsx", "export default function Page() { return <main>Ny</main>; }"), base[1]!];
    expect(describeRevertedChange({ files: changed, previousFiles: base, siteEffectsKept: true })).toBeNull();
    expect(describeRevertedChange({ files: base, previousFiles: base })).toBeNull();
  });
});
