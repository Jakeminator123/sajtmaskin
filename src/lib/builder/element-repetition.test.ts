import { describe, expect, it } from "vitest";
import {
  judgeElementRepetition,
  readPageTwins,
  scanJsxStructure,
  sourceRepetitionAt,
  type RepetitionVerdict,
} from "./element-repetition";
import {
  buildDeleteElementOps,
  buildTextEditOps,
  classifyInspectedElement,
  REPETITION_REASONS,
} from "./inspect-element-actions";
import {
  buildJsxElementRegistry,
  matchCapturedElementWithCandidates,
  type CapturedElementHint,
} from "./jsx-element-registry";
import type { FileNode } from "./types";

// Formen är tagen ur R2-sajten på staging 2026-12-11 (STAGINGSKISS2, diffarna
// v2→v3 och v3→v4): «Er del:» står en gång i `process-section.tsx` inuti en
// `.map`, och sidfotens länkar står en gång i `site-footer.tsx` inuti två
// nästlade `.map`. Övriga filer är skrivna i samma stil.
const PROCESS = `const steps = [
  { title: "Första samtalet", company: "Vi lyssnar på vad ni behöver.", visitor: "Berätta om lokalen." },
  { title: "Förslag", company: "Ni får ett skriftligt förslag.", visitor: "Säg till om något saknas." },
  { title: "Uppstart", company: "Vi bokar första passet.", visitor: "Lämna nycklar och larmkod." },
  { title: "Löpande", company: "Samma team varje vecka.", visitor: "Hör av er vid ändringar." },
  { title: "Uppföljning", company: "Vi går igenom kvaliteten.", visitor: "Ge oss era synpunkter." },
];

export function ProcessSection() {
  return (
    <section id="sa-gar-det-till" className="border-t border-border bg-background py-16 md:py-24">
      <div className="mx-auto max-w-6xl px-4 md:px-6">
        <h2 className="font-heading text-3xl md:text-4xl">Så går ett uppdrag till.</h2>
        <ol className="mt-10 grid gap-6 md:grid-cols-5">
          {steps.map(({ title, company, visitor }, index) => (
            <li key={title} className="rounded-lg border border-border bg-card p-5">
              <p className="text-sm text-muted-foreground">Steg {index + 1}</p>
              <h3 className="mt-2 font-heading text-lg">{title}</h3>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{company}</p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                <strong className="font-semibold text-foreground">Er del:</strong> {visitor}
              </p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
`;

const FOOTER_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-sm py-1 text-sm leading-snug text-muted underline-offset-4 hover:text-primary-foreground hover:underline";

const FOOTER = `import Link from "next/link";

const columns = [
  { title: "Tjänster", links: [
    { href: "/tjanster", label: "Tjänster" },
    { href: "/tjanster#fonster", label: "Fönsterputs" },
    { href: "/tjanster#kontor", label: "Kontorsstäd" },
  ] },
  { title: "Bra att veta", links: [
    { href: "/vilka-vi-hjalper", label: "Vilka vi hjälper" },
    { href: "/bra-att-ha-tankt-pa", label: "Bra att ha tänkt på" },
    { href: "/boka", label: "Boka ett första samtal" },
  ] },
  { title: "Företaget", links: [
    { href: "/om-oss", label: "Om oss" },
    { href: "/kontakt", label: "Kontakt" },
    { href: "/integritet", label: "Integritet" },
  ] },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-primary text-primary-foreground">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 md:grid-cols-3 md:px-6">
        {columns.map((column) => (
          <div key={column.title}>
            <h2 className="text-sm font-semibold uppercase tracking-wide">{column.title}</h2>
            <ul className="mt-4 space-y-1">
              {column.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="${FOOTER_LINK_CLASS}"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <nav aria-label="Genvägar" className="flex gap-4 px-4 pb-6">
        <Link href="#top" className="text-sm hover:underline">Till början</Link>
        <Link href="/kontakt" className="text-sm hover:underline">Skriv till oss</Link>
      </nav>
    </footer>
  );
}
`;

const HERO = `"use client";

import Image from "next/image";
import { useState } from "react";

export function Hero({ open }: { open: boolean }) {
  const [shown] = useState<string[]>([]);
  const total = shown.length > 0 ? shown.length / 2 : 0;
  return (
    <section className="hero">
      <h1 className="font-heading text-5xl">Städning som syns</h1>
      <Image src="/hero.jpg" alt="Ett nystädat kontor" width={1200} height={800} className="hero-image" />
      {open && <p className="notice">Vi har öppet i dag</p>}
      {total > 1 ? <span className="count">{total}</span> : null}
      <a href="#bokning" className="hero-link">Boka ett första samtal</a>
    </section>
  );
}
`;

