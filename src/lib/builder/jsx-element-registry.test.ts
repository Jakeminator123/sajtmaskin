import { describe, expect, it } from "vitest";
import {
  buildJsxElementRegistry,
  focusPointSourceFields,
  matchCapturedElement,
  matchCapturedElementWithCandidates,
  sourceTagNames,
} from "./jsx-element-registry";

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
    className: "inline-flex mt-6 rounded-lg bg-primary px-[23px] font-semibold text-primary-foreground",
  };

  // ALINAPEK4: `<Link>` räknas nu som `a`, så knappen hittas i sin egen fil.
  it("pekar på knappens `<Link>` i app/page.tsx, inte skiplänken i app/layout.tsx", () => {
    expect(matchCapturedElement(registry, button)?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 2 });
  });

  it("pekar inte på ett element med annan synlig text, hellre ingen källfil än fel", () => {
    expect(matchCapturedElement(registry, { ...button, text: "Boka en provlektion" })).toBeNull();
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

  // MERGEVAKT-2161 N2: undantaget gäller bara ett id som faktiskt stämmer.
  it("ger inte undantaget för id när markeringens id inte stämmer med elementets", () => {
    const registry = buildJsxElementRegistry([
      file("components/hours.tsx", ['<span id="oppettider" className="badge">Laddar…</span>']),
    ]);
    expect(matchCapturedElement(registry, { tag: "span", id: "kampanj", text: "Öppet nu", className: "badge" })).toBeNull();
    expect(matchCapturedElement(registry, { tag: "span", id: null, text: "Öppet nu", className: "badge" })).toBeNull();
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

// ALINAPEK4 (staging 2026-12-10, del E). Källorna liknar KM Tennis version 2.
describe("komponenter som blir en känd tagg i sidan", () => {
  const file = (path: string, content: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: content.join("\n"),
  });
  const page = file("app/page.tsx", [
    '<section aria-labelledby="hero-rubrik" className="shell py-9">',
    '  <h1 id="hero-rubrik" className="mt-5 text-[3rem]">',
    "    Privatlektioner",
    "    <br />",
    '    i tennis i <em className="font-normal text-primary">Stockholm.</em>',
    "  </h1>",
    '  <Button asChild className="mt-6 h-[51px] gap-5 rounded-lg px-[23px] text-[15px] font-semibold shadow-none">',
    '    <Link href="/boka">',
    '      Boka en provlektion <ArrowRight aria-hidden="true" className="size-[18px]" />',
    "    </Link>",
    "  </Button>",
    "</section>",
    '<nav aria-label="Upptäck vårt utbud" className="bg-primary text-primary-foreground">',
    '  <div className="shell grid grid-cols-2 py-2 md:grid-cols-4">',
    "    {shortcuts.map(({ label, href, icon: Icon }, index) => (",
    "      <Link",
    "        key={label}",
    "        href={href}",
    "        className={`group relative flex min-h-12 items-center justify-center gap-2.5 text-[13px] ${",
    '          index > 0 ? "md:before:absolute md:before:left-0" : ""',
    "        }`}",
    "      >",
    '        <Icon aria-hidden="true" className="size-[18px]" />',
    "        <span>{label}</span>",
    "      </Link>",
    "    ))}",
    "  </div>",
    "</nav>",
    '<Link href="/turneringar" className="focus-link group grid items-center gap-3 border-y py-6">',
    "  <div>",
    '    <span className="text-[10px] font-semibold tracking-[0.15em]">01 / MATCHSPEL</span>',
    '    <h3 className="mt-2 text-3xl">Turneringar</h3>',
    "  </div>",
    '  <span className="flex items-center gap-2 text-sm font-semibold text-primary">',
    '    <span className="sm:sr-only">Till turneringarna</span>',
    "  </span>",
    "</Link>",
  ]);
  const calendar = file("components/booking-calendar.tsx", [
    '<p className="border-t px-5 py-3 text-xs">',
    '  Om kalendern inte visas kan du{" "}',
    "  <a",
    "    href={hostedUrl}",
    '    target="_blank"',
    '    rel="noreferrer"',
    '    className="text-foreground font-medium underline underline-offset-4"',
    "  >",
    "    boka direkt hos Cal.com",
    "  </a>",
    "</p>",
  ]);
  const layout = file("app/layout.tsx", [
    '<a href="#innehall" className="fixed top-2 left-4 rounded-md bg-primary px-4 py-3 font-semibold">',
    "  Hoppa till innehållet",
    "</a>",
  ]);
  // KM Tennis sidfot (BYGGEN-10): samma fasta text som menyn och remsan.
  const footer = file("components/site-footer.tsx", [
    '<nav aria-label="Sidfotsmeny" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">',
    '  <Link className="focus-link inline-flex min-h-10 items-center gap-1 font-semibold hover:underline" href="/boka">',
    '    Boka lektion <ArrowUpRight aria-hidden="true" className="size-3.5" />',
    "  </Link>",
    '  <Link className="focus-link inline-flex min-h-10 items-center hover:underline" href="/turneringar">Turneringar</Link>',
    "</nav>",
  ]);
  const registry = buildJsxElementRegistry([calendar, layout, page, footer]);
  // Som sidan ritar `<Button asChild>`: knappens grundklasser plus mallens.
  const heroButton = {
    tag: "a", id: null, text: "Boka en provlektion",
    className: "inline-flex items-center justify-center whitespace-nowrap font-medium bg-primary text-primary-foreground " +
      "mt-6 h-[51px] gap-5 rounded-lg px-[23px] text-[15px] font-semibold shadow-none",
  };

  it("(a) knappen `<Button asChild><Link>` pekar på app/page.tsx, inte en annan `<a>` som delar ordet «boka»", () => {
    expect(matchCapturedElement(registry, heroButton)?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 8, tag: "a" });
  });

  it("(a) `<Link>` under `asChild` får knappens klasser", () => {
    const link = registry.find((item) => item.filePath === "app/page.tsx" && item.lineNumber === 8);
    expect(link?.className).toContain("px-[23px]");
    expect(registry.some((item) => item.filePath === "app/page.tsx" && item.lineNumber === 7)).toBe(false);
  });

  it("(a) en `<a>` vars text har ord som sidan inte visar vinner inte på ett gemensamt ord", () => {
    const withoutPage = buildJsxElementRegistry([calendar, layout]);
    expect(matchCapturedElement(withoutPage, heroButton)).toBeNull();
  });

  it("(b) sidfotslänken med samma fasta text vinner inte över menylänken vars klasser stämmer", () => {
    const footerLink = registry.find((item) => item.filePath === "components/site-footer.tsx" && item.text === "Turneringar");
    expect(footerLink).toBeDefined();
    const match = matchCapturedElement(registry, {
      tag: "a", id: null, text: "Turneringar",
      className: "group relative flex min-h-12 items-center justify-center gap-2.5 text-[13px]",
    });
    expect(match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 16 });
  });

  it("(b) en span med bara {label} förlorar inte mot en span med fast, liknande text: ingen säker träff", () => {
    expect(matchCapturedElement(registry, { tag: "span", id: null, text: "Turneringar", className: null })).toBeNull();
  });

  it("(b) länken i remsan pekar på `<Link>` i .map, med klasser i en mall med `>` i", () => {
    const match = matchCapturedElement(registry, {
      tag: "a", id: null, text: "Turneringar",
      className: "group relative flex min-h-12 items-center justify-center gap-2.5 text-[13px] md:before:absolute md:before:left-0",
    });
    expect(match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 16 });
  });

  it("(c) h1 med id ger rätt fil och rad", () => {
    const match = matchCapturedElement(registry, {
      tag: "h1", id: "hero-rubrik", text: "Privatlektioner i tennis i Stockholm.", className: "mt-5 text-[3rem]",
    });
    expect(match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 2 });
  });

  it("en okänd egen komponent vinner inte över ett element med rätt tagg och rätt text", () => {
    const own = buildJsxElementRegistry([
      file("app/cta.tsx", ['<CtaLink href="/boka" className="btn btn-primary btn-lg">Boka en provlektion</CtaLink>']),
      file("app/page.tsx", ['<a href="/boka" className="btn">Boka en provlektion</a>']),
    ]);
    expect(own.map((item) => item.tag)).toEqual(["a"]);
    const match = matchCapturedElement(own, { tag: "a", text: "Boka en provlektion", className: "btn btn-primary btn-lg" });
    expect(match?.item.filePath).toBe("app/page.tsx");
  });

  it("`<Button>` utan asChild är en `button`, också med en pil i onClick", () => {
    const buttons = buildJsxElementRegistry([file("components/booking.tsx", [
      '<Button variant="outline" onClick={() => chooseDate(following)} className="mt-4 h-11 rounded-lg">',
      '  Nästa dag med tider <ArrowRight aria-hidden="true" className="size-4" />',
      "</Button>",
      '<Image src="/court.svg" alt="Bana" width={760} height={590} className="h-full w-full object-cover" />',
    ])]);
    expect(matchCapturedElement(buttons, { tag: "button", text: "Nästa dag med tider", className: "mt-4 h-11 rounded-lg" })?.item)
      .toMatchObject({ lineNumber: 1, text: "Nästa dag med tider" });
    expect(matchCapturedElement(buttons, { tag: "img", text: null, className: "h-full w-full object-cover" })?.item.lineNumber)
      .toBe(4);
  });

  it("tål att bryggan har kortat sidans text", () => {
    const long = "Vi erbjuder privatlektioner för alla nivåer, från nybörjare till tävlingsspelare, på banor i hela Stockholm";
    const own = buildJsxElementRegistry([file("app/page.tsx", [`<p className="lead">${long}</p>`])]);
    const hint = long.slice(0, 80);
    expect(hint.length).toBe(80);
    expect(matchCapturedElement(own, { tag: "p", text: hint, className: "lead" })?.item.filePath).toBe("app/page.tsx");
  });

  it("tål att registret har kortat källans text mitt i ett ord", () => {
    const long = "Vi erbjuder privatlektioner för alla nivåer, från nybörjare till tävlingsspelare, på banor i hela Stockholm " +
      "och Solna under hela utomhussäsongen";
    expect(long.length).toBeGreaterThan(140);
    const own = buildJsxElementRegistry([file("app/page.tsx", [`<p className="lead">${long}</p>`])]);
    expect(own[0]?.text?.length).toBe(140);
    // Sidan visar också barnets text («Läs mer»), så sidans text är längre än källans.
    expect(matchCapturedElement(own, { tag: "p", text: `${long} Läs mer`, className: "lead" })?.item.filePath)
      .toBe("app/page.tsx");
  });

  it("ett gemensamt ord räcker inte när klasserna stämmer men texten har andra ord", () => {
    const links = buildJsxElementRegistry([file("components/cta.tsx", ['<a href="/boka" className="btn">Boka direkt</a>'])]);
    expect(matchCapturedElement(links, { tag: "a", text: "Boka en provlektion", className: "btn" })).toBeNull();
  });

  // Granskningen av #2164, F2: Asperös knapp på startsidan har ikonen före texten.
  it("(a) en ikon före texten i `<Button asChild><Link>` gör inte att en kortare länk vinner", () => {
    const aspero = buildJsxElementRegistry([
      file("app/page.tsx", [
        '<div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 sm:mt-8">',
        '  <Button asChild className="action-button h-auto shadow-none">',
        '    <Link href="/boka">',
        '      <CalendarDays className="size-[17px]" strokeWidth={1.7} aria-hidden="true" />',
        "      Boka service eller upptagning",
        "    </Link>",
        "  </Button>",
        '  <Link href="/batstatus" className="text-link link-focus">Följ din båt</Link>',
        "</div>",
      ]),
      file("app/tjanster/page.tsx", [
        '<Link href="/boka?tjanst=upptagning" className="text-link link-focus mt-5">Boka upptagning <ArrowRight className="size-4" /></Link>',
      ]),
    ]);
    expect(aspero.find((item) => item.filePath === "app/page.tsx" && item.lineNumber === 3)?.text)
      .toBe("Boka service eller upptagning");
    const match = matchCapturedElement(aspero, {
      tag: "a", text: "Boka service eller upptagning",
      className: "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium bg-primary " +
        "text-primary-foreground h-9 px-4 py-2 action-button h-auto shadow-none",
    });
    expect(match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 3 });
  });

  it("flera element med samma poäng i toppen ger ingen säker träff", () => {
    const images = buildJsxElementRegistry([
      file("app/page.tsx", ['<Image src="/a.svg" alt="Bana" className="h-full w-full object-cover" />']),
      file("components/product-card.tsx", ['<Image src="/b.svg" alt="Skål" className="h-full w-full object-cover" />']),
    ]);
    expect(matchCapturedElement(images, { tag: "img", text: null, className: "h-full w-full object-cover" })).toBeNull();
  });

  it("`asChild={false}` ritar komponenten själv, och knappens klasser läcker inte förbi barnet", () => {
    const own = buildJsxElementRegistry([file("components/x.tsx", [
      '<Button asChild={false} className="send">Skicka</Button>',
      '<Button asChild className="btn"><Link href="/">Hem</Link></Button>',
      '<a href="/om" className="plain">Om oss</a>',
    ])]);
    expect(own.map((item) => [item.tag, item.className])).toEqual([["button", "send"], ["a", "btn"], ["a", "plain"]]);
  });
});

