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
    ["Flyttkartonger och packmaterial i ett ljust, neutralt rum.", "moving boxes"],
    ["Illustrativ närbild av en sluttande takyta där materialets skarvar ger ett diagonalt mönster.", "roof"],
    ["Träd i en svensk trädgårds- eller skogsmiljö som stämningsbild; märk genererat motiv ”Illustrationsbild”.", "trees garden forest"],
    ["Brett verkstadsmotiv med händer som använder ett verktyg vid service av en bil.", "workshop tools car"],
    ["Omärkt lastbil vid en neutral godsterminal, i brett utsnitt.", "truck"],
    ["Närbild av en kam och frisörsax på ett enfärgat underlag", "comb scissors"],
    ["Ett cykelhjul i ett mekställ med ekrarna tydliga i förgrunden.", "bicycle wheel spokes"],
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
    "Konsertlokal med tom scen, utan publik.",
    "Ett piano i en kyrka, utan kör eller vuxna.",
    "Trädgård med blommor, utan barn.",
    "Frisörsax på ett bord, inga porträtt eller modeller.",
    "Hotellrum med säng, inte inomhusbilder med folk.",
    "Strand och hav, undvik utomhusbilder med ansikten.",
    "Ett kontor med skrivbord, utan skärmar eller text.",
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
    expect(search("Ett kontor med skrivbord, inte en verkstad.")).toBe("office desk");
    expect(search("Ett kontor med skrivbord, ej verkstad.")).toBe("office desk");
  });

  it.each([
    "Godkänt översiktsfoto av Aions hall om företaget tillhandahåller det.",
    "I första hand ett godkänt porträttbeskuret foto från Tjuven, om ett sådant finns.",
    "Godkända breda filmstillbilder och fotografier från företagets egna produktioner. Visa märkta platshållare tills materialet finns.",
    "Enda bildmotiv: kundens testbild på https://sajtmaskin.se/images/rocket-logo.webp.",
    "Ett varmt foto av salongen i kvällsljus.",
    "Bild på vår personal vid disken.",
    "Använd våra egna bilder från verkstaden.",
  ])("does not let stock stand in for the company's own photo: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "skip", reason: "customer-photo" });
  });

  it("searches the generic scene when the own photo is only a preference", () => {
    expect(search("Bred startbild med en liten grupp hundar som nosar och rör sig lugnt utomhus. Använd i första hand ett foto som företaget har godkänt."))
      .toBe("dog");
    expect(search("En ljus vardagsmiljö, som godkänd eller genererad illustrationsbild.")).toBe("living room");
    expect(search("Godkänt foto av salongen, annars en frisörsax och en kam på ett bord.")).toBe("scissors comb table");
  });

  it("does not take spring, a minute, handmade or iconic for the company's own photo or a drawing", () => {
    expect(search("Ett äppelträd en tidig vår, med blommor.")).toBe("flowers");
    expect(search("Fem minuter till stranden, 5 min promenad.")).toBe("beach");
    expect(search("Keramik formad med egna händer på en drejskiva.")).toBe("ceramics pottery");
    expect(search("En ikonisk fyr vid en kust.")).toBe("coast");
  });

  it("drops a word rather than translate it wrong", () => {
    // Adjectives in -t, homographs and words with a second meaning.
    expect(search("En stolt hund på en gård.")).toBe("dog");
    expect(search("Hårt arbetande händer med en hammare.")).toBe("hammer");
    expect(search("Ett nyckelfärdigt hus vid en äng.")).toBe("house meadow");
    expect(search("Två koppar på ett bord.")).toBe("table");
    expect(search("Gamla städer och bröder vid ett bord.")).toBe("table");
    expect(search("En köksarmatur i ett ljust badrum.")).toBe("bathroom");
    expect(search("Designelement i ett vardagsrum.")).toBe("living room");
  });

  it("does not search a photo for a diagram or an abstract drawing", () => {
    expect(openingPhotoSearch("Stiliserad rörsektion där befintligt avloppsrör och ny insida är tydligt markerade."))
      .toEqual({ kind: "skip", reason: "not-photographic" });
  });

  it("reads art direction and verbs as such, not as subjects", () => {
    // «rör sig» is a verb, «landskapsformat» a format, «vägg» a backdrop.
    expect(search("Genererad illustrationsbild: prydligt monterade elrör mot en ljus vägg, i landskapsformat.")).toBe("electrical");
    expect(search("Ett handdrejat kärl i närbild där drejringarna syns.")).toBe("pottery");
  });

  it("leaves English and unrecognized subjects to the existing search", () => {
    expect(openingPhotoSearch("wood workshop")).toEqual({ kind: "keep" });
    expect(search("Matsal i kvällsljus med dukade bord och levande ljus")).toBe("dining room table");
    expect(openingPhotoSearch("En känsla av lugn och närvaro.")).toEqual({ kind: "keep" });
  });
});