const CARD = `import Link from "next/link";

export function Card({ title }: { title: string }) {
  return (
    <article className="card">
      <h3 className="card-title">{title}</h3>
      <Link href="/tjanster" className="card-link">Läs mer</Link>
    </article>
  );
}

Card.displayName = "Card";
`;

const GALLERY = `const photos = [{ src: "/a.jpg", alt: "A" }, { src: "/b.jpg", alt: "B" }];

const renderBadge = (label: string) => <span className="badge">Nyhet</span>;

export default function Gallery() {
  const rows = [];
  for (const photo of photos) {
    rows.push(<p className="caption">Foto</p>);
  }
  return (
    <div className="gallery">
      {photos.map((photo) => (
        <figure key={photo.src} className="frame">
          <img src="/ram.png" alt="" className="ram" />
          <img src={photo.src} alt={photo.alt} className="photo" />
        </figure>
      ))}
      {["Ny", "Populär"].map(renderBadge)}
      {rows}
    </div>
  );
}
`;

const PAGE = `import { Hero } from "@/components/hero";
import { ProcessSection } from "../components/process-section";
import { Card as Kort } from "@/components/card";
import Gallery from "@/components/gallery";

export default function Page() {
  return (
    <main>
      <Hero open />
      <ProcessSection />
      <div className="grid">
        <Kort title="Kontor" />
        <Kort title="Trapphus" />
        <Kort title="Fönster" />
      </div>
      <Gallery />
    </main>
  );
}
`;

const LAYOUT = `import { SiteFooter } from "@/components/site-footer";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body>
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
`;

const PRODUCT = `export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return (
    <main>
      <p className="eyebrow">Produkt</p>
      <h1>{slug}</h1>
    </main>
  );
}
`;

function file(path: string, content: string): FileNode {
  return { name: path.split("/").pop() ?? path, path, type: "file", content };
}

const SITE: FileNode[] = [
  file("app/layout.tsx", LAYOUT),
  file("app/page.tsx", PAGE),
  file("app/produkter/[slug]/page.tsx", PRODUCT),
  file("components/process-section.tsx", PROCESS),
  file("components/site-footer.tsx", FOOTER),
  file("components/hero.tsx", HERO),
  file("components/card.tsx", CARD),
  file("components/gallery.tsx", GALLERY),
  file("lib/types.ts", "export type Pair<T> = { a: T; b: Array<T> };\nexport const twice = <T,>(x: T) => [x, x];\n"),
];

type PageFacts = { ownText?: string | null; src?: string | null; childElementCount?: number; twins?: unknown };

/** Samma kedja som i PreviewPanel: registret → plats → menyn med källprov och sidprov. */
function menuFor(hint: CapturedElementHint & { tag: string }, page: PageFacts = {}, files: FileNode[] = SITE) {
  const registry = buildJsxElementRegistry(files);
  const { match } = matchCapturedElementWithCandidates(registry, hint);
  const location = match
    ? { filePath: match.item.filePath, lineNumber: match.item.lineNumber,
      ...(match.item.column !== undefined && { column: match.item.column }) }
    : null;
  const fileContent = location ? files.find((node) => node.path === location.filePath)?.content ?? null : null;
  const element = {
    tag: hint.tag,
    ownText: page.ownText === undefined ? (hint.text ?? null) : page.ownText,
    text: hint.text ?? null,
    src: page.src ?? null,
    childElementCount: page.childElementCount ?? 0,
  };
  const judged = classifyInspectedElement({
    element, location, fileContent,
    repetitionAt: (index) => judgeElementRepetition({
      files, registry, filePath: location?.filePath ?? "", index,
      element: { tag: hint.tag, className: hint.className, twins: page.twins },
    }),
  });
  // Som före rättningen: menyn frågade aldrig om elementet ritas flera gånger.
  const before = classifyInspectedElement({ element, location, fileContent, repetitionAt: () => ({ kind: "one" }) });
  return { match, location, actions: judged, before };
}

