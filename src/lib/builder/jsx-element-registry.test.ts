import { describe, expect, it } from "vitest";
import { buildJsxElementRegistry, matchCapturedElement } from "./jsx-element-registry";

// ALINAPEK3 (staging 2026-12-10, fel 4): knappen «Se lediga lektionstider» är
// `<Button asChild><Link>` i app/page.tsx. Registret ser bara gemena taggar,
// så den enda `<a>` det kände till var skiplänken i app/layout.tsx. Den vann
// på tagg och delade klasser, och bron och byggmotorn fick fel källfil.
const files = [
  {
    name: "layout.tsx", path: "app/layout.tsx", type: "file" as const,
    content: [
      "<body>",
      "  <a",
      '    href="#innehall"',
      '    className="fixed top-2 left-4 rounded-md bg-primary px-4 py-3 text-primary-foreground"',
      "  >",
      "    Hoppa till innehållet",
      "  </a>",
      "</body>",
    ].join("\n"),
  },
  {
    name: "page.tsx", path: "app/page.tsx", type: "file" as const,
    content: [
      '<Button asChild className="mt-6 rounded-lg px-[23px] font-semibold">',
      '  <Link href="/boka">',
      "    Se lediga lektionstider <ArrowRight aria-hidden=\"true\" />",
      "  </Link>",
      "</Button>",
      '<a href="/kontakt" className="rounded-md bg-primary px-4">Kontakta oss</a>',
    ].join("\n"),
  },
];

describe("matchCapturedElement", () => {
  const registry = buildJsxElementRegistry(files);
  const button = {
    tag: "a", id: null, text: "Se lediga lektionstider",
    className: "inline-flex rounded-lg bg-primary px-[23px] font-semibold text-primary-foreground",
  };

  it("pekar inte på ett element med annan synlig text, hellre ingen källfil än fel", () => {
    expect(matchCapturedElement(registry, button)).toBeNull();
  });

  it("hittar fortfarande elementet när texten stämmer", () => {
    const match = matchCapturedElement(registry, { tag: "a", text: "Kontakta oss", className: "rounded-md bg-primary px-4" });
    expect(match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 6 });
  });

  it("matchar på klasser när källan inte har någon statisk text", () => {
    const dynamic = buildJsxElementRegistry([{
      name: "nav.tsx", path: "components/nav.tsx", type: "file" as const,
      content: '<a href={item.href} className="nav-link active">{item.label}</a>',
    }]);
    expect(matchCapturedElement(dynamic, { tag: "a", text: "Om oss", className: "nav-link active" })?.item.filePath)
      .toBe("components/nav.tsx");
  });
});

// MERGEVAKT-2161 F1: ett element vars innehåll börjar med ett ostängt uttryck
// fick koden som «text» och hoppades över, så ett liknande rutnät i en annan
// fil vann (components/team.tsx:2 i stället för components/services.tsx:2).
describe("matchCapturedElement med uttryck, id och entiteter", () => {
  const file = (path: string, content: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: content.join("\n"),
  });

  it("ett rutnät som börjar med .map pekar på sin egen fil, inte ett liknande rutnät", () => {
    const registry = buildJsxElementRegistry([
      file("components/services.tsx", [
        '<section id="tjanster">',
        '  <div className="grid gap-6 md:grid-cols-3 lg:gap-8">',
        "    {services.map((service) => (",
        '      <article key={service.title}>{service.title}</article>',
        "    ))}",
        "  </div>",
        "</section>",
      ]),
      file("components/team.tsx", [
        "<section>",
        '  <div className="grid gap-6 md:grid-cols-3">',
        '    <article>Anna</article>',
        "  </div>",
        "</section>",
      ]),
    ]);
    const grid = registry.find((item) => item.filePath === "components/services.tsx" && item.tag === "div");
    expect(grid?.text).toBeNull();
    const match = matchCapturedElement(registry, {
      tag: "div", text: "Webbdesign Sökmotoroptimering Hosting", className: "grid gap-6 md:grid-cols-3 lg:gap-8",
    });
    expect(match?.item).toMatchObject({ filePath: "components/services.tsx", lineNumber: 2 });
  });

  it("behåller statisk text före ett ostängt uttryck", () => {
    const [item] = buildJsxElementRegistry([file("app/p.tsx", ['<p className="lead">Hej {visa && <b>du</b>}</p>'])]);
    expect(item?.text).toBe("Hej");
  });

  it("hoppar aldrig över ett element vars id stämmer, även när texten bytts när sidan körs", () => {
    const registry = buildJsxElementRegistry([
      file("components/hours.tsx", ['<span id="oppettider" className="badge">Laddar…</span>']),
      file("components/footer.tsx", ['<span className="badge">Öppet nu</span>']),
    ]);
    const match = matchCapturedElement(registry, { tag: "span", id: "oppettider", text: "Öppet nu", className: "badge" });
    expect(match?.item.filePath).toBe("components/hours.tsx");
  });

  it("läser &nbsp; som mellanslag", () => {
    const registry = buildJsxElementRegistry([
      file("app/page.tsx", ['<a href="/boka" className="btn">Boka&nbsp;nu</a>']),
      file("components/header.tsx", ['<a href="/boka" className="btn">Boka</a>']),
    ]);
    const match = matchCapturedElement(registry, { tag: "a", text: "Boka nu", className: "btn" });
    expect(match?.item.filePath).toBe("app/page.tsx");
  });
});
