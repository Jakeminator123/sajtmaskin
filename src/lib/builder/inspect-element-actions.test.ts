import { describe, expect, it } from "vitest";
import { buildJsxElementRegistry, matchCapturedElement } from "./jsx-element-registry";
import {
  buildDeleteElementOps,
  buildImageEditOps,
  buildTextEditOps,
  classifyInspectedElement,
  describeInspectQuickEditError,
  validateInspectImageInput,
  validateInspectTextInput,
  type InspectedElement,
} from "./inspect-element-actions";
import type { RepetitionVerdict } from "./element-repetition";

const FILE = "app/page.tsx";

/** Elementet ritas en gång (prövas för sig i element-repetition.test.ts). */
const ONE = (): RepetitionVerdict => ({ kind: "one" });

function element(overrides: Partial<InspectedElement> = {}): InspectedElement {
  return {
    tag: "h1",
    ownText: null,
    text: null,
    src: null,
    childElementCount: 0,
    ...overrides,
  };
}

describe("classifyInspectedElement — text", () => {
  it("skiljer en JSX-literal från en variabelrefererad text", () => {
    const literalFile = [
      "export default function Page() {",
      "  return (",
      "    <section>",
      "      <h1>Välkommen hem</h1>",
      "    </section>",
      "  );",
      "}",
    ].join("\n");
    const variableFile = [
      "export default function Page({ title }: { title: string }) {",
      "  return (",
      "    <section>",
      "      <h1>{title}</h1>",
      "    </section>",
      "  );",
      "}",
    ].join("\n");

    const literal = classifyInspectedElement({
      element: element({ ownText: "Välkommen hem", text: "Välkommen hem" }),
      location: { filePath: FILE, lineNumber: 4 },
      fileContent: literalFile,
      repetitionAt: ONE,
    });
    const fromVariable = classifyInspectedElement({
      element: element({ ownText: "Välkommen hem", text: "Välkommen hem" }),
      location: { filePath: FILE, lineNumber: 4 },
      fileContent: variableFile,
      repetitionAt: ONE,
    });

    expect(literal.editText).toEqual({
      available: true,
      target: {
        filePath: FILE,
        lineNumber: 4,
        find: "Välkommen hem",
        occurrence: 1,
        current: "Välkommen hem",
      },
    });
    expect(fromVariable.editText.available).toBe(false);
    expect(fromVariable.editText).toMatchObject({
      reason: "Texten hämtas från en annan del av koden.",
    });
  });

  it("räknar rätt förekomst när samma text finns flera gånger i filen", () => {
    const file = [
      "export default function Page() {",
      "  return (",
      "    <div>",
      "      <p>Läs mer</p>",
      "      <p>Läs mer</p>",
      "    </div>",
      "  );",
      "}",
    ].join("\n");

    const second = classifyInspectedElement({
      element: element({ tag: "p", ownText: "Läs mer", text: "Läs mer" }),
      location: { filePath: FILE, lineNumber: 5 },
      fileContent: file,
      repetitionAt: ONE,
    });

    expect(second.editText).toMatchObject({
      available: true,
      target: { occurrence: 2, lineNumber: 5 },
    });
  });

  it("erbjuder inte textändring när elementet bara innehåller andra element", () => {
    const file = ["<div>", "  <span>Hej</span>", "</div>"].join("\n");
    const actions = classifyInspectedElement({
      element: element({ tag: "div", text: "Hej", ownText: null, childElementCount: 1 }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: file,
      repetitionAt: ONE,
    });
    expect(actions.editText).toMatchObject({
      available: false,
      reason: "Elementet innehåller andra element i stället för egen text.",
    });
  });

  it("erbjuder ingen åtgärd alls utan träff i koden", () => {
    const actions = classifyInspectedElement({
      element: element({ ownText: "Hej" }),
      location: null,
      fileContent: "<h1>Hej</h1>",
      repetitionAt: ONE,
    });
    expect(actions.editText.available).toBe(false);
    expect(actions.replaceImage.available).toBe(false);
    expect(actions.deleteElement.available).toBe(false);
  });
});

describe("classifyInspectedElement — bild", () => {
  const literalFile = '<img src="/hero.png" alt="Hero" />';
  const expressionFile = "<img src={heroUrl} alt=\"Hero\" />";

  it("tillåter bildbyte när src är en literal", () => {
    const actions = classifyInspectedElement({
      element: element({ tag: "img", src: "/hero.png" }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: literalFile,
      repetitionAt: ONE,
    });
    expect(actions.replaceImage).toMatchObject({
      available: true,
      target: { find: 'src="/hero.png"', currentSrc: "/hero.png", occurrence: 1, quote: '"' },
    });
  });

  it("blockerar bildbyte när src kommer från en variabel", () => {
    const actions = classifyInspectedElement({
      element: element({ tag: "img", src: "/optimized/hero.png" }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: expressionFile,
      repetitionAt: ONE,
    });
    expect(actions.replaceImage).toMatchObject({
      available: false,
      reason: "Bildens adress hämtas från en annan del av koden.",
    });
  });

  it("plockar inte data-src som bildens adress", () => {
    const actions = classifyInspectedElement({
      element: element({ tag: "img", src: "/b.png" }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: '<img data-src="/a.png" src="/b.png" />',
      repetitionAt: ONE,
    });
    expect(actions.replaceImage).toMatchObject({
      available: true,
      target: { find: 'src="/b.png"' },
    });
  });
});

describe("classifyInspectedElement — borttagning", () => {
  it("erbjuder borttagning i en JSX-fil och anger orsak i andra filer", () => {
    const inTsx = classifyInspectedElement({
      element: element({ tag: "section", ownText: "x", text: "x" }),
      location: { filePath: "app/page.tsx", lineNumber: 3 },
      fileContent: "<div>\n  <section>\n    <section>x</section>\n  </section>\n</div>",
      repetitionAt: ONE,
    });
    expect(inTsx.deleteElement).toEqual({
      available: true,
      target: { filePath: "app/page.tsx", lineNumber: 3, tagName: "section" },
    });

    const inCss = classifyInspectedElement({
      element: element({ tag: "section" }),
      location: { filePath: "app/globals.css", lineNumber: 3 },
      fileContent: ".a { color: red }",
      repetitionAt: ONE,
    });
    expect(inCss.deleteElement.available).toBe(false);
  });
});

// Fel 14 (staging 2026-12-10): menyn sa «Vi hittade inte elementet i sidans
// kod» för länkar och knappar fast punkten till Alina hade rätt fil och rad.
// Registret läser `<Link>` som sidans `a` och `<button` ensamt på raden;
// menyn letade bara efter `<a` följt av mellanslag på samma rad.
describe("classifyInspectedElement — samma koppling som punkten till Alina", () => {
  const notFound = { available: false, reason: "Vi hittade inte elementet i sidans kod." };

  it("hittar `<Link>` för sidans `a`, och borttagningen får källans taggnamn", () => {
    const content = [
      "<footer>",
      '  <Link href="/turneringar" className="hover:underline">Turneringar</Link>',
      "</footer>",
    ].join("\n");
    const actions = classifyInspectedElement({
      element: element({ tag: "a", ownText: "Turneringar", text: "Turneringar" }),
      location: { filePath: "components/site-footer.tsx", lineNumber: 2 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(actions.editText).toMatchObject({ available: true, target: { find: "Turneringar", lineNumber: 2 } });
    expect(actions.replaceImage).toEqual({ available: false, reason: "Det här elementet är ingen bild." });
    expect(actions.deleteElement).toEqual({
      available: true,
      target: { filePath: "components/site-footer.tsx", lineNumber: 2, tagName: "Link" },
    });
  });

  it("hittar knappen när attributen står på raderna under `<Button`, och `<Image>` för sidans `img`", () => {
    const content = [
      "{DEMO_TIMES.map((time) => (",
      "  <button",
      "    key={time}",
      '    type="button"',
      "    onClick={(event) => {",
      "      setSelectedTime(time);",
      "    }}",
      '    className="rounded-xl border px-4 py-3"',
      "  >",
      "    {time}",
      "  </button>",
      "))}",
      "<Image",
      '  src="/court-study.svg"',
      '  alt="Bana"',
      "/>",
    ].join("\n");
    const button = classifyInspectedElement({
      element: element({ tag: "button", ownText: "10:30", text: "10:30" }),
      location: { filePath: "components/booking-calendar.tsx", lineNumber: 2 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(button.editText).toEqual({ available: false, reason: "Texten hämtas från en annan del av koden." });
    expect(button.replaceImage).toEqual({ available: false, reason: "Det här elementet är ingen bild." });
    expect(button.deleteElement).toMatchObject({ available: true, target: { tagName: "button" } });

    const image = classifyInspectedElement({
      element: element({ tag: "img", src: "/court-study.svg" }),
      location: { filePath: "components/booking-calendar.tsx", lineNumber: 13 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(image.replaceImage).toMatchObject({ available: true, target: { currentSrc: "/court-study.svg", lineNumber: 13 } });
    expect(image.deleteElement).toMatchObject({ available: true, target: { tagName: "Image" } });
  });

  it("säger fortfarande att elementet saknas när raden har en annan tagg", () => {
    const actions = classifyInspectedElement({
      element: element({ tag: "a", ownText: "Hem", text: "Hem" }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: '<Linked href="/">Hem</Linked>\n<abbr>a</abbr>',
      repetitionAt: ONE,
    });
    expect(actions.editText).toEqual(notFound);
    expect(actions.replaceImage).toEqual(notFound);
    expect(actions.deleteElement).toEqual(notFound);
  });
});

// Granskningen av #2176 (F2): menyns åtgärder skriver kod och får aldrig
// gissa vilken tagg på raden som avses. Registrets kolumn pekar ut taggen;
// utan kolumn måste den vara ensam. `Link` är inte `link`.
describe("classifyInspectedElement — gissar aldrig på en rad med flera taggar", () => {
  const several = {
    available: false,
    reason: "Raden har flera element av samma slag, så vi vet inte vilket du menar. Ändra det i kodvyn i stället.",
  };
  const notFound = { available: false, reason: "Vi hittade inte elementet i sidans kod." };
  const link = (text: string) => element({ tag: "a", ownText: text, text });
  const twoLinks = '<nav><Link href="/">Hem</Link> · <Link href="/om">Om oss</Link></nav>';

  it("två `<Link>` på en rad utan kolumn: inga åtgärder", () => {
    const actions = classifyInspectedElement({
      element: link("Om oss"),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: twoLinks,
      repetitionAt: ONE,
    });
    expect(actions).toEqual({ editText: several, replaceImage: several, deleteElement: several });
  });

  it("två `<Link>` på en rad med kolumn: texten i exakt den taggen, men ingen borttagning", () => {
    const actions = classifyInspectedElement({
      element: link("Om oss"),
      location: { filePath: FILE, lineNumber: 1, column: twoLinks.indexOf('<Link href="/om"') + 1 },
      fileContent: twoLinks,
      repetitionAt: ONE,
    });
    expect(actions.editText).toMatchObject({ available: true, target: { find: "Om oss", occurrence: 1 } });
    // Servern tar den minsta `<Link>` på raden och kan inte ta en kolumn.
    expect(actions.deleteElement).toEqual(several);
  });

  it("`<Link>` före `<a>`: utan kolumn inga åtgärder, med kolumn exakt `<a>`", () => {
    const content = '<p><Link href="/">Hem</Link> eller <a href="tel:1">Ring</a></p>';
    const guessed = classifyInspectedElement({
      element: link("Ring"),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(guessed).toEqual({ editText: several, replaceImage: several, deleteElement: several });
    const exact = classifyInspectedElement({
      element: link("Ring"),
      location: { filePath: FILE, lineNumber: 1, column: content.indexOf("<a ") + 1 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(exact.editText).toMatchObject({ available: true, target: { find: "Ring" } });
    expect(exact.deleteElement).toEqual({ available: true, target: { filePath: FILE, lineNumber: 1, tagName: "a" } });
  });

  it("`<link>` i `<head>` är inte sidans länk", () => {
    const head = classifyInspectedElement({
      element: link("Hem"),
      location: { filePath: "app/layout.tsx", lineNumber: 1 },
      fileContent: '<head><link rel="icon" href="/favicon.svg" /></head>',
      repetitionAt: ONE,
    });
    expect(head).toEqual({ editText: notFound, replaceImage: notFound, deleteElement: notFound });

    // `<link>` och `<Link>` på samma rad: texten är säker, borttagningen inte
    // (servern jämför namnen utan skiftläge).
    const content = '<link rel="icon" href="/favicon.svg" /><Link href="/">Hem</Link>';
    const mixed = classifyInspectedElement({
      element: link("Hem"),
      location: { filePath: "app/layout.tsx", lineNumber: 1 },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(mixed.editText).toMatchObject({ available: true, target: { find: "Hem" } });
    expect(mixed.deleteElement).toEqual(several);
  });

  it("registrets kolumn pekar på samma tagg som menyn tar", () => {
    const content = `<header>\n  ${twoLinks}\n</header>`;
    const match = matchCapturedElement(
      buildJsxElementRegistry([{ name: "page.tsx", path: FILE, type: "file", content }]),
      { tag: "a", text: "Om oss" },
    );
    expect(match?.item).toMatchObject({ lineNumber: 2, column: content.split("\n")[1]!.indexOf('<Link href="/om"') + 1 });
    const actions = classifyInspectedElement({
      element: link("Om oss"),
      location: { filePath: FILE, lineNumber: 2, column: match?.item.column },
      fileContent: content,
      repetitionAt: ONE,
    });
    expect(actions.editText).toMatchObject({ available: true, target: { find: "Om oss", lineNumber: 2 } });
  });

  it("en kolumn som inte pekar på en godtagen tagg ger ingen åtgärd", () => {
    const actions = classifyInspectedElement({
      element: link("Hem"),
      location: { filePath: FILE, lineNumber: 1, column: 2 },
      fileContent: twoLinks,
      repetitionAt: ONE,
    });
    expect(actions).toEqual({ editText: notFound, replaceImage: notFound, deleteElement: notFound });
  });

  it("utan filens innehåll erbjuds ingen borttagning", () => {
    const actions = classifyInspectedElement({
      element: element({ tag: "section" }),
      location: { filePath: FILE, lineNumber: 1 },
      fileContent: null,
      repetitionAt: ONE,
    });
    expect(actions.deleteElement).toEqual({ available: false, reason: "Sidans kod är inte inläst ännu." });
  });
});

describe("op-byggarna", () => {
  it("en literal textändring ger exakt en replace_text mot rätt fil och rad", () => {
    const file = [
      "export default function Page() {",
      "  return (",
      "    <section>",
      "      <h1>Välkommen hem</h1>",
      "    </section>",
      "  );",
      "}",
    ].join("\n");
    const actions = classifyInspectedElement({
      element: element({ ownText: "Välkommen hem", text: "Välkommen hem" }),
      location: { filePath: FILE, lineNumber: 4 },
      fileContent: file,
      repetitionAt: ONE,
    });
    if (!actions.editText.available) throw new Error("förväntade en redigerbar text");

    const ops = buildTextEditOps(actions.editText.target, "  Hej och välkommen  ");

    expect(ops).toEqual([
      {
        kind: "replace_text",
        path: FILE,
        find: "Välkommen hem",
        replace: "Hej och välkommen",
        occurrence: 1,
      },
    ]);
    expect(actions.editText.target.lineNumber).toBe(4);
  });

  it("ger inga ops när texten är oförändrad", () => {
    const ops = buildTextEditOps(
      { filePath: FILE, lineNumber: 4, find: "Hej", occurrence: 1, current: "Hej" },
      "Hej",
    );
    expect(ops).toEqual([]);
  });

  it("byter bildadress med bevarat citattecken", () => {
    const ops = buildImageEditOps(
      {
        filePath: FILE,
        lineNumber: 1,
        find: 'src="/hero.png"',
        occurrence: 1,
        currentSrc: "/hero.png",
        quote: '"',
      },
      "/uploads/ny-bild.png",
    );
    expect(ops).toEqual([
      {
        kind: "replace_text",
        path: FILE,
        find: 'src="/hero.png"',
        replace: 'src="/uploads/ny-bild.png"',
        occurrence: 1,
      },
    ]);
  });

  it("bygger en delete_jsx_node-op för borttagning", () => {
    expect(
      buildDeleteElementOps({ filePath: FILE, lineNumber: 12, tagName: "section" }),
    ).toEqual([{ kind: "delete_jsx_node", path: FILE, lineNumber: 12, tagName: "section" }]);
  });
});

describe("indata-kontroller och felöversättning", () => {
  it("stoppar tecken som skulle göra koden trasig", () => {
    expect(validateInspectTextInput("Helt vanlig text")).toBeNull();
    expect(validateInspectTextInput("Pris < 100")).toBe("Tecknen < > { } går inte att använda här.");
    expect(validateInspectImageInput("", '"')).toBe("Bildadressen kan inte vara tom.");
    expect(validateInspectImageInput('/a"b.png', '"')).toContain("tecken som inte fungerar");
    expect(validateInspectImageInput("/uploads/bild.png", '"')).toBeNull();
  });

  it("översätter serverns avslag till klarspråk", () => {
    expect(describeInspectQuickEditError({ reason: "jsx_delete_unsupported" })).toBe(
      "Det här elementet går inte att ta bort härifrån.",
    );
    expect(describeInspectQuickEditError({ reason: "jsx_delete_unsafe" })).toBe(
      "Borttagningen hade gjort sidan trasig, så den utfördes inte.",
    );
    expect(describeInspectQuickEditError({ error: "HTTP 500" })).toBe("HTTP 500");
  });
});