function allDenied(actions: ReturnType<typeof classifyInspectedElement>, reason: string) {
  expect(actions.editText).toEqual({ available: false, reason });
  expect(actions.replaceImage).toEqual({ available: false, reason });
  expect(actions.deleteElement).toEqual({ available: false, reason });
}

const ER_DEL = { tag: "strong", className: "font-semibold text-foreground", text: "Er del:" };
const FOOTER_LINK = { tag: "a", className: FOOTER_LINK_CLASS, text: "Bra att ha tänkt på" };

describe("staging 2026-12-11: ett element i en lista ändrades för alla", () => {
  it("(b) «Ändra texten» på det fjärde «Er del:» ändrade mallen, alltså alla fem", () => {
    const { location, actions, before } = menuFor(ER_DEL, { twins: { count: 5, index: 4 } });
    expect(location?.filePath).toBe("components/process-section.tsx");
    // Felet: menyn erbjöd textändringen, och ändringen träffar den enda
    // förekomsten i filen, inuti `steps.map(…)`.
    expect(before.editText.available).toBe(true);
    if (!before.editText.available) return;
    expect(PROCESS.split("Er del:")).toHaveLength(2);
    expect(buildTextEditOps(before.editText.target, "Er insats:")).toEqual([
      { kind: "replace_text", path: "components/process-section.tsx", find: "Er del:", replace: "Er insats:", occurrence: 1 },
    ]);
    // Rättat: alla tre nekas med ett sant besked, och Alina får antal och plats.
    allDenied(actions, REPETITION_REASONS.listShown);
    expect(actions.repetition).toEqual({ kind: "several", reason: "list", count: 5, index: 4 });
  });

  it("(c) «Ta bort» på en sidfotslänk tog bort mallen, alltså alla nio, fast «Ändra texten» var gråad", () => {
    const { location, actions, before } = menuFor(FOOTER_LINK, { twins: { count: 9, index: 5 } });
    expect(location?.filePath).toBe("components/site-footer.tsx");
    // Felet och inkonsekvensen: texten nekad, borttagningen öppen.
    expect(before.editText).toEqual({ available: false, reason: "Texten hämtas från en annan del av koden." });
    expect(before.deleteElement.available).toBe(true);
    if (!before.deleteElement.available) return;
    expect(buildDeleteElementOps(before.deleteElement.target)).toEqual([
      { kind: "delete_jsx_node", path: "components/site-footer.tsx", lineNumber: location!.lineNumber, tagName: "Link" },
    ]);
    allDenied(actions, REPETITION_REASONS.listShown);
    expect(actions.repetition).toEqual({ kind: "several", reason: "list", count: 9, index: 5 });
  });

  it("äldre förhandsvisning utan sidans räkning: nekas med beskedet som stämmer också för en lista med en post", () => {
    allDenied(menuFor(ER_DEL).actions, REPETITION_REASONS.list);
    allDenied(menuFor(FOOTER_LINK, { twins: { count: 1, index: 1 } }).actions, REPETITION_REASONS.list);
    expect(menuFor(FOOTER_LINK).actions.repetition).toEqual({ kind: "several", reason: "list", count: null, index: null });
  });
});