// Granskning 2 av #2164: fall ur riktiga byggen (BYGGEN-10 och fixturen 8e92).
describe("riktiga fall från granskningens svep", () => {
  const file = (path: string, content: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: content.join("\n"),
  });

  it("F7 fixturen 8e92: spanen «&» i rubriken pekar på sig själv, inte spanen med {…} ovanför", () => {
    const registry = buildJsxElementRegistry([file("components/page-masthead.tsx", [
      '<p className="text-muted-foreground">',
      '  <span className="text-primary">{isHome ? "01" : "02"}</span>',
      '  <span aria-hidden="true" className="mx-2">/</span>',
      "</p>",
      '<h1 id="sidrubrik" className="mt-6 font-display">',
      '  Linje <span className="text-primary italic">&amp;</span> Eker',
      "</h1>",
    ])]);
    expect(matchCapturedElement(registry, { tag: "span", text: "&", className: "text-primary italic" })?.item.lineNumber).toBe(6);
    expect(matchCapturedElement(registry, { tag: "span", text: "/", className: "mx-2" })?.item.lineNumber).toBe(3);
  });

  // Granskning 3 (G1): en källa med bara tecken får bara samma tecken, aldrig text med ord.
  it("F7 Asperö: «{record.boat} · <time>» vinner inte över svarets `<p>{answer}</p>`", () => {
    const registry = buildJsxElementRegistry([file("app/batstatus/page.tsx", [
      '<p className="text-sm text-muted-foreground">{record.boat} · <time dateTime={latest.date}>{datum}</time></p>',
      "<details>",
      '  <summary className="link-focus flex min-h-14 list-none items-center">{question}</summary>',
      '  <p className="pr-5 pb-5 text-sm leading-6 text-muted-foreground">{answer}</p>',
      "</details>",
    ])]);
    const match = matchCapturedElement(registry, {
      tag: "p", className: "pr-5 pb-5 text-sm leading-6 text-muted-foreground", text: "Ja, vi hämtar båten vid bryggan.",
    });
    expect(match?.item.lineNumber).toBe(4);
  });

  it("F7 olika tecken är inte samma text: «/» är inte «→»", () => {
    const registry = buildJsxElementRegistry([file("components/crumbs.tsx", ['<span className="mx-2">/</span>'])]);
    expect(matchCapturedElement(registry, { tag: "span", className: "mx-2", text: "→" })).toBeNull();
  });

  it("F7 ett tecken i sidan är inte en källtext med ord runt samma tecken", () => {
    const registry = buildJsxElementRegistry([file("app/faq/page.tsx", ['<span className="eyebrow">Svar & frågor</span>'])]);
    expect(matchCapturedElement(registry, { tag: "span", className: "eyebrow", text: "&" })).toBeNull();
  });

  it("F8 ett id som stämmer räcker när sidan inte ger klassen (svg)", () => {
    const registry = buildJsxElementRegistry([file("components/logo.tsx", ['<svg id="logga" className="size-8 text-primary" viewBox="0 0 32 32">'])]);
    expect(matchCapturedElement(registry, { tag: "svg", id: "logga", className: null, text: null })?.item.filePath)
      .toBe("components/logo.tsx");
  });

  it("F10 fasta klasser efter ett uttryck i mallen står kvar", () => {
    const [item] = buildJsxElementRegistry([file("components/card.tsx", ["<div className={`grid ${tone} gap-4 rounded-lg`}>Kort</div>"])]);
    expect(item?.className).toBe("grid gap-4 rounded-lg");
  });

  it("F7 tennisappen: tankstrecket i tidsraden pekar inte på sidomenyns span", () => {
    const registry = buildJsxElementRegistry([
      file("components/app-sidebar.tsx", ['<span className="font-medium">{current.label}</span>']),
      file("components/lesson-schedule.tsx", [
        '<p className="font-display text-[17px] font-bold tabular-nums">{time}<span className="mx-1.5 font-medium text-muted-foreground/80">–</span>{endTime(time)}</p>',
      ]),
    ]);
    const match = matchCapturedElement(registry, { tag: "span", text: "–", className: "mx-1.5 font-medium text-muted-foreground/80" });
    expect(match?.item).toMatchObject({ filePath: "components/lesson-schedule.tsx", lineNumber: 1 });
  });

  it("F8 Koiko: sidfotens div utan klass blir inte startsidans eyebrow med klasser", () => {
    const registry = buildJsxElementRegistry([
      file("components/site-footer.tsx", [
        "<div>",
        '  <Link href="/" className="inline-flex items-baseline gap-2.5"><span className="font-display">Koiko</span></Link>',
        '  <p className="mt-3 text-sm text-muted-foreground">Handgjord keramik & handplockad inredning.</p>',
        "</div>",
      ]),
      file("app/page.tsx", [
        '<div className="eyebrow mb-5 flex items-center gap-3"><span className="h-px w-8 bg-primary" />Keramik & inredning</div>',
      ]),
    ]);
    expect(matchCapturedElement(registry, {
      tag: "div", className: null, text: "Koiko DESIGN AB Handgjord keramik & handplockad inredning.",
    })).toBeNull();
  });

  it("F8 tennisappen: en div utan klass blir inte en div med klasser vars ord står i texten", () => {
    const registry = buildJsxElementRegistry([
      file("app/lager-och-resor/page.tsx", [
        '<div><h2 className="font-display text-lg">Spelsugen redan nu?</h2><p className="mt-1 text-sm">Utforska våra privatlektioner i Stockholm.</p></div>',
      ]),
      file("components/lesson-schedule.tsx", [
        '<div className="hidden flex-1 items-center gap-2 text-[13px] sm:flex"><MapPin className="size-[15px]" strokeWidth={1.7} />Stockholm</div>',
      ]),
    ]);
    expect(matchCapturedElement(registry, {
      tag: "div", className: null, text: "Spelsugen redan nu? Utforska våra privatlektioner i Stockholm.",
    })).toBeNull();
  });

  it("F8 Asperö-appen: div utan klass blir inte barnet med klasser på raden under", () => {
    const registry = buildJsxElementRegistry([file("app/page.tsx", [
      '<section aria-labelledby="follow-title" className="surface mt-4 grid">',
      "  <div>",
      '    <div className="flex items-center gap-2 text-[10px] font-semibold text-sea"><Ship className="size-4" /> ÄRENDEUPPFÖLJNING</div>',
      '    <h2 id="follow-title" className="mt-2.5 text-[26px]">Följ din båt</h2>',
      "  </div>",
      "</section>",
    ])]);
    expect(matchCapturedElement(registry, {
      tag: "div", className: null, text: "ÄRENDEUPPFÖLJNING Följ din båt Se verkstadens senaste uppdatering",
    })).toBeNull();
    expect(matchCapturedElement(registry, {
      tag: "div", className: "flex items-center gap-2 text-[10px] font-semibold text-sea", text: "ÄRENDEUPPFÖLJNING",
    })?.item.lineNumber).toBe(3);
  });

  it("F10 en klass som sitter ihop med ${…} räknas inte som fast klass", () => {
    const registry = buildJsxElementRegistry([file("components/grid.tsx", [
      "<div className={`grid gap-4 grid-cols-${n} md:grid-cols-${n * 2} ${tone}-muted`}>",
      "  {items.map((item) => <Card key={item.id} />)}",
      "</div>",
    ])]);
    expect(registry[0]?.className).toBe("grid gap-4");
    expect(matchCapturedElement(registry, {
      tag: "div", className: "grid gap-4 grid-cols-3 md:grid-cols-6 bg-muted", text: "A B C",
    })?.item.lineNumber).toBe(1);
  });

  it("(b) med samma klasser: spanen «Till turneringarna» är inte länken «Turneringar»", () => {
    const registry = buildJsxElementRegistry([file("app/page.tsx", ['<span className="label">Till turneringarna</span>'])]);
    expect(matchCapturedElement(registry, { tag: "span", text: "Turneringar", className: "label" })).toBeNull();
  });

  it("F11 ett id som stämmer räcker också när källans klasser inte alla syns", () => {
    const registry = buildJsxElementRegistry([
      file("components/hours.tsx", ['<span id="oppettider" className="badge badge-loading">Laddar…</span>']),
    ]);
    expect(matchCapturedElement(registry, { tag: "span", id: "oppettider", text: "Öppet nu", className: "badge" })?.item.filePath)
      .toBe("components/hours.tsx");
  });

  it("F11 en ny bästa träff efter två lika ger träffen, inte ingen", () => {
    const registry = buildJsxElementRegistry([
      file("app/a.tsx", ['<p className="lead">Hej</p>']),
      file("app/b.tsx", ['<p className="lead">Hej</p>']),
      file("app/c.tsx", ['<p className="lead">Hej där</p>']),
    ]);
    expect(matchCapturedElement(registry, { tag: "p", text: "Hej där", className: "lead" })?.item.filePath).toBe("app/c.tsx");
  });
});

