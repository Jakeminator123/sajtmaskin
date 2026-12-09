import { describe, expect, it } from "vitest";
import { openingPhotoSearch } from "./opening-photo-subject";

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
    expect(openingPhotoSearch(subject)).toEqual({ kind: "search", subject: expected });
  });

  it("keeps the brief's exclusions as English exclusions the relevance check reads", () => {
    expect(openingPhotoSearch("Ett neutralt arbetsbord med papper, utan identifierbara personer eller logotyper."))
      .toEqual({ kind: "search", subject: "desk paper without people logo" });
  });

  it.each([
    "Godkänt översiktsfoto av Aions hall om företaget tillhandahåller det.",
    "I första hand ett godkänt porträttbeskuret foto från Tjuven, om ett sådant finns.",
    "Godkända breda filmstillbilder och fotografier från företagets egna produktioner. Visa märkta platshållare tills materialet finns.",
    "Enda bildmotiv: kundens testbild på https://sajtmaskin.se/images/rocket-logo.webp.",
    "Ett varmt foto av salongen i kvällsljus.",
    "Bild på vår personal vid disken.",
  ])("does not let stock stand in for the company's own photo: «%s»", (subject) => {
    expect(openingPhotoSearch(subject)).toEqual({ kind: "skip", reason: "customer-photo" });
  });

  it("searches the generic scene when the own photo is only a preference", () => {
    expect(openingPhotoSearch("Bred startbild med en liten grupp hundar som nosar och rör sig lugnt utomhus. Använd i första hand ett foto som företaget har godkänt."))
      .toEqual({ kind: "search", subject: "dog" });
    expect(openingPhotoSearch("En ljus vardagsmiljö, som godkänd eller genererad illustrationsbild."))
      .toEqual({ kind: "search", subject: "living room" });
  });

  it("does not search a photo for a diagram or an abstract drawing", () => {
    expect(openingPhotoSearch("Stiliserad rörsektion där befintligt avloppsrör och ny insida är tydligt markerade."))
      .toEqual({ kind: "skip", reason: "not-photographic" });
  });

  it("reads art direction and verbs as such, not as subjects", () => {
    // «rör sig» is a verb, «landskapsformat» a format, «vägg» a backdrop.
    expect(openingPhotoSearch("Genererad illustrationsbild: prydligt monterade elrör mot en ljus vägg, i landskapsformat."))
      .toEqual({ kind: "search", subject: "electrical" });
    expect(openingPhotoSearch("Ett handdrejat kärl i närbild där drejringarna syns.")).toEqual({ kind: "search", subject: "pottery" });
  });

  it("leaves English and unrecognized subjects to the existing search", () => {
    expect(openingPhotoSearch("wood workshop")).toEqual({ kind: "keep" });
    expect(openingPhotoSearch("Matsal i kvällsljus med dukade bord och levande ljus")).toEqual({ kind: "search", subject: "dining room table" });
    expect(openingPhotoSearch("En känsla av lugn och närvaro.")).toEqual({ kind: "keep" });
  });
});