describe("källprovet och sidprovet", () => {
  it("ett ensamt element fungerar som förut för alla tre åtgärderna", () => {
    const heading = menuFor({ tag: "h1", className: "font-heading text-5xl", text: "Städning som syns" }, { twins: { count: 1, index: 1 } });
    expect(heading.actions.repetition).toEqual({ kind: "one" });
    expect(heading.actions.editText).toEqual(heading.before.editText);
    expect(heading.actions.editText.available).toBe(true);
    expect(heading.actions.deleteElement).toEqual(heading.before.deleteElement);
    expect(heading.actions.deleteElement.available).toBe(true);

    const src = "/_next/image?url=%2Fhero.jpg&w=3840&q=75";
    const image = menuFor({ tag: "img", className: "hero-image", alt: "Ett nystädat kontor", src }, { src });
    expect(image.actions.replaceImage.available).toBe(true);
    expect(image.actions.replaceImage).toEqual(image.before.replaceImage);
    expect(image.actions.deleteElement.available).toBe(true);

    // Äldre förhandsvisning (ingen räkning): källan räcker.
    expect(menuFor({ tag: "a", className: "hero-link", text: "Boka ett första samtal" }).actions.editText.available).toBe(true);
  });

  it("en bild i en lista: «Byt bild» nekas också när adressen är fast", () => {
    const { actions, before } = menuFor({ tag: "img", className: "ram", alt: "", src: "/ram.png" }, { src: "/ram.png", twins: { count: 2, index: 2 } });
    expect(before.replaceImage.available).toBe(true);
    allDenied(actions, REPETITION_REASONS.listShown);
  });

  it("en komponent som används på tre ställen (importerad under annat namn)", () => {
    const { actions } = menuFor({ tag: "a", className: "card-link", text: "Läs mer" }, { twins: { count: 3, index: 2 } });
    allDenied(actions, REPETITION_REASONS.component);
    expect(actions.repetition).toEqual({ kind: "several", reason: "component", count: 3, index: 2 });
  });

  it("villkorlig rendering och villkorsuttryck är ingen upprepning", () => {
    const notice = menuFor({ tag: "p", className: "notice", text: "Vi har öppet i dag" });
    expect(notice.actions.repetition).toEqual({ kind: "one" });
    expect(notice.actions.editText.available).toBe(true);
    expect(notice.actions.deleteElement.available).toBe(true);
  });

  it("nästlad `.map`, `.map(namngiven)` och `for`-loop räknas som listor", () => {
    const at = (path: string, needle: string) => sourceRepetitionAt(SITE as never, path, (SITE.find((node) => node.path === path)!.content ?? "").indexOf(needle));
    expect(at("components/site-footer.tsx", "<Link\n")).toEqual({ kind: "several", reason: "list" });
    expect(at("components/gallery.tsx", '<span className="badge"')).toEqual({ kind: "several", reason: "list" });
    expect(at("components/gallery.tsx", '<p className="caption"')).toEqual({ kind: "several", reason: "list" });
    // Utanför listan i samma fil.
    expect(at("components/site-footer.tsx", '<Link href="#top"')).toEqual({ kind: "single" });
    expect(at("components/gallery.tsx", '<div className="gallery"')).toEqual({ kind: "single" });
  });

  it("en sida under en dynamisk adress ritar flera sidor", () => {
    const { actions } = menuFor({ tag: "p", className: "eyebrow", text: "Produkt" });
    allDenied(actions, REPETITION_REASONS.page);
  });

  it("handskrivna likadana syskon nekas inte: sidan ser två, källan har två", () => {
    const { actions } = menuFor({ tag: "a", className: "text-sm hover:underline", text: "Till början" }, { twins: { count: 2, index: 1 } });
    expect(actions.repetition).toEqual({ kind: "one" });
    expect(actions.editText.available).toBe(true);
    expect(actions.deleteElement.available).toBe(true);
  });

  it("källan säger ett men sidan ser fler likadana än källan kan rita: okänt, alla nekas", () => {
    const { actions } = menuFor({ tag: "a", className: "text-sm hover:underline", text: "Till början" }, { twins: { count: 3, index: 1 } });
    allDenied(actions, REPETITION_REASONS.unknown);
    expect(actions.repetition).toEqual({ kind: "unknown", count: 3, index: 1 });
  });

  it("ett element i en funktion som inte går att följa (en återkallning i ett anrop) är okänt", () => {
    // Som Koikos `components/shop.tsx:120`: en länk i en notis som visas vid klick.
    const content = [
      "import { toast } from \"sonner\";",
      "export default function Page() {",
      "  return (",
      "    <button",
      "      onClick={() => {",
      "        toast(\"Klart\", {",
      "          description: <a href=\"/varukorg\" className=\"quiet\">Visa varukorg</a>,",
      "        });",
      "      }}",
      "    >",
      "      Köp",
      "    </button>",
      "  );",
      "}",
    ].join("\n");
    const files = [file("app/page.tsx", content)];
    expect(sourceRepetitionAt(files as never, "app/page.tsx", content.indexOf("<a "))).toEqual({ kind: "unknown" });
    expect(sourceRepetitionAt(files as never, "app/page.tsx", content.indexOf("<button"))).toEqual({ kind: "single" });
    const { actions } = menuFor({ tag: "a", className: "quiet", text: "Visa varukorg" }, {}, files);
    allDenied(actions, REPETITION_REASONS.unknown);
  });

  it("en fil som inte går att läsa ger okänt, aldrig ett", () => {
    const broken = "export default function Page() {\n  return <div className=\"x\"><p>Hej</div>;\n}\n";
    const files = [file("app/page.tsx", broken)];
    expect(scanJsxStructure(broken)).toBeNull();
    expect(sourceRepetitionAt(files as never, "app/page.tsx", broken.indexOf("<p>"))).toEqual({ kind: "unknown" });
  });

  it("en komponent som bara används en gång i en lista i en annan fil räknas som lista", () => {
    const files = [
      file("app/page.tsx", "import { Row } from \"@/components/row\";\nconst rows = [1, 2];\nexport default function Page() {\n  return <ul>{rows.map((n) => <Row key={n} />)}</ul>;\n}\n"),
      file("components/row.tsx", "export function Row() {\n  return <li className=\"row\">Rad</li>;\n}\n"),
    ];
    const content = files[1]!.content!;
    expect(sourceRepetitionAt(files as never, "components/row.tsx", content.indexOf("<li"))).toEqual({ kind: "several", reason: "list" });
  });

  it("en komponent som ingen fil använder går inte att följa: okänt", () => {
    const files = [file("components/lonely.tsx", "export function Lonely() {\n  return <p className=\"x\">Ensam</p>;\n}\n")];
    expect(sourceRepetitionAt(files as never, "components/lonely.tsx", files[0]!.content!.indexOf("<p"))).toEqual({ kind: "unknown" });
  });

  it("en sida som också importeras av en annan sida ritas två gånger", () => {
    const files = [
      file("app/om/page.tsx", "export default function Om() {\n  return <h1 className=\"t\">Om oss</h1>;\n}\n"),
      file("app/page.tsx", "import Om from \"./om/page\";\nexport default function Page() {\n  return <main><Om /></main>;\n}\n"),
    ];
    expect(sourceRepetitionAt(files as never, "app/om/page.tsx", files[0]!.content!.indexOf("<h1"))).toEqual({ kind: "several", reason: "component" });
  });

  it("generiska typer, reguljära uttryck och mallsträngar stör inte läsningen", () => {
    const content = [
      "\"use client\";",
      "import { useState } from \"react\";",
      "const EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;",
      "type Props = { onPick: (value: string) => void; items: Array<{ id: string }> };",
      "export default function Form({ onPick, items }: Props) {",
      "  const [value, setValue] = useState<string>(\"\");",
      "  const ok = EMAIL.test(value) && value.length < 80 && items.length > 0;",
      "  const label = `Skicka ${ok ? `nu` : \"senare\"}`;",
      "  return (",
      "    <form className=\"form\" onSubmit={(event): void => { event.preventDefault(); onPick(value); }}>",
      "      {/* Kunden skriver sin e-post här { } */}",
      "      <label className=\"label\">Don't forget: e-post &amp; namn</label>",
      "      <button className=\"send\" type=\"submit\">{label}</button>",
      "    </form>",
      "  );",
      "}",
    ].join("\n");
    const files = [file("app/kontakt/page.tsx", content)];
    expect(scanJsxStructure(content)).not.toBeNull();
    expect(sourceRepetitionAt(files as never, "app/kontakt/page.tsx", content.indexOf("<label"))).toEqual({ kind: "single" });
    expect(sourceRepetitionAt(files as never, "app/kontakt/page.tsx", content.indexOf("<button"))).toEqual({ kind: "single" });
    expect(scanJsxStructure(SITE.find((node) => node.path === "lib/types.ts")!.content!, { jsx: false })).not.toBeNull();
  });

  it("platsen måste vara en JSX-tagg som läsningen såg", () => {
    expect(sourceRepetitionAt(SITE as never, "components/hero.tsx", 3)).toEqual({ kind: "unknown" });
    expect(sourceRepetitionAt(SITE as never, "lib/types.ts", 0)).toEqual({ kind: "unknown" });
  });
});

