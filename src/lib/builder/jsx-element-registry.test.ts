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
