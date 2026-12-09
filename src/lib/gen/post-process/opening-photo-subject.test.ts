import { describe, expect, it } from "vitest";
import { openingPhotoSearch } from "./opening-photo-subject";
import { photoIsDescribedAsEmpty, photoMatchesExclusion, stockPhotoOrder } from "./stock-photo-exclusions";

const search = (subject: string) => {
  const result = openingPhotoSearch(subject);
  return result.kind === "search" ? result.subject : result;
};

// Subjects copied from the campaign builds of 2026-12-09 (DEV design plans).
describe("openingPhotoSearch", () => {
  it.each([
    ["Illustrativ närbild av en sluttande takyta där materialets skarvar ger ett diagonalt mönster.", "roof"],
    ["Träd i en svensk trädgårds- eller skogsmiljö som stämningsbild; märk genererat motiv ”Illustrationsbild”.", "trees garden"],
    ["Omärkt lastbil vid en neutral godsterminal, i brett utsnitt.", "truck"],
    ["Ett cykelhjul i ett mekställ med ekrarna tydliga i förgrunden.", "bicycle wheel spokes"],
    ["Genererad illustrationsbild för startsidan: prydligt monterade elrör mot en ljus vägg, med lugn beskärning i landskapsformat.", "electrical"],
    ["Flyttkartonger i ett ljust, neutralt rum.", "moving boxes"],
  ])("turns «%s» into the English search subject «%s»", (subject, expected) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "search", subject: expected, avoid: "" });
  });

  it("adds the brief's exclusions in English and passes the Swedish ones on unchanged", () => {
    expect(openingPhotoSearch("Ett neutralt arbetsbord med papper, utan identifierbara personer eller logotyper."))
      .toEqual({ kind: "search", subject: "desk paper without people logo", avoid: "identifierbara personer eller logotyper" });
  });

  // Mergvakten on #2092: «inte», «modeller» and the traits (publik, scen,
  // inomhus, porträtt …) were exclusions the relevance check read in the
  // Swedish subject. Every one of them must still apply after the translation.
  it.each([
    "Kontor med skrivbord, inte några personer.",
    "Konsert med tom scen, utan publik.",
    "Ett piano i en kyrka, utan kör eller vuxna.",
    "Trädgård med blommor, utan barn.",
    "En sax på ett bord, inga porträtt eller modeller.",
    "Hotellrum med säng, inte inomhusbilder med folk.",
    "Strand och hav, undvik utomhusbilder med ansikten.",
    "Ett kontor med skrivbord, utan skärmar eller text.",
    "Kontor utan personer, med skrivbord och datorer.",
  ])("keeps every exclusion the relevance check read before: «%s»", (subject) => {
    const result = openingPhotoSearch(subject);
    expect(result.kind).toBe("search");
    if (result.kind !== "search") return;
    const before = stockPhotoOrder(subject).excluded;
    const after = [result.avoid, ...stockPhotoOrder(result.subject).excluded];
    const descriptions = [
      "people working at a desk in an office", "empty office desk", "concert audience in front of a stage",
      "a choir of adults singing in a church", "children playing in a garden with flowers",
      "portrait of a model holding scissors", "hair salon scissors on a table", "piano in an empty church",
      "hotel room interior with a bed", "faces of friends outdoors on a beach", "laptop screen with text on a desk",
    ];
    const rejected = (exclusions: readonly string[], description: string) =>
      photoMatchesExclusion(description, exclusions, photoIsDescribedAsEmpty(description));
    const rejectedBefore = descriptions.filter((description) => rejected(before, description));
    expect(rejectedBefore.length).toBeGreaterThan(0);
    expect(rejectedBefore.filter((description) => !rejected(after, description))).toEqual([]);
  });

  it("does not search for what the brief excludes with «inte» or «ej»", () => {
    expect(search("Ett kontor med skrivbord, inte en verkstad.")).toBe("office desk without workshop");
    expect(search("Ett kontor med skrivbord, ej verkstad.")).toBe("office desk without workshop");
  });

  it.each([
    "Godkänt översiktsfoto av Aions hall om företaget tillhandahåller det.",
    "I första hand ett godkänt porträttbeskuret foto från Tjuven, om ett sådant finns.",
    "Godkända breda filmstillbilder och fotografier från företagets egna produktioner. Visa märkta platshållare tills materialet finns.",
    "Enda bildmotiv: kundens testbild på https://sajtmaskin.se/images/rocket-logo.webp.",
    "Ett varmt foto av salongen i kvällsljus.",
    "Bild på vår personal vid disken.",
    "Använd våra egna bilder från verkstaden.",
    // Details after a request for the own photo describe that photo, not a stock scene.
    "Företagets egna lokaler. Höga fönster och ljust.",
  ])("does not let stock stand in for the company's own photo: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "skip", reason: "customer-photo" });
  });

  it("searches the generic scene when the own photo is only a preference", () => {
    expect(search("Bred startbild med en liten grupp hundar som nosar och rör sig lugnt utomhus. Använd i första hand ett foto som företaget har godkänt."))
      .toBe("dog");
    expect(search("En ljus vardagsmiljö, som godkänd eller genererad illustrationsbild.")).toBe("living room");
    expect(search("Godkänt foto av salongen, annars en sax och en kam på ett bord.")).toBe("scissors comb table");
  });

  it("does not take spring, a minute, handmade or iconic for the company's own photo or a drawing", () => {
    expect(search("Blommor i en trädgård en tidig vår.")).toBe("flowers garden");
    expect(search("En strand nära stugan, 5 min promenad.")).toBe("cabin beach");
    expect(search("Keramik på en drejskiva, formad med egna händer.")).toBe("ceramics pottery");
    expect(search("Ikonisk kust med en fyr.")).toBe("coast");
  });

  it("drops a word rather than translate it wrong", () => {
    // Adjectives in -t, homographs and words with a second meaning.
    expect(search("En stolt hund på en gård.")).toBe("dog");
    expect(search("En hammare i hårt arbetande händer.")).toBe("hammer");
    expect(search("Ett nyckelfärdigt hus vid en äng.")).toBe("house meadow");
    expect(search("Ett bord med två koppar.")).toBe("table");
    expect(search("Ett bord bland gamla städer och bröder.")).toBe("table");
    expect(search("Ett badrum med köksarmatur.")).toBe("bathroom");
    expect(search("Ett vardagsrum med designelement.")).toBe("living room");
    // Control sample 2026-12-09: «fish» alone found a clownfish in an aquarium for a fish shop.
    expect(search("Färsk fisk på is i en disk, utan prislappar.")).toBe("fresh fish");
  });

  // Mergvakten on 6d630efbe, N1–N5.
  const rejects = (subject: string, description: string) => {
    const result = openingPhotoSearch(subject);
    if (result.kind !== "search") throw new Error(`no search for «${subject}»`);
    // As image-materializer.ts passes them: `avoid`, plus the subject's own «without» part.
    const exclusions = [result.avoid, ...stockPhotoOrder(result.subject).excluded];
    return photoMatchesExclusion(description, exclusions, photoIsDescribedAsEmpty(description));
  };

  it("N1: reads «ej» as an exclusion the relevance check applies", () => {
    expect(rejects("Konsert med tom scen, ej publik.", "concert audience in front of a lit stage")).toBe(true);
  });

  it("N2: excludes a Swedish thing in the English words of the photo's description", () => {
    expect(search("Strand och hav, utan båtar.")).toBe("beach sea without boat");
    expect(rejects("Strand och hav, utan båtar.", "boats on a sandy beach by the sea")).toBe(true);
    expect(rejects("Strand och hav, utan båtar.", "empty sandy beach by the sea")).toBe(false);
    expect(rejects("Gata i en stad, inte några bilar.", "cars parked on a city street")).toBe(true);
  });

  it("N3: never translates a name", () => {
    expect(openingPhotoSearch("Hantverkare från Bröderna Karlsson i arbete.")).toEqual({ kind: "keep" });
    expect(search("Snickare från Bröderna Ek bygger en trappa.")).toBe("carpentry stairs");
    expect(openingPhotoSearch("Bröderna Ek visar ett bord.")).toEqual({ kind: "keep" });
  });

  it("N4: «egna» before any noun is the company's own", () => {
    expect(openingPhotoSearch("Foto av ägarens egna keramik på en hylla.")).toEqual({ kind: "skip", reason: "customer-photo" });
    expect(openingPhotoSearch("Stallets egna hästar i hagen.")).toEqual({ kind: "skip", reason: "customer-photo" });
  });

  // Mergvakten on 7f0436f07, C and the coordinator's rule 1: when the
  // vocabulary does not know the head of the first scene clause, the search is
  // exactly the one before this translation (`keep`), and no side word from
  // that clause or a later one becomes the subject.
  it.each([
    "Körsångare repeterar i en kyrka. Mjukt ljus från höga fönster.",
    "Körsångare med noter, mjukt ljus genom höga fönster.",
    "Körsångare repeterar. Ljus sal med höga fönster.",
    "Körsångare med dirigent och flygel i en kyrka.",
    "Sjuksköterska hjälper en äldre patient. Ljus miljö med växter.",
    "Körsångare repeterar i en ljus sal med höga fönster.",
    "Sjuksköterska hjälper en patient i en stol.",
    "Körsångare och en flygel i en kyrka.",
    "Körsångare omger en flygel.",
    "Mjukt ljus från höga fönster över en trappa.",
    "Musiker spelar på en scen med trummor och gitarr.",
    "Hantverkare lägger takpannor på ett tak.",
    "Barista häller upp kaffe i en kopp.",
    "Elev läser en bok i ett bibliotek.",
    "Tandhygienist vid en stol i en ljus klinik.",
    "Lugn stämning, hav och strand i bakgrunden.",
    "Bokhyllor fulla med böcker i en mysig butik, utan synliga titlar.",
    "Hyvlade bräder och snickarverktyg på en arbetsbänk i verkstadsljus.",
    "Närbild på en mässingskoppling och ett kopparrör mot en ljus, matt yta.",
    // A clause before a colon with content of its own is a scene, not a label.
    "Närbild av en körsångare: höga fönster.",
    "Körsångare i en kyrka, stämningsbild: höga fönster.",
    // A drawing word in a later clause does not stop the search the base makes.
    "Körsångare repeterar i en kyrka. Abstrakt ljus i bakgrunden.",
  ])("searches exactly as before when the head is unknown: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "keep" });
  });

  // The coordinator's rule 2: a word matches only itself and its listed
  // inflections, never inside a compound that is not listed.
  it.each([
    "Fiskebåtar i en hamn.",
    "Sportfiske vid en sjö i gryningen.",
    "Fiskare drar upp nät från en båt.",
    "Fiskar vid en brygga.",
    "Lastbilshjul i en verkstad.",
    "Trägolv i ett vardagsrum.",
    "Rågbröd på ett bord.",
    "Granskog i dimma.",
    "Gatsten i regn.",
    "Trädgårdssax på en bänk.",
    "Blomvas på ett bord.",
    "Skogsmiljö med mossa.",
    "Hunddagis med lekande valpar.",
    "Stolta ägare framför ett hus.",
  ])("never reads a word inside a compound it does not list: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "keep" });
  });

  // Mergvakten on c1df1c8a9, F4: a word with another common meaning is not
  // in the vocabulary, and «fisk» is food only beside a word that says so.
  it.each([
    "Höga pallar vid en bardisk.",
    "Fisk som simmar i klart vatten.",
    "Kärl av koppar i ett bryggeri.",
    "Mottagningen i festsalen.",
    "Ett uttag på banken.",
    "En lyckad affär mellan två bolag.",
    "Hållbar växt i en ny marknad.",
    "Cyklister åker längs en väg.",
    "Skolans flygel med stora fönster.",
    "En tavla i ett klassrum.",
    "Nyckeln till ett tryggt hem.",
    "Ett högt tak i en hall.",
    "En bok i höstskogen.",
    "Ett vitt linne på en galge.",
    "Gäster som skålar i en matsal.",
  ])("does not translate a word with a second meaning: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "keep" });
  });

  it("reads «fisk» as food only beside a word that confirms it", () => {
    expect(search("Färsk fisk på is i en disk.")).toBe("fresh fish");
    expect(search("Fisk i en fiskdisk.")).toBe("fresh fish");
    expect(openingPhotoSearch("Fisk i ett akvarium.")).toEqual({ kind: "keep" });
  });

  // Mergvakten on c1df1c8a9, F3: a search term in its own exclusion lets no photo through.
  it.each([
    "Ensam segelbåt på havet, inga andra båtar i bild.",
    "En vuxen hund på en äng, inga valpar.",
  ])("never searches a term it also excludes: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "keep" });
  });

  it("matches a listed word and its listed inflections", () => {
    expect(search("Hundar i en park.")).toBe("dog park");
    expect(search("Hundarna leker i parken.")).toBe("dog park");
    expect(search("Fisken på is.")).toBe("fresh fish");
    expect(search("Ett kopparrör mot en vägg.")).toBe("pipe");
    expect(search("Flyttlådor i en hall.")).toBe("moving boxes");
  });

  // Mergvakten on 7f0436f07, A and B: an exclusion ends where the picture's
  // content starts again, and never runs on into a fallback.
  it("A: «utan personer, med skrivbord» excludes the people, not the desk", () => {
    expect(search("Kontor utan personer, med skrivbord och datorer.")).toBe("office without people");
    expect(rejects("Kontor utan personer, med skrivbord och datorer.", "empty office with a desk and computers")).toBe(false);
    expect(rejects("Kontor utan personer, med skrivbord och datorer.", "people working in an office")).toBe(true);
  });

  it("B: an exclusion before «annars» does not exclude the fallback scene", () => {
    expect(search("Godkänt foto av salongen utan kunder, annars en frisörsalong med speglar."))
      .toBe("hair salon without people");
  });

  it("does not search a photo for a diagram or an abstract drawing", () => {
    expect(openingPhotoSearch("Stiliserad rörsektion där befintligt avloppsrör och ny insida är tydligt markerade."))
      .toEqual({ kind: "skip", reason: "not-photographic" });
  });

  it("reads art direction and verbs as such, not as subjects", () => {
    // «rör sig» is a verb, «landskapsformat» a format, «vägg» a backdrop.
    expect(search("Genererad illustrationsbild: prydligt monterade elrör mot en ljus vägg, i landskapsformat.")).toBe("electrical");
    expect(search("Genererad öppningsbild i liggande format: racket och boll i rörelse.")).toBe("racket ball");
  });

  it("leaves English and unrecognized subjects to the existing search", () => {
    expect(openingPhotoSearch("wood workshop")).toEqual({ kind: "keep" });
    expect(search("Matsal i kvällsljus med dukade bord och levande ljus")).toBe("dining room table");
    expect(openingPhotoSearch("En känsla av lugn och närvaro.")).toEqual({ kind: "keep" });
  });
});