describe("readPageTwins: bryggans räkning är opålitlig", () => {
  it.each([
    [{ count: 5, index: 4 }, { count: 5, index: 4 }],
    [{ count: 1, index: 1 }, { count: 1, index: 1 }],
    [{ count: 5, index: 6 }, null],
    [{ count: 0, index: 0 }, null],
    [{ count: 2.5, index: 1 }, null],
    [{ count: "5", index: 1 }, null],
    [{ count: 20_000, index: 1 }, null],
    [null, null],
    ["5/4", null],
  ])("%j → %j", (value, expected) => {
    expect(readPageTwins(value)).toEqual(expected);
  });

  it("en ogiltig räkning är samma sak som ingen räkning", () => {
    const registry = buildJsxElementRegistry(SITE);
    const content = PROCESS;
    const judge = (twins: unknown): RepetitionVerdict => judgeElementRepetition({
      files: SITE as never, registry, filePath: "components/process-section.tsx", index: content.indexOf("<strong"),
      element: { tag: "strong", className: ER_DEL.className, twins },
    });
    expect(judge({ count: 5, index: 9 })).toEqual(judge(undefined));
    expect(judge(undefined)).toEqual({ kind: "several", reason: "list", count: null, index: null });
  });
});

describe("samma bedömning för alla tre åtgärderna (2d)", () => {
  it("en text som skiljer sig från sidans nekar också borttagningen (förut bara textändringen)", () => {
    const { actions } = menuFor({ tag: "h1", className: "font-heading text-5xl", text: "Städning som syns" }, { ownText: "Städning som märks" });
    allDenied(actions, "Texten på skärmen ser inte likadan ut som i koden.");
  });

  it("en text som bryggan kortat pekar ut elementet: borttagningen står kvar, textrutan nekas", () => {
    const long = `${"Vi städar kontor och trapphus i hela kommunen ".repeat(10).trim()}.`;
    const content = `export default function Page() {\n  return <p className="lead">${long}</p>;\n}\n`;
    const files = [file("app/page.tsx", content)];
    const cut = long.slice(0, 400);
    const { actions } = menuFor({ tag: "p", className: "lead", text: long.slice(0, 160) }, { ownText: cut }, files);
    expect(actions.deleteElement.available).toBe(true);
    expect(actions.editText).toEqual({
      available: false,
      reason: "Texten är för lång för att ändras här. Skicka punkten till chatten och be Alina ändra den.",
    });
    // Kortad men inte början av källans text: ett annat element.
    const other = menuFor({ tag: "p", className: "lead", text: long.slice(0, 160) }, { ownText: `X${cut.slice(1)}` }, files);
    allDenied(other.actions, "Texten på skärmen ser inte likadan ut som i koden.");
  });

  it("en bild som säkert är en annan än källans nekar alla tre", () => {
    const { actions } = menuFor({ tag: "img", className: "hero-image", alt: "Ett nystädat kontor" }, { src: "/_next/image?url=%2Fannan.jpg&w=3840&q=75" });
    allDenied(actions, "Bilden på skärmen är inte samma som i koden.");
  });
});