// ALINAPEK5 (staging 2026-12-10, del F): bilder med samma klasser (fel 15) och
// «rätt fil, osäker rad» när toppen är delad i en och samma fil.
describe("ALINAPEK5: alt och src, och rätt fil med osäker rad", () => {
  const file = (path: string, content: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: content.join("\n"),
  });
  // Tre `Image` med samma klasser i KM Tennis app/page.tsx (version 3, rad 72,
  // 122 och 145). Den första har `src` ur ett uttryck men ett fast `alt`.
  const tennis = file("app/page.tsx", [
    '<figure className="relative isolate">',
    "  <Image",
    '    src={`${process.env.NEXT_PUBLIC_PREVIEW_BASE_PATH ?? ""}/court-study.svg`}',
    '    alt="En grön tennisracket och två tennisbollar på en solvarm, terrakottafärgad bana."',
    "    width={760}",
    '    className="h-full w-full object-cover"',
    "  />",
    "</figure>",
    "<article>",
    "  <Image",
    '    src="https://images.unsplash.com/photo-1554068865?w=850&h=490&fit=crop&q=80"',
    '    alt="En tennisspelare tränar sin forehand på en utomhusbana."',
    '    className="h-full w-full object-cover"',
    "  />",
    "</article>",
    '<article id="traningsupplagg">',
    "  <Image",
    '    src="https://images.unsplash.com/photo-1768360647?w=850&h=490&fit=crop&q=80"',
    "    alt={bild.alt}",
    '    className="h-full w-full object-cover"',
    "  />",
    "</article>",
  ]);
  const cover = "h-full w-full object-cover";

  it("fel 15: ett fast alt skiljer öppningsbilden från tvillingarna, fast src kommer ur ett uttryck", () => {
    const registry = buildJsxElementRegistry([tennis]);
    expect(registry.filter((item) => item.tag === "img").map((item) => [item.lineNumber, item.alt, item.src])).toEqual([
      [2, "En grön tennisracket och två tennisbollar på en solvarm, terrakottafärgad bana.", null],
      [10, "En tennisspelare tränar sin forehand på en utomhusbana.", "https://images.unsplash.com/photo-1554068865?w=850&h=490&fit=crop&q=80"],
      [17, null, "https://images.unsplash.com/photo-1768360647?w=850&h=490&fit=crop&q=80"],
    ]);
    const hit = matchCapturedElement(registry, {
      tag: "img", className: cover, text: null,
      alt: "En grön tennisracket och två tennisbollar på en solvarm, terrakottafärgad bana.",
      src: "/court-study.svg",
    });
    expect(hit?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 2 });
  });

  it("fel 15: ett fast src skiljer tvillingen vars alt kommer ur ett uttryck, också när Next.js skrivit om adressen", () => {
    const registry = buildJsxElementRegistry([tennis]);
    const optimized = `/_next/image?url=${encodeURIComponent("https://images.unsplash.com/photo-1768360647?w=850&h=490&fit=crop&q=80")}&w=1920&q=75`;
    expect(matchCapturedElement(registry, { tag: "img", className: cover, text: null, alt: "Racket vid baslinjen", src: optimized })
      ?.item.lineNumber).toBe(17);
    expect(matchCapturedElement(registry, {
      tag: "img", className: cover, text: null,
      alt: "En tennisspelare tränar sin forehand på en utomhusbana.",
      src: "https://images.unsplash.com/photo-1554068865?w=850&h=490&fit=crop&q=80",
    })?.item.lineNumber).toBe(10);
    // Utan sidans alt är rad 2 okänd (src ur ett uttryck): rätt fil, osäker rad.
    expect(matchCapturedElementWithCandidates(registry, {
      tag: "img", className: cover, text: null, src: "https://images.unsplash.com/photo-1554068865?w=850&h=490&fit=crop&q=80",
    })).toEqual({ match: null, candidates: { filePath: "app/page.tsx", lineNumbers: [2, 10] } });
  });

  it("fel 15: värden ur uttryck och andra attribut är okända, och bryggans kortade värde räcker", () => {
    const registry = buildJsxElementRegistry([file("app/galleri.tsx", [
      '<img data-src="/a.jpg" alt={rubrik} className="bild" />',
      '<img src="/b.jpg" data-alt="Skål" className="bild" />',
      `<img alt="${"Lång beskrivning ".repeat(12).trim()}" className="bild" />`,
    ])]);
    expect(registry.map((item) => [item.alt, item.src])).toEqual([
      [null, null], [null, "/b.jpg"], ["Lång beskrivning ".repeat(12).trim(), null],
    ]);
    // `data-src` är inte `src`: rad 1 är okänd och står ensam kvar utan ett
    // fast värde som stämmer. Ingen träff.
    expect(matchCapturedElementWithCandidates(registry, { tag: "img", className: "bild", src: "/a.jpg", alt: "Skål" }))
      .toEqual({ match: null, candidates: null });
    // Sidans alt är kortat till 160 tecken men stämmer med rad 3. Rad 1 och 2
    // har inget fast alt, och sidans src saknas: de är okända och stannar.
    expect(matchCapturedElementWithCandidates(registry, {
      tag: "img", className: "bild", alt: "Lång beskrivning ".repeat(12).trim().slice(0, 160),
    })).toEqual({ match: null, candidates: { filePath: "app/galleri.tsx", lineNumbers: [1, 2, 3] } });
    expect(matchCapturedElement(registry, {
      tag: "img", className: "bild", alt: "Lång beskrivning ".repeat(12).trim().slice(0, 160), src: "/c.jpg",
    })).toBeNull();
  });

  it("rätt fil, osäker rad: lika toppkandidater i samma fil ger filen och raderna, ingen säker träff", () => {
    const registry = buildJsxElementRegistry([tennis]);
    const result = matchCapturedElementWithCandidates(registry, { tag: "img", className: cover, text: null });
    expect(result).toEqual({ match: null, candidates: { filePath: "app/page.tsx", lineNumbers: [2, 10, 17] } });
    expect(matchCapturedElement(registry, { tag: "img", className: cover, text: null })).toBeNull();
    expect(focusPointSourceFields(result)).toEqual({ sourcePath: "app/page.tsx", sourceLine: null, sourceLineCandidates: [2, 10, 17] });
  });

  it("fel fil är värre än ingen: lika toppkandidater i olika filer ger varken fil eller rader", () => {
    const registry = buildJsxElementRegistry([
      file("app/page.tsx", ['<Image src="/a.svg" alt={a} className="h-full w-full object-cover" />']),
      file("components/product-card.tsx", ['<Image src={b} alt={b} className="h-full w-full object-cover" />']),
    ]);
    expect(matchCapturedElementWithCandidates(registry, { tag: "img", className: cover, src: "/c.svg" }))
      .toEqual({ match: null, candidates: null });
  });

  it("fler än tio lika rader i samma fil ger ingen träff, två på samma rad ger raden", () => {
    const many = buildJsxElementRegistry([file("app/lista.tsx", Array.from({ length: 11 }, () => '<li className="rad">Punkt</li>'))]);
    expect(matchCapturedElementWithCandidates(many, { tag: "li", className: "rad", text: "Punkt" }))
      .toEqual({ match: null, candidates: null });
    const ten = buildJsxElementRegistry([file("app/lista.tsx", Array.from({ length: 10 }, () => '<li className="rad">Punkt</li>'))]);
    expect(matchCapturedElementWithCandidates(ten, { tag: "li", className: "rad", text: "Punkt" }).candidates?.lineNumbers)
      .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const sameLine = buildJsxElementRegistry([file("app/rad.tsx", ['<p><b className="x">A</b> och <b className="x">A</b></p>'])]);
    expect(matchCapturedElementWithCandidates(sameLine, { tag: "b", className: "x", text: "A" }).match?.item)
      .toMatchObject({ filePath: "app/rad.tsx", lineNumber: 1 });
  });

  it("sidans egen källmärkning vinner över kandidater i en annan fil", () => {
    const candidates = { filePath: "app/page.tsx", lineNumbers: [2, 10] };
    expect(focusPointSourceFields({ match: null, candidates }, "components/hero.tsx"))
      .toEqual({ sourcePath: "components/hero.tsx", sourceLine: null });
    expect(focusPointSourceFields({ match: null, candidates }, "app/page.tsx"))
      .toEqual({ sourcePath: "app/page.tsx", sourceLine: null, sourceLineCandidates: [2, 10] });
    expect(focusPointSourceFields({ match: null, candidates: null })).toEqual({ sourcePath: null, sourceLine: null });
  });

  it("sourceTagNames: sidans a, img och button kan stå som Link, Image och Button", () => {
    expect(sourceTagNames("a")).toEqual(["a", "Link"]);
    expect(sourceTagNames("IMG")).toEqual(["img", "Image"]);
    expect(sourceTagNames("button")).toEqual(["button", "Button"]);
    expect(sourceTagNames("h1")).toEqual(["h1"]);
  });
});

