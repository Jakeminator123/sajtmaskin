import type { StageId } from "../../app/demo/builder/canvas/stages";

export const initCustomerStudy = {
  report: "docs/plans/active/2026-11-30-initgenerering/prov/resultat.md",
  observations: [
    ["Mira Sand, två versioner", "Samma variant, mall och strukturella läge gav olika bildordning på mobil. Kontaktlänken fungerade i båda. En version visade ett formulär, den andra en sida utan mottagaradress."],
    ["Runa Signal", "Veckoknappen nådde sju dagar. Alt-texten beskrev en kör med dirigent, men besökaren såg en konsertpublik och ordet JESUS."],
    ["Tallkorn", "Brödknappen nådde tabellen. Alla fyra bröd saknade namn och belopp i beställningen och i de sparade filerna."],
    ["Omloppsverkstan", "Filtret gav två ordrar. På previewadressen fastnade Tillbaka i detaljvyn. I ett isolerat prov återkom båda raderna när komponenten använde den monterade sökvägen. Navigeringsregeln i byggprompten täcker nu previewprefix."],
    ["Strandlinjens ateljé", "Tre verk fanns i galleriet. Det första kunde öppnas, bläddras till nästa och stängas på dator och mobil. Formuläret förklarade att mottagare saknas och gjorde ingen skrivbegäran."],
  ],
} as const;

export const stageEvidence: Record<StageId, { test: string; inspect: string; question?: string }> =
  {
    prompt: {
      test: "src/lib/builder/composer-route.test.ts",
      inspect:
        "Byggval skickar strukturerade fält för bland annat sajttyp, sidantal, stil och ton. De kan läsas tillsammans med prompten i init-anropets metadata.",
    },
    agent: {
      test: "src/lib/openclaw/text-field-actions.start-build.test.ts",
      inspect:
        "En uttryckligt anlitad agent kan föra över en godkänd byggorder. I den riktiga byggaren går den till motorn. På preview kan en administratör i byggdemon prata med Alina medan byggordern fortfarande simuleras. Den rosa canvasen gör lokala prov.",
    },
    hint: {
      test: "src/lib/gen/scaffolds/matcher.test.ts",
      inspect:
        "Det tidiga förslaget baseras på råprompten. Jämför förslagets id med den scaffold som blir vald efter briefen.",
    },
    brief: {
      test: "src/lib/builder/site-brief-generation.test.ts",
      inspect:
        "Svaret från /api/ai/brief kan vara nyskapat eller cachat. I init-anropets metadata syns en medskickad brief. Pages, sections och visualDirection bär vidare innehåll och form.",
    },
    scaffold: {
      test: "src/lib/gen/scaffolds/matcher.test.ts",
      inspect:
        "I katalogen visas registrerade startfiler, den första routen och dess varianter. En manuell scaffold är ett strukturerat byggval.",
      question: "Vilken startstruktur vill du prova?",
    },
    pages: {
      test: "src/lib/gen/route-plan.test.ts",
      inspect:
        "Ruttplanen äger sökvägen. I den rosa demon visar ett filuppslag om sidfilen redan finns i startmallen. Rubrik och medieplacering kan provas i sektionsskissen.",
      question: "Vilken sida ska visa mediet, och ska det ligga före eller efter rubriken?",
    },
    dossiers: {
      test: "src/lib/gen/orchestrate/native-video-dossier.test.ts",
      question: "Vilka funktioner vill du lägga till på kundens sajt?",
      inspect:
        "Provet visar vilka paket som valdes, vilka alternativ som fanns och vilka integrationsförmågor som sköts upp till F3.",
    },
    variant: {
      test: "src/lib/gen/scaffold-variants/explicit-variant.test.ts",
      inspect:
        "En variant hör till en scaffold. Dess sourceTemplateIds bildar kandidatlistan. En tom lista är ett giltigt utfall.",
      question: "Vilken variant ska ge sajten dess uttryck?",
    },
    reference: {
      test: "src/lib/gen/scaffold-variants/template-inspiration.test.ts",
      inspect:
        "Urvalet kan ge en primär kandidat, en reserv eller ingen referens. En fungerande stillbild visar att bildfilen går att hämta. I versionstelemetrin visar variantSelection.templateDecision skälet till valet, avståendet eller att urvalet hoppades över. Källkvittot visar om bilden kom med i modellunderlaget.",
    },
    addendum: {
      test: "src/lib/gen/scaffold-variants/variant-template-addendum.test.ts",
      inspect:
        "Mallens id slår upp maskinellt genererade eller manuellt granskade utdrag. Arkivets SHA och kurateringen avgör om de är giltiga. Expandera en källmall för att se filnamnen.",
    },
    package: {
      test: "src/lib/gen/orchestrate/source-receipt.test.ts",
      inspect:
        "Här kan du jämföra kundprojektets baspaket med Fly-bildens cache och välja en funktion via dess npm-paket. Källkvittot för en riktig körning redovisar även bild, referenstext och utdrag efter budgetering.",
    },
    code: {
      test: "src/lib/providers/own-engine/generation-stream.golden.test.ts",
      inspect:
        "Den verkliga modellströmmen innehåller händelser och filutdata. Här visar kartan var det överlämnade byggunderlaget börjar användas.",
    },
    verify: {
      test: "src/lib/gen/stream/finalize-version/fast-path.test.ts",
      inspect:
        "Verifiera den aktuella körningens preflight och eventuella reparation mot de filer som modellen faktiskt lämnade.",
    },
    preview: {
      test: "src/lib/gen/preview/preview-session.test.ts",
      inspect:
        "Knyt besökarprovet till versionId och files_revision. Öppna exempelvis ett namngivet projekt och nå kontakt från mobilmenyn. En godkänd integrationsrunda kan följa efter designversionen.",
    },
  };