// Mutationsprovet (LISTPEK) visade att de här gränserna saknade test.
describe("källprovets gränser: okänt när användningen inte går att följa", () => {
  const BADGE = "export function Badge() {\n  return <span className=\"badge\">Ny</span>;\n}\n";
  const badgeAt = (files: FileNode[]) =>
    sourceRepetitionAt(files as never, "components/badge.tsx", BADGE.indexOf("<span"));
  const page = (body: string, imports = "import { Badge } from \"@/components/badge\";\n") =>
    file("app/page.tsx", `${imports}export default function Page() {\n${body}\n}\n`);

  it("en komponent som används en gång är ett, två gånger är flera", () => {
    expect(badgeAt([file("components/badge.tsx", BADGE), page("  return <main><Badge /></main>;")]))
      .toEqual({ kind: "single" });
    expect(badgeAt([file("components/badge.tsx", BADGE), page("  return <main><Badge /><Badge /></main>;")]))
      .toEqual({ kind: "several", reason: "component" });
  });

  it("en komponent som också används som värde är okänd", () => {
    expect(badgeAt([file("components/badge.tsx", BADGE),
      page("  const Icon = Badge;\n  return <main><Badge /><Icon /></main>;")])).toEqual({ kind: "unknown" });
  });

  it("en komponent som ritar sig själv är okänd", () => {
    const tree = "export function Tree({ depth }: { depth: number }) {\n  return <div className=\"node\">{depth > 0 && <Tree depth={depth - 1} />}</div>;\n}\n";
    const files = [file("components/tree.tsx", tree),
      file("app/page.tsx", "import { Tree } from \"@/components/tree\";\nexport default function Page() {\n  return <Tree depth={2} />;\n}\n")];
    expect(sourceRepetitionAt(files as never, "components/tree.tsx", tree.indexOf("<div"))).toEqual({ kind: "unknown" });
  });

  it("namnrymdsimport, vidareexport och dynamisk import är okända, också bredvid en vanlig användning", () => {
    // Om-sidan använder komponenten en gång på vanligt sätt; utan den andra
    // sidan vore den ett.
    const om = file("app/om/page.tsx", "import { Badge } from \"@/components/badge\";\nexport default function Om() {\n  return <aside><Badge /></aside>;\n}\n");
    expect(badgeAt([file("components/badge.tsx", BADGE), om])).toEqual({ kind: "single" });
    expect(badgeAt([file("components/badge.tsx", BADGE), om,
      page("  return <main><UI.Badge /></main>;", "import * as UI from \"@/components/badge\";\n")])).toEqual({ kind: "unknown" });
    expect(badgeAt([file("components/badge.tsx", BADGE), om,
      file("components/index.ts", "export { Badge } from \"./badge\";\n"),
      page("  return <main><Badge /></main>;", "import { Badge } from \"@/components\";\n")])).toEqual({ kind: "unknown" });
    expect(badgeAt([file("components/badge.tsx", BADGE), om,
      page("  return <main><Badge /></main>;", "import dynamic from \"next/dynamic\";\nconst Badge = dynamic(() => import(\"@/components/badge\"));\n")]))
      .toEqual({ kind: "unknown" });
  });

  it("en fil som importerar komponenten men inte går att läsa gör den okänd", () => {
    const broken = file("app/om/page.tsx", "import { Badge } from \"@/components/badge\";\nexport default function Om() {\n  return <div><Badge /></span>;\n}\n");
    expect(badgeAt([file("components/badge.tsx", BADGE), page("  return <main><Badge /></main>;"), broken]))
      .toEqual({ kind: "unknown" });
  });

  it("en plats som inte är en tagg (typargument i komponenten) är okänd", () => {
    const content = SITE.find((node) => node.path === "components/hero.tsx")!.content!;
    expect(sourceRepetitionAt(SITE as never, "components/hero.tsx", content.indexOf("<string[]>"))).toEqual({ kind: "unknown" });
    expect(sourceRepetitionAt(SITE as never, "components/hero.tsx", content.indexOf("<h1"))).toEqual({ kind: "single" });
  });

  it("flatMap, forEach, reduce, Array.from och for utan klamrar är listor; satsen efter loopen är det inte", () => {
    const content = [
      "const items = [\"a\", \"b\"];",
      "export default function Page() {",
      "  const out = [];",
      "  items.forEach((x) => out.push(<li className=\"each\" key={x}>{x}</li>));",
      "  for (const x of items) out.push(<li className=\"loop\" key={x}>{x}</li>);",
      "  const all = items.reduce((acc, x) => [...acc, <li className=\"acc\" key={x}>{x}</li>], []);",
      "  return (",
      "    <ul className=\"after\">",
      "      {items.flatMap((x) => [<li className=\"flat\" key={x}>{x}</li>])}",
      "      {Array.from({ length: 3 }, (_, i) => <li className=\"dot\" key={i} />)}",
      "      {out}{all}",
      "    </ul>",
      "  );",
      "}",
    ].join("\n");
    const files = [file("app/page.tsx", content)];
    const at = (needle: string) => sourceRepetitionAt(files as never, "app/page.tsx", content.indexOf(needle));
    for (const cls of ["each", "loop", "acc", "flat", "dot"]) {
      expect(at(`<li className="${cls}"`), cls).toEqual({ kind: "several", reason: "list" });
    }
    expect(at("<ul")).toEqual({ kind: "single" });
  });
});

describe("kortad text räknas bara vid bryggans tak", () => {
  const DIFFERS = "Texten på skärmen ser inte likadan ut som i koden.";
  it("en kort början av källans text är en annan text, inte en kortad", () => {
    const { actions } = menuFor({ tag: "h1", className: "font-heading text-5xl", text: "Städning som syns" }, { ownText: "Städning" });
    allDenied(actions, DIFFERS);
  });

  it("egen text kortas vid 400 tecken, inte vid 160", () => {
    const long = `${"Vi städar kontor och trapphus i hela kommunen ".repeat(7).trim()}.`;
    const content = `export default function Page() {\n  return <p className="lead">${long}</p>;\n}\n`;
    const files = [file("app/page.tsx", content)];
    const { actions } = menuFor({ tag: "p", className: "lead", text: long.slice(0, 160) }, { ownText: long.slice(0, 200) }, files);
    allDenied(actions, DIFFERS);
  });
});