// Granskningen av #2176 (F1): alt och src skiljer tvillingar åt, de ger inga
// poäng. Bara när toppen är delad tas kandidater med ett FAST värde som
// skiljer sig från sidans bort; uttryck, mallar och spridda attribut är
// okända och stannar. Exakt en kvar med ett fast värde som stämmer: säker.
// Flera kvar i samma fil: rätt fil, osäker rad. Annars ingen träff.
// Förväntningarna är satta från regeln innan testerna kördes.
describe("bildtvillingar: alt och src som skiljare (granskningen av #2176)", () => {
  type Hint = Parameters<typeof matchCapturedElementWithCandidates>[1];
  const f = (path: string, lines: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: lines.join("\n"),
  });
  const enc = (url: string) => `/_next/image?url=${encodeURIComponent(url)}&w=3840&q=75`;
  const outcome = (files: ReturnType<typeof f>[], hint: Hint): string => {
    const result = matchCapturedElementWithCandidates(buildJsxElementRegistry(files), hint);
    if (result.match) return `${result.match.item.filePath}:${result.match.item.lineNumber}`;
    if (result.candidates) return `osäker ${result.candidates.filePath}:[${result.candidates.lineNumbers.join(",")}]`;
    return "ingen";
  };

  const trio = f("app/page.tsx", [
    '<Image src="/a.jpg" alt="Hamnen" className="object-cover" />',
    '<Image src="/b.jpg" alt="Båten" className="object-cover" />',
    '<Image src="/c.jpg" alt="Fyren" className="object-cover" />',
  ]);
  const img = (alt: string | null | undefined, src: string | null | undefined, className: string | null = "object-cover"): Hint =>
    ({ tag: "img", className, text: null, ...(alt !== undefined && { alt }), ...(src !== undefined && { src }) });
  const header = (line: string) => f("components/site-header.tsx", ["<header>", line, "</header>"]);
  const footer = (line: string) => f("components/site-footer.tsx", ["<footer>", line, "</footer>"]);
  const mapAndFixed = f("app/om/page.tsx", [
    "<section>",
    '{team.map((m) => (<Image key={m.namn} src={m.bild} alt={m.namn} className="rounded-full" />))}',
    '<Image src="/team/vd.jpg" alt="Vd:n" className="rounded-full" />',
    "</section>",
  ]);
  const spread = f("app/page.tsx", [
    '<Image {...hero} className="object-cover" />',
    '<Image src="/b.jpg" alt="B" className="object-cover" />',
  ]);
  const longId = (digit: string) => `https://images.unsplash.com/photo-${digit.repeat(150)}?w=800&q=80`;
  const deep = (name: string) => `/${"a".repeat(138)}/${name}.jpg`;
  const logos = [
    header('<Image src="/logo.svg" alt="Koiko" className="h-8" />'),
    footer('<Image src="/logo-vit.svg" alt="Koiko" className="h-8" />'),
  ];
  const fixedAndUnknown = [
    header('<Image src="/a.jpg" alt="A" className="h-8" />'),
    footer('<Image src={bild} alt={text} className="h-8" />'),
  ];
  const queries = f("app/page.tsx", [
    '<img src="/a.jpg?v=1" alt={a} className="h-8" />',
    '<img src="/a.jpg?v=2" alt={b} className="h-8" />',
  ]);
  const emptyOrFixed = f("app/page.tsx", [
    '<img src={a} alt="" className="w-full" />',
    '<img src={b} alt="Logga" className="w-full" />',
  ]);
  const twoFixedSrc = f("app/page.tsx", [
    '<Image src="/a.jpg" alt={a} className="h-8" />',
    '<Image src="/b.jpg" alt={b} className="h-8" />',
  ]);
  const classless = f("app/page.tsx", ['<img src="/a.jpg" alt="A" />', '<img src="/b.jpg" alt="B" />']);

  const cases: [string, ReturnType<typeof f>[], Hint, string][] = [
    // Tvillingar i samma fil med fasta värden.
    ["samma fil: alt och omskriven src stämmer", [trio], img("Båten", enc("/b.jpg")), "app/page.tsx:2"],
    ["samma fil: alt och rå src stämmer", [trio], img("Båten", "/b.jpg"), "app/page.tsx:2"],
    ["samma fil: bara alt skickat", [trio], img("Båten", undefined), "app/page.tsx:2"],
    ["samma fil: bara src skickat", [trio], img(undefined, "/c.jpg"), "app/page.tsx:3"],
    ["samma fil: ingen stämmer", [trio], img("Okänd", "/x.jpg"), "ingen"],
    ["samma fil: inga värden skickade", [trio], img(undefined, undefined), "osäker app/page.tsx:[1,2,3]"],
    ["samma fil: alt och src pekar på olika bilder", [trio], img("Båten", "/a.jpg"), "ingen"],
    ["samma fil: sidan saknar alt men källan har det", [trio], img(null, enc("/b.jpg")), "ingen"],
    ["samma fil: sidans bild utan src avgörs av alt", [trio], img("Båten", null), "app/page.tsx:2"],
    // Tvillingar i olika filer.
    ["olika filer: src skiljer", logos, img("Koiko", enc("/logo-vit.svg"), "h-8"), "components/site-footer.tsx:2"],
    ["olika filer: bara lika alt skickat", logos, img("Koiko", undefined, "h-8"), "ingen"],
    ["olika filer: src stämmer med sidhuvudet", logos, img("Koiko", "/logo.svg", "h-8"), "components/site-header.tsx:2"],
    ["olika filer: fast bild skiljer, okänd står ensam utan stöd", fixedAndUnknown, img("B", "/b.jpg", "h-8"), "ingen"],
    ["olika filer: fast bild stämmer men okänd i annan fil stannar", fixedAndUnknown, img("A", "/a.jpg", "h-8"), "ingen"],
    // .map med uttryck.
    [".map: sidans bild är inte den fasta", [mapAndFixed], img("Anna", enc("/team/anna.jpg"), "rounded-full"), "ingen"],
    [".map: den fasta stämmer men .map kan också vara den", [mapAndFixed], img("Vd:n", enc("/team/vd.jpg"), "rounded-full"), "osäker app/om/page.tsx:[2,3]"],
    [".map: två listor i samma fil", [f("app/page.tsx", ['{a.map((x) => (<img src={x.src} alt={x.alt} className="kort" />))}', '{b.map((x) => (<img src={x.src} alt={x.alt} className="kort" />))}'])], img("X", "/x.jpg", "kort"), "osäker app/page.tsx:[1,2]"],
    [".map: ensam topp ändras inte", [f("app/page.tsx", ['{a.map((x) => (<img src={x.src} alt={x.alt} className="kort" />))}'])], img("X", "/x.jpg", "kort"), "app/page.tsx:1"],
    ["B8: .map i en fil och fast bild med samma värden i en annan", [f("app/om/page.tsx", ["const team = [];", '{team.map((m) => (<Image key={m.namn} src={m.bild} alt={m.namn} className="rounded-full object-cover" />))}']), f("app/page.tsx", ["<main>", '<Image src="/team/anna.jpg" alt="Anna Svensson" className="rounded-full object-cover" />'])], img("Anna Svensson", enc("/team/anna.jpg"), "rounded-full object-cover"), "ingen"],
    ["B9: .map med fler klasser vinner på klasserna, inte den fasta bilden", [f("components/galleri.tsx", ["<div>", '{bilder.map((b) => (<Image key={b.src} src={b.src} alt={b.alt} className="aspect-square rounded-lg object-cover" />))}']), f("app/page.tsx", ["<main>", '<Image src="/verkstad.jpg" alt="Verkstaden i Asperö" className="object-cover" />'])], img("Verkstaden i Asperö", enc("/verkstad.jpg"), "aspect-square rounded-lg object-cover"), "components/galleri.tsx:2"],
    // Spridda attribut.
    ["spridda attribut: okänd står ensam utan stöd", [spread], img("Hero", "/hero.jpg"), "ingen"],
    ["spridda attribut: den fasta stämmer men spridningen kan också vara den", [spread], img("B", "/b.jpg"), "osäker app/page.tsx:[1,2]"],
    ["spridda attribut före ett fast alt räknas som okänt", [f("app/page.tsx", ['<Image {...bild} alt="Fast" className="x" />', '<Image src="/b.jpg" alt="Fast" className="x" />'])], img("Fast", "/a.jpg", "x"), "ingen"],
    // Samma logga i sidhuvud och sidfot.
    ["B1: samma logga och klasser i sidhuvud och sidfot", [header('<Image src="/logo.svg" alt="Koiko" className="h-8 w-auto" />'), footer('<Image src="/logo.svg" alt="Koiko" className="h-8 w-auto" />')], img("Koiko", "/logo.svg", "h-8 w-auto"), "ingen"],
    ["B2: samma logga med olika klasser avgörs av klasserna", [header('<Image src="/logo.svg" alt="Koiko" className="h-8 w-auto" />'), footer('<Image src="/logo.svg" alt="Koiko" className="h-10 w-auto invert" />')], img("Koiko", "/logo.svg", "h-10 w-auto invert"), "components/site-footer.tsx:2"],
    // alt="".
    ["B5: tomt alt i båda, src skiljer", [f("app/page.tsx", ["<main>", '<img src="/a.jpg" alt="" className="w-full" />', '<img src="/b.jpg" alt="" className="w-full" />'])], img(null, "/b.jpg", "w-full"), "app/page.tsx:3"],
    ["B6: tomt alt och samma src i två filer", [header('<img src="/a.jpg" alt="" className="w-full" />'), footer('<img src="/a.jpg" alt="" className="w-full" />')], img(null, "/a.jpg", "w-full"), "ingen"],
    ["tomt alt och samma src på två rader i samma fil", [f("app/page.tsx", ['<img src="/a.jpg" alt="" className="w-full" />', '<img src="/a.jpg" alt="" className="w-full" />'])], img(null, "/a.jpg", "w-full"), "osäker app/page.tsx:[1,2]"],
    ["tomt alt mot fast alt: sidan utan alt", [emptyOrFixed], img(null, "/x.svg", "w-full"), "app/page.tsx:1"],
    ["tomt alt mot fast alt: sidan med alt", [emptyOrFixed], img("Logga", "/x.svg", "w-full"), "app/page.tsx:2"],
    // src som skiljer bara i frågesträngen.
    ["B7: frågesträngen skiljer, alt lika", [header('<img src="/logo.png?v=1" alt="Logga" className="h-8" />'), footer('<img src="/logo.png?v=2" alt="Logga" className="h-8" />')], img("Logga", "/logo.png?v=2", "h-8"), "components/site-footer.tsx:2"],
    ["frågesträngen skiljer i samma fil", [queries], img("X", "/a.jpg?v=2", "h-8"), "app/page.tsx:2"],
    ["sidans src utan frågesträng stämmer med ingen", [queries], img("X", "/a.jpg", "h-8"), "ingen"],
    ["frågesträng inuti Next.js omskrivna adress", [f("app/page.tsx", ['<Image src="/a.jpg?v=1" alt={a} className="h-8" />', '<Image src="/a.jpg?v=2" alt={b} className="h-8" />'])], img("X", enc("/a.jpg?v=1"), "h-8"), "app/page.tsx:1"],
    // next/image med fill.
    ["B10: next/image fill", [f("app/page.tsx", ["<main>", '<div className="relative h-64"><Image src="/hero.jpg" alt="Hamnen" fill className="object-cover" /></div>', '<div className="relative h-64"><Image src="/b.jpg" alt="Båten" fill className="object-cover" /></div>'])], img("Båten", enc("/b.jpg")), "app/page.tsx:3"],
    ["next/image fill med uttryck", [f("app/page.tsx", ['<Image src={a.src} alt={a.alt} fill className="object-cover" />', '<Image src={b.src} alt={b.alt} fill className="object-cover" />'])], img("Båten", enc("/b.jpg")), "osäker app/page.tsx:[1,2]"],
    // Trasig eller ofullständig /_next/image.
    ["B12: trasigt kodad adress, ensam topp", [header('<Image src="/logo.svg" alt="Koiko" className="h-8" />')], img(null, "/_next/image?url=%E0%A4%A&w=64", "h-8"), "components/site-header.tsx:2"],
    ["trasigt kodad adress är okänd", [twoFixedSrc], img(undefined, "/_next/image?url=%E0%A4%A&w=64", "h-8"), "osäker app/page.tsx:[1,2]"],
    ["B13: /_next/image utan url-parameter är okänd", [header('<Image src="/logo.svg" alt={x} className="h-8" />'), footer('<Image src="/logo2.svg" alt={y} className="h-8" />')], img("x", "/_next/image?w=64", "h-8"), "ingen"],
    ["ogiltig adress i sidan kastar inte", [twoFixedSrc], img(undefined, "http://[", "h-8"), "ingen"],
    // Tredjepartsbild utan källrad.
    ["B11: AvatarImage saknar rad, klasslös img i annan fil lyfts inte", [f("components/recension.tsx", ["<div>", '<Avatar><AvatarImage src="/anna.jpg" alt="Anna" /></Avatar>']), f("app/om/page.tsx", ["<main>", '<img src="/anna.jpg" alt="Anna" />'])], img("Anna", "/anna.jpg", "aspect-square size-full"), "ingen"],
    // Fast <img> utan klasser.
    ["fasta img utan klasser under tröskeln lyfts inte", [classless], img("B", "/b.jpg", null), "ingen"],
    ["fasta img utan klasser, sidan har klasser", [classless], img("B", "/b.jpg", "rund"), "ingen"],
    // En ensam topp ändras aldrig.
    ["ensam topp med alt som skiljer är kvar som preview", [f("app/page.tsx", ['<img src="/a.jpg" alt="A" className="x" />'])], img("Z", "/z.jpg", "x"), "app/page.tsx:1"],
    ["klasserna avgör toppen, alt flyttar den inte", [f("app/page.tsx", ['<img src="/a.jpg" alt="A" className="x" />', '<img src="/b.jpg" alt="B" className="x y" />'])], img("A", "/a.jpg", "x y"), "app/page.tsx:2"],
    // Samma rad.
    ["B17: två bilder på samma rad, alt skiljer", [f("app/page.tsx", ["<main>", '<img src="/a.jpg" alt="A" className="w-8" /><img src="/b.jpg" alt="B" className="w-8" />'])], img("B", "/b.jpg", "w-8"), "app/page.tsx:2"],
    ["två okända bilder på samma rad ger raden", [f("app/page.tsx", ['<img src={a} alt={a} className="w-8" /><img src={b} alt={b} className="w-8" />'])], img("B", "/b.jpg", "w-8"), "app/page.tsx:1"],
    // Bryggans kortade värden.
    ["B15: lång src, kortad lika för båda filerna", [header(`<img src="${longId("1")}" alt={a} className="h-8" />`), footer(`<img src="${longId("1").replace("w=800", "w=900")}" alt={b} className="h-8" />`)], img("x", longId("1").replace("w=800", "w=900").slice(0, 160), "h-8"), "ingen"],
    ["lång src som skiljer före 160 tecken", [f("app/page.tsx", [`<img src="${longId("1")}" alt={a} className="h-8" />`, `<img src="${longId("2")}" alt={b} className="h-8" />`])], img("x", longId("2").slice(0, 160), "h-8"), "app/page.tsx:2"],
    ["kortad omskriven adress som skiljer före 160 tecken", [f("app/page.tsx", [`<Image src="${longId("1")}" alt={a} className="h-8" />`, `<Image src="${longId("2")}" alt={b} className="h-8" />`])], img("x", enc(longId("2")).slice(0, 160), "h-8"), "app/page.tsx:2"],
    ["kortad omskriven adress som slutar mitt i %xx", [f("app/page.tsx", [`<Image src="${deep("b")}" alt={a} className="h-8" />`, `<Image src="${deep("c")}" alt={b} className="h-8" />`])], img(undefined, enc(deep("c")).slice(0, 160), "h-8"), "osäker app/page.tsx:[1,2]"],
    ["långt alt som skiljer efter 160 tecken", [f("app/page.tsx", [`<img src={a} alt="${"Lång text ".repeat(20)}A" className="h-8" />`, `<img src={b} alt="${"Lång text ".repeat(20)}B" className="h-8" />`])], img(`${"Lång text ".repeat(20)}B`.slice(0, 160), "/x.jpg", "h-8"), "osäker app/page.tsx:[1,2]"],
  ];

  it("en delad topp på samma rad ger raden men aldrig en kolumn (R2-1)", () => {
    const sameLine = f("app/page.tsx", ['<img src={a} alt={a} className="w-8" /><img src={b} alt={b} className="w-8" />']);
    const tie = matchCapturedElementWithCandidates(buildJsxElementRegistry([sameLine]), img("B", "/b.jpg", "w-8"));
    expect(tie.match?.item).toMatchObject({ filePath: "app/page.tsx", lineNumber: 1 });
    expect(tie.match?.item).not.toHaveProperty("column");
    // En ensam topp, och en tvilling som skiljs ut av alt, behåller sin kolumn.
    const twoFixed = f("app/page.tsx", ['<img src="/a.jpg" alt="A" className="w-8" /><img src="/b.jpg" alt="B" className="w-8" />']);
    expect(matchCapturedElementWithCandidates(buildJsxElementRegistry([twoFixed]), img("B", "/b.jpg", "w-8")).match?.item.column)
      .toBe(twoFixed.content.indexOf('<img src="/b.jpg"') + 1);
  });

  it("kandidatraderna sorteras också när registret inte är sorterat", () => {
    const registry = buildJsxElementRegistry([trio]).reverse();
    expect(matchCapturedElementWithCandidates(registry, img(undefined, undefined)).candidates?.lineNumbers).toEqual([1, 2, 3]);
  });

  it("korpusen har minst 40 bildfall", () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
  });

  it.each(cases)("%s", (_name, files, hint, expected) => {
    expect(outcome(files, hint)).toBe(expected);
  });

  it("fel 15 med hela bryggans fakta: alla tre bilderna är säkra", () => {
    const tennis = f("app/page.tsx", [
      "<figure>",
      '  <Image src={`${base}/court-study.svg`} alt="Racket och bollar på banan." className="h-full w-full object-cover" />',
      "</figure>",
      '  <Image src="https://images.unsplash.com/photo-1?w=850" alt="Forehand på utomhusbana." className="h-full w-full object-cover" />',
      '  <Image src="https://images.unsplash.com/photo-2?w=850" alt={bild.alt} className="h-full w-full object-cover" />',
    ]);
    const cover = "h-full w-full object-cover";
    expect(outcome([tennis], img("Racket och bollar på banan.", enc("/court-study.svg"), cover))).toBe("app/page.tsx:2");
    expect(outcome([tennis], img("Forehand på utomhusbana.", enc("https://images.unsplash.com/photo-1?w=850"), cover))).toBe("app/page.tsx:4");
    expect(outcome([tennis], img("Baslinjen", enc("https://images.unsplash.com/photo-2?w=850"), cover))).toBe("app/page.tsx:5");
  });
});

