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
