import { describe, expect, it } from "vitest";
import { openingPhotoSearch } from "./opening-photo-subject";

// Snapshot over a corpus: the 62 opening subjects measured live on 2026-12-09
// (campaign builds and the control sample, company names replaced) and
// mergvakten's examples from every review round of #2092. Each line is the
// expected result; a change here is a change in what the opening searches for.
const CORPUS: ReadonlyArray<readonly [string, ReturnType<typeof openingPhotoSearch>]> = [
  [
    "I första hand ett godkänt porträttbeskuret foto från Norrsken, om ett sådant finns.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Godkänt foto av den riktiga entrén om företaget tillhandahåller ett.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Godkänt foto av gårdsbutikens entré, gärna med den verkliga skylten",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Bred illustrativ stämningsbild av klippor och stilla vatten i skärgården, utan anspråk på att visa utsikten från boendet.",
    {
      "kind": "search",
      "subject": "cliffs water archipelago",
      "avoid": "anspråk på att visa utsikten från boendet"
    }
  ],
  [
    "Godkänt översiktsfoto från Norrsken Camping för att visa den faktiska miljön.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Stående stilleben med vikt ljust linne, matt keramik och mjukt sidoljus.",
    {
      "kind": "keep"
    }
  ],
  [
    "Bred startbild med en liten grupp hundar som nosar och rör sig lugnt utomhus. Använd i första hand ett foto som företaget har godkänt.",
    {
      "kind": "search",
      "subject": "dog",
      "avoid": ""
    }
  ],
  [
    "Genererad, oidentifierbar närbild av nätverksutrustning utan varumärken, skärmdata eller platsmarkörer.",
    {
      "kind": "search",
      "subject": "server without logo screen",
      "avoid": "varumärken, skärmdata eller platsmarkörer"
    }
  ],
  [
    "Godkänd stående bild av naturen omkring gården, med ett motiv som fungerar även i en smal mobilbeskärning.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Illustrativ närbild av en sluttande takyta där materialets skarvar ger ett diagonalt mönster.",
    {
      "kind": "search",
      "subject": "roof",
      "avoid": ""
    }
  ],
  [
    "Bred illustrationsbild av en byggmiljö under ombyggnad, utan synliga logotyper, identifierbara personer eller dramatisk förstörelse.",
    {
      "kind": "search",
      "subject": "construction site renovation without people logo",
      "avoid": "synliga logotyper, identifierbara personer eller dramatisk förstörelse"
    }
  ],
  [
    "Träd i en svensk trädgårds- eller skogsmiljö som stämningsbild; märk genererat motiv ”Illustrationsbild”.",
    {
      "kind": "search",
      "subject": "trees garden",
      "avoid": ""
    }
  ],
  [
    "Genererad illustrationsbild för startsidan: prydligt monterade elrör mot en ljus vägg, med lugn beskärning i landskapsformat.",
    {
      "kind": "search",
      "subject": "electrical",
      "avoid": ""
    }
  ],
  [
    "Stiliserad rörsektion där befintligt avloppsrör och ny insida är tydligt markerade.",
    {
      "kind": "skip",
      "reason": "not-photographic"
    }
  ],
  [
    "Flyttkartonger och packmaterial i ett ljust, neutralt rum.",
    {
      "kind": "keep"
    }
  ],
  [
    "Brett verkstadsmotiv med händer som använder ett verktyg vid service av en bil.",
    {
      "kind": "keep"
    }
  ],
  [
    "Omärkt lastbil vid en neutral godsterminal, i brett utsnitt.",
    {
      "kind": "search",
      "subject": "truck",
      "avoid": ""
    }
  ],
  [
    "Godkända breda filmstillbilder och fotografier från företagets egna produktioner. Visa märkta platshållare tills materialet finns.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Genererad heroillustration med violetta och persikofärgade ljusfält och abstrakta ljudformer, utan text eller logotyper.",
    {
      "kind": "skip",
      "reason": "not-photographic"
    }
  ],
  [
    "Godkänt översiktsfoto av Norrsken hall om företaget tillhandahåller det.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Genererat stämningsstilleben med obrandat glas, keramik och papper för startsidan. Lägg det bredvid texten, inte bakom den.",
    {
      "kind": "search",
      "subject": "glass ceramics paper",
      "avoid": "bakom den"
    }
  ],
  [
    "Genererad öppningsillustration: en omärkt papperspåse på en disk i mjukt dagsljus, utan anspråk på att föreställa Norrsken butik.",
    {
      "kind": "search",
      "subject": "paper bag without shop",
      "avoid": "anspråk på att föreställa Norrsken butik"
    }
  ],
  [
    "En neutral exteriördetalj med ljus sten, glas eller trä, utan skyltar eller identifierbara personer.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ett neutralt arbetsbord med papper utan läsbara uppgifter och en enkel penna, fotograferat i sidoljus.",
    {
      "kind": "search",
      "subject": "desk paper without pen",
      "avoid": "läsbara uppgifter och en enkel penna, fotograferat i sidoljus"
    }
  ],
  [
    "Godkänd exteriörbild från bolaget för startsidan, om en sådan finns.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Godkänd liggande bild från ett verkligt arrangemang, om företaget har en tillgänglig.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Liggande illustrationsbild av en generisk maskindetalj i industrimiljö, utan logotyper eller identifierbar anläggning.",
    {
      "kind": "search",
      "subject": "machine industrial without logo",
      "avoid": "logotyper eller identifierbar anläggning"
    }
  ],
  [
    "En bred flygvy över öppen mark där terrängens former är lätta att läsa. Använd en godkänd bild eller en genererad bild märkt ”Illustrationsbild”.",
    {
      "kind": "search",
      "subject": "aerial view",
      "avoid": ""
    }
  ],
  [
    "En ljus vardagsmiljö utan identifierbara personer, som godkänd eller genererad illustrationsbild.",
    {
      "kind": "search",
      "subject": "living room without people",
      "avoid": "identifierbara personer, som godkänd eller genererad illustrationsbild"
    }
  ],
  [
    "Närbild av en blyertspenna och en linjal på en generisk ritning utan företagsnamn eller läsbar text.",
    {
      "kind": "search",
      "subject": "pencil ruler blueprint without text",
      "avoid": "företagsnamn eller läsbar text"
    }
  ],
  [
    "Stående inspirationsbild av en enkel keramisk vas och skål på en varm, matt yta. Märk bilden «Inspirationsbild» om den är genererad.",
    {
      "kind": "keep"
    }
  ],
  [
    "Genererad öppningsbild i liggande format: racket och boll i rörelse, med en diagonal banlinje. Undvik identifierbara personer, klubbmärken och igenkännbara anläggningar.",
    {
      "kind": "search",
      "subject": "racket ball without people logo",
      "avoid": "identifierbara personer, klubbmärken och igenkännbara anläggningar"
    }
  ],
  [
    "Närbild av en kam och frisörsax på ett enfärgat underlag",
    {
      "kind": "keep"
    }
  ],
  [
    "En genererad, schematisk robotarm med styrpanel, i liggande format och utan produktmärkning.",
    {
      "kind": "skip",
      "reason": "not-photographic"
    }
  ],
  [
    "Ett abstrakt collage av pappersmarginaler och linjer som anspelar på en tidningssida utan läsbar text",
    {
      "kind": "skip",
      "reason": "not-photographic"
    }
  ],
  [
    "Närbild på en mässingskoppling och ett kopparrör mot en ljus, matt yta.",
    {
      "kind": "keep"
    }
  ],
  [
    "Enda bildmotiv: kundens testbild på https://sajtmaskin.se/images/rocket-logo.webp.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "En enkel rörböj eller koppling i borstad metall mot sval, ljus yta.",
    {
      "kind": "keep"
    }
  ],
  [
    "Neutral detaljbild av en rörkoppling i koppar eller mässing.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ett handdrejat kärl i närbild där drejringarna syns.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ett cykelhjul i ett mekställ med ekrarna tydliga i förgrunden.",
    {
      "kind": "search",
      "subject": "bicycle wheel spokes",
      "avoid": ""
    }
  ],
  [
    "En av studions godkända bilder som öppningsmotiv för bildurvalet.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Ljus behandlingsstol i en lugn tandvårdsklinik, utan identifierbara patienter.",
    {
      "kind": "keep"
    }
  ],
  [
    "Nybakat surdegsbröd på en mjölad bänk i tidigt morgonljus.",
    {
      "kind": "keep"
    }
  ],
  [
    "En lös bukett säsongsblommor i en enkel glasvas mot ljus vägg.",
    {
      "kind": "keep"
    }
  ],
  [
    "Närbild av glasögonbågar på en ljus hylla, utan varumärken.",
    {
      "kind": "keep"
    }
  ],
  [
    "En bil på en lugn landsväg i dagsljus, utan registreringsskylt eller personer.",
    {
      "kind": "search",
      "subject": "car without people sign",
      "avoid": "registreringsskylt eller personer"
    }
  ],
  [
    "Hyvlade bräder och snickarverktyg på en arbetsbänk i verkstadsljus.",
    {
      "kind": "keep"
    }
  ],
  [
    "Målarroller och färgburk på ett skyddspapper i ett ljust rum under renovering.",
    {
      "kind": "keep"
    }
  ],
  [
    "Närbild av en nyckel i ett dörrlås mot neutral bakgrund.",
    {
      "kind": "keep"
    }
  ],
  [
    "Rullade yogamattor i en lugn, ljus sal med trägolv.",
    {
      "kind": "keep"
    }
  ],
  [
    "Färsk fisk på is i en disk, utan prislappar.",
    {
      "kind": "search",
      "subject": "fresh fish",
      "avoid": "prislappar"
    }
  ],
  [
    "Öppen golfbana i morgondimma med flagga på greenen.",
    {
      "kind": "search",
      "subject": "golf",
      "avoid": ""
    }
  ],
  [
    "Valpar som leker i gräset en solig dag.",
    {
      "kind": "search",
      "subject": "dog grass",
      "avoid": ""
    }
  ],
  [
    "Bokhyllor fulla med böcker i en mysig butik, utan synliga titlar.",
    {
      "kind": "keep"
    }
  ],
  [
    "En glasstrut med två kulor mot en pastellfärgad vägg.",
    {
      "kind": "search",
      "subject": "ice cream",
      "avoid": ""
    }
  ],
  [
    "Ett nyputsat fönster med regndroppar och utsikt mot grönska.",
    {
      "kind": "search",
      "subject": "window",
      "avoid": ""
    }
  ],
  [
    "Godkänt foto av salongen om ägaren skickar ett.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Hantlar i ett ställ i ett ljust gym, utan personer.",
    {
      "kind": "search",
      "subject": "dumbbells gym without people",
      "avoid": "personer"
    }
  ],
  [
    "En rad begagnade bilar på en uppställningsplats i kvällsljus.",
    {
      "kind": "search",
      "subject": "car",
      "avoid": ""
    }
  ],
  [
    "Elcentral med prydligt dragna kablar, utan synliga märken.",
    {
      "kind": "search",
      "subject": "electrical cables without logo",
      "avoid": "synliga märken"
    }
  ],
  [
    "Kamera och objektiv på ett träbord i sidoljus.",
    {
      "kind": "keep"
    }
  ],
  [
    "Konsertlokal med tom scen, utan publik.",
    {
      "kind": "keep"
    }
  ],
  [
    "Konsertlokal med tom scen, ej publik.",
    {
      "kind": "keep"
    }
  ],
  [
    "Strand och hav, utan båtar.",
    {
      "kind": "search",
      "subject": "beach sea without boat",
      "avoid": "båtar"
    }
  ],
  [
    "Hantverkare från Bröderna Karlsson i arbete.",
    {
      "kind": "keep"
    }
  ],
  [
    "Foto av ägarens egna keramik på en hylla.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Körsångare repeterar i en ljus sal med höga fönster.",
    {
      "kind": "keep"
    }
  ],
  [
    "Sjuksköterska hjälper en patient i en stol.",
    {
      "kind": "keep"
    }
  ],
  [
    "Körsångare repeterar i en kyrka. Mjukt ljus från höga fönster.",
    {
      "kind": "keep"
    }
  ],
  [
    "Körsångare med noter, mjukt ljus genom höga fönster.",
    {
      "kind": "keep"
    }
  ],
  [
    "Körsångare repeterar. Ljus sal med höga fönster.",
    {
      "kind": "keep"
    }
  ],
  [
    "Körsångare med dirigent och flygel i en kyrka.",
    {
      "kind": "keep"
    }
  ],
  [
    "Sjuksköterska hjälper en äldre patient. Ljus miljö med växter.",
    {
      "kind": "keep"
    }
  ],
  [
    "Fiskebåtar i en hamn.",
    {
      "kind": "keep"
    }
  ],
  [
    "Sportfiske vid en sjö i gryningen.",
    {
      "kind": "keep"
    }
  ],
  [
    "Fiskare drar upp nät från en båt.",
    {
      "kind": "keep"
    }
  ],
  [
    "Kontor utan personer, med skrivbord och datorer.",
    {
      "kind": "search",
      "subject": "office without people",
      "avoid": "personer, med skrivbord och datorer"
    }
  ],
  [
    "Godkänt foto av salongen utan kunder, annars en frisörsalong med speglar.",
    {
      "kind": "search",
      "subject": "hair salon without people",
      "avoid": "kunder, annars en frisörsalong med speglar"
    }
  ],
  [
    "Ett eget badrum.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "En egen sal.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Höga fönster i en kyrka där kören repeterar.",
    {
      "kind": "search",
      "subject": "window",
      "avoid": ""
    }
  ],
  [
    "En flygel i en kyrka där kören repeterar.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ett kafé med bord, utan gäster.",
    {
      "kind": "search",
      "subject": "cafe table without people",
      "avoid": "gäster"
    }
  ],
  [
    "Höga pallar vid en bardisk.",
    {
      "kind": "keep"
    }
  ],
  [
    "Fisk som simmar i klart vatten.",
    {
      "kind": "keep"
    }
  ],
  [
    "Kärl av koppar i ett bryggeri.",
    {
      "kind": "keep"
    }
  ],
  [
    "Mottagningen i festsalen.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ensam segelbåt på havet, inga andra båtar i bild.",
    {
      "kind": "keep"
    }
  ],
  [
    "En vuxen hund på en äng, inga valpar.",
    {
      "kind": "keep"
    }
  ],
  [
    "Ett kafé, inte en restaurang utan ett mysigt kafé.",
    {
      "kind": "keep"
    }
  ],
  [
    "Kontor utan personer med skrivbord och datorer.",
    {
      "kind": "search",
      "subject": "office without people desk laptop",
      "avoid": "personer med skrivbord och datorer"
    }
  ],
  [
    "Hund utan koppel i en park med andra hundar.",
    {
      "kind": "keep"
    }
  ],
  [
    "Vår kör repeterar i en kyrka.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ],
  [
    "Ett arbetsbord med papper, utan företagets logotyp.",
    {
      "kind": "skip",
      "reason": "customer-photo"
    }
  ]
];

describe("openingPhotoSearch corpus", () => {
  it.each(CORPUS)("«%s»", (subject, expected) => {
    expect(openingPhotoSearch(subject)).toEqual(expected);
  });
});