// Andra granskningen av #2176 (N1–N32): uteslutning kräver SÄKER olikhet.
// JSX avkodar entiteter i attributsträngar; en strängliteral med `\` är
// okänd; adressen trimmas; en egen bildladdare på en annan värd är okänd.
// Förväntan ur regeln, satt före körning. Raderna börjar på 2 (rad 1 är
// funktionshuvudet).
describe("bildtvillingar, andra granskningen: N1–N32", () => {
  type Hint = Parameters<typeof matchCapturedElementWithCandidates>[1];
  const f = (path: string, lines: string[]) => ({
    name: path.split("/").pop()!, path, type: "file" as const, content: lines.join("\n"),
  });
  const page = (lines: string[]) => f("app/page.tsx", ["export default function P(){return (<main>", ...lines, "</main>)}"]);
  const om = (lines: string[]) => f("app/om/page.tsx", ["export default function O(){return (<main>", ...lines, "</main>)}"]);
  const header = (line: string) => f("components/site-header.tsx", ["export function H(){return (<header>", line, "</header>)}"]);
  const footer = (line: string) => f("components/site-footer.tsx", ["export function F(){return (<footer>", line, "</footer>)}"]);
  const enc = (url: string) => `/_next/image?url=${encodeURIComponent(url)}&w=3840&q=75`;
  const img = (alt: string | null | undefined, src: string | null | undefined, className: string | null = "x"): Hint =>
    ({ tag: "img", className, text: null, ...(alt !== undefined && { alt }), ...(src !== undefined && { src }) });
  const backslash = String.fromCharCode(92);
  const outcome = (files: ReturnType<typeof f>[], hint: Hint): string => {
    const result = matchCapturedElementWithCandidates(buildJsxElementRegistry(files), hint);
    if (result.match) return `${result.match.item.filePath}:${result.match.item.lineNumber}`;
    if (result.candidates) return `osäker ${result.candidates.filePath}:[${result.candidates.lineNumbers.join(",")}]`;
    return "ingen";
  };

  const cases: [string, ReturnType<typeof f>[], Hint, string][] = [
    ["N1 alt med &amp;, tvilling med okänt alt och samma src", [page(['<img src="/a.jpg" alt="Kaffe &amp; kaka" className="x" />', '<img src="/a.jpg" alt={t} className="x" />'])], img("Kaffe & kaka", "/a.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N2 samma som N1 i olika filer", [header('<img src="/a.jpg" alt="Kaffe &amp; kaka" className="x" />'), footer('<img src="/a.jpg" alt={t} className="x" />')], img("Kaffe & kaka", "/a.jpg"), "ingen"],
    ["N3 alt med &amp;, tvilling med annat fast alt", [page(['<img src={a} alt="Kaffe &amp; kaka" className="x" />', '<img src={b} alt="Te" className="x" />'])], img("Kaffe & kaka", "/a.jpg"), "app/page.tsx:2"],
    ["N4 alt med &quot; och &#39;", [page(['<img src={a} alt="&quot;Hamnen&quot; vid &#39;Asperö&#39;" className="x" />', '<img src={b} alt="Fyren" className="x" />'])], img(`"Hamnen" vid 'Asperö'`, "/a.jpg"), "app/page.tsx:2"],
    ["N5 alt med blanksteg runt", [page(['<img src={a} alt="  Hamnen " className="x" />', '<img src={b} alt="Fyren" className="x" />'])], img("Hamnen", "/a.jpg"), "app/page.tsx:2"],
    ["N6 alt med radbrytning och dubbla blanksteg", [page(['<img src={a} alt="Hamnen\n    i  Asperö" className="x" />', '<img src={b} alt="Fyren" className="x" />'])], img("Hamnen i Asperö", "/a.jpg"), "app/page.tsx:2"],
    ["N7 /_next/image med basväg", [page(['<Image src="/a.jpg" alt={a} className="x" />', '<Image src="/b.jpg" alt={b} className="x" />'])], img("A", "/base/_next/image?url=%2Fb.jpg&w=640&q=75"), "app/page.tsx:3"],
    ["N8 /_next/image på en CDN-värd", [page(['<Image src="/a.jpg" alt={a} className="x" />', '<Image src="/b.jpg" alt={b} className="x" />'])], img("A", "https://cdn.example.com/_next/image?url=%2Fa.jpg&w=640&q=75"), "app/page.tsx:2"],
    ["N9 egen bildladdare på en annan värd är okänd", [page(['<Image src="/a.jpg" alt="Hamnen" className="x" />', '<Image src={b} alt="Hamnen" className="x" />'])], img("Hamnen", "https://res.cloudinary.com/demo/image/upload/w_640/a.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N10 srcSet bredvid fast src", [page(['<img srcSet="/a-2x.jpg 2x" src="/a.jpg" alt={a} className="x" />', '<img srcSet="/b-2x.jpg 2x" src="/b.jpg" alt={b} className="x" />'])], img("A", "/b.jpg"), "app/page.tsx:3"],
    ["N11 bara srcSet", [page(['<img srcSet="/a-2x.jpg 2x" alt={a} className="x" />', '<img srcSet="/b-2x.jpg 2x" alt={b} className="x" />'])], img("A", null), "osäker app/page.tsx:[2,3]"],
    ["N12 picture med source och img två gånger", [page(['<picture><source srcSet="/a.webp" type="image/webp" /><img src="/a.jpg" alt="A" className="x" /></picture>', '<picture><source srcSet="/b.webp" type="image/webp" /><img src="/b.jpg" alt="B" className="x" /></picture>'])], img("B", "/b.jpg"), "app/page.tsx:3"],
    ["N13 bakgrundsbild i style, ingen img", [page(['<div className="hero" style={{ backgroundImage: "url(/a.jpg)" }}>Hej</div>', '<div className="hero" style={{ backgroundImage: "url(/b.jpg)" }}>Hej</div>'])], { tag: "div", className: "hero", text: "Hej" }, "osäker app/page.tsx:[2,3]"],
    ["N14 importerad bild (uttryck) mot fast alt", [page(['<Image src={hero} alt="Hero" className="x" />', '<Image src={other} alt="Annan" className="x" />'])], img("Hero", enc("/_next/static/media/hero.abc.jpg")), "app/page.tsx:2"],
    ["N15 samma bild två gånger på olika rader", [page(['<img src="/a.jpg" alt="A" className="x" />', "<p>mellan</p>", '<img src="/a.jpg" alt="A" className="x" />'])], img("A", "/a.jpg"), "osäker app/page.tsx:[2,4]"],
    ["N16 samma bild två gånger på samma rad: raden utan kolumn", [page(['<img src="/a.jpg" alt="A" className="x" /><img src="/a.jpg" alt="A" className="x" />'])], img("A", "/a.jpg"), "app/page.tsx:2"],
    ["N17 en div med samma klasser räknas inte", [page(['<div className="x" />', '<img src="/a.jpg" alt="A" className="x" />', '<img src="/b.jpg" alt="B" className="x" />'])], img("B", "/b.jpg"), "app/page.tsx:4"],
    ["N18 sidan utan alt: tomt alt mot okänt i samma fil", [page(['<img src={a} alt="" className="x" />', '<img src={b} alt={t} className="x" />'])], img(null, "/b.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N19 sidan utan alt: tomt alt mot saknat i olika filer", [header('<img src={a} alt="" className="x" />'), footer('<img src={b} className="x" />')], img(null, "/b.jpg"), "ingen"],
    ["N20 sidan utan alt: fast alt bort, okänd ensam", [page(['<img src={a} alt="Logga" className="x" />', '<img src={b} alt={t} className="x" />'])], img(null, "/b.jpg"), "ingen"],
    ["N21 strängliteral med JS-escape är okänd", [page([`<img src="/a.jpg" alt={"S${backslash}u00e5gen"} className="x" />`, '<img src="/a.jpg" alt={t} className="x" />'])], img("Sågen", "/a.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N22 next/image med blanksteg runt src", [page(['<Image src=" /a.jpg " alt="Hamnen" className="x" />', '<Image src={b} alt="Hamnen" className="x" />'])], img("Hamnen", enc(" /a.jpg ")), "osäker app/page.tsx:[2,3]"],
    ["N23 data-alt räknas inte", [page(['<img src={a} data-alt="B" alt={x} className="x" />', '<img src={b} alt="B" className="x" />'])], img("B", "/b.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N24 alt={ 'Hamnen' } med blanksteg i klamrarna", [page(["<img src={a} alt={ 'Hamnen' } className=\"x\" />", '<img src={b} alt="Fyren" className="x" />'])], img("Hamnen", "/a.jpg"), "app/page.tsx:2"],
    ["N25 mall utan uttryck är okänd", [page(['<img src={a} alt={`Hamnen`} className="x" />', '<img src={b} alt="Fyren" className="x" />'])], img("Hamnen", "/a.jpg"), "ingen"],
    ["N26 två fasta i en fil och en okänd i en annan", [page(['<img src="/a.jpg" alt="A" className="x" />', '<img src="/b.jpg" alt="B" className="x" />']), om(['<img src={s} alt={t} className="x" />'])], img("A", "/a.jpg"), "ingen"],
    ["N27 alt som skiljer först efter 160 tecken", [page([`<img src={a} alt="${"x".repeat(160)}A" className="x" />`, `<img src={b} alt="${"x".repeat(160)}B" className="x" />`])], img("x".repeat(160), "/a.jpg"), "osäker app/page.tsx:[2,3]"],
    ["N28 svg utan optimering, rå src", [page(['<Image src="/a.svg" alt={a} className="x" />', '<Image src="/b.svg" alt={b} className="x" />'])], img("A", "/b.svg"), "app/page.tsx:3"],
    ["N29 spridda attribut efter fast alt", [page(['<Image alt="A" src="/a.jpg" {...rest} className="x" />', '<Image alt="A" src="/b.jpg" className="x" />'])], img("A", "/a.jpg"), "ingen"],
    ["N30 inga alt eller src i markeringen", [page(['<img src="/a.jpg" alt="A" className="x" />', '<img src="/b.jpg" alt="B" className="x" />'])], img(undefined, undefined), "osäker app/page.tsx:[2,3]"],
    ["N31 under tröskeln lyfts inte", [page(['<img src="/a.jpg" alt="A" />']), om(["<img src={s} alt={t} />"])], img("A", "/a.jpg", null), "ingen"],
    ["N32 src med &amp; i frågesträngen", [page(['<img src="/a.jpg?w=1&amp;h=2" alt="Hamnen" className="x" />', '<img src={b} alt="Hamnen" className="x" />'])], img("Hamnen", "/a.jpg?w=1&h=2"), "osäker app/page.tsx:[2,3]"],
  ];
  // R2-3 och ogiltiga adresser: egna fall utöver granskarens.
  const loaderTwins = page(['<Image src="/a.jpg" alt="A" className="x" />', '<Image src="/b.jpg" alt="A" className="x" />']);
  const extra: [string, ReturnType<typeof f>[], Hint, string][] = [
    ["egen laddare på annan värd med ogenomskinlig adress är okänd", [loaderTwins], img("A", "https://res.cloudinary.com/demo/image/upload/v1/hamn_x1"), "osäker app/page.tsx:[2,3]"],
    ["egen laddare: frågeparameter med källans adress är lika", [loaderTwins], img("A", "/resize?src=%2Fb.jpg&w=640"), "app/page.tsx:3"],
    // På en annan värd är rad 2:s rotrelativa adress okänd, så båda står kvar.
    ["egen laddare på annan värd: frågeparametern räcker inte för att utesluta", [loaderTwins], img("A", "https://img.example.com/resize?src=%2Fb.jpg&w=640"), "osäker app/page.tsx:[2,3]"],
    ["egen laddare på samma värd som innehåller källans adress är okänd", [loaderTwins], img("A", "/bilder/w640/a.jpg"), "app/page.tsx:2"],
    ["ogiltig adress som innehåller källans är okänd", [loaderTwins], img("A", "http://[/b.jpg"), "app/page.tsx:3"],
    // Toppen står i två filer, men den andra filens bild har ett annat fast alt:
    // filen avgörs av de som står kvar, inte av hela toppen.
    ["delad topp i två filer, den ena utesluten: osäker i den kvarvarande filen", [page(["<img src={a} alt={t} className=\"x\" />", "<img src={b} alt={u} className=\"x\" />"]), footer('<img src="/t.jpg" alt="Te" className="x" />')], img("Kaffe", "/k.jpg"), "osäker app/page.tsx:[2,3]"],
  ];

  it("har alla 32 fall", () => {
    expect(cases).toHaveLength(32);
  });

  it.each(extra)("%s", (_name, files, hint, expected) => {
    expect(outcome(files, hint)).toBe(expected);
  });

  it.each(cases)("%s", (_name, files, hint, expected) => {
    expect(outcome(files, hint)).toBe(expected);
  });

  it("N16: samma rad ger ingen kolumn", () => {
    const match = matchCapturedElementWithCandidates(buildJsxElementRegistry([cases[15]![1][0]!]), cases[15]![2]).match;
    expect(match?.item).not.toHaveProperty("column");
  });

  it("fasta värden avkodas som JSX gör; okända entiteter och JS-escape är okända", () => {
    const registry = buildJsxElementRegistry([page([
      '<img src="/a.jpg?w=1&amp;h=2" alt="&#8220;Ja&#x201D; &hellip;" className="x" />',
      '<img src="/b.jpg" alt="Okänd &zzz; entitet" className="x" />',
      `<img src={"/c${backslash}u002ejpg"} alt={"Kaffe &amp; kaka"} className="x" />`,
    ])]);
    expect(registry.filter((item) => item.tag === "img").map((item) => [item.alt, item.src])).toEqual([
      ["“Ja” …", "/a.jpg?w=1&h=2"],
      [null, "/b.jpg"],
      ["Kaffe &amp; kaka", null],
    ]);
  });
});
