import { describe, expect, it } from "vitest";
import { quickActivities, quickOfferings, sentenceCase } from "./quick-site-activities";

// Registertexter i den form de kommer från Bolagsverket, med stavfel och dubbleringar.
describe("verksamhetsbeskrivningen blir korta, ärliga rubriker", () => {
  it.each([
    ["Rörfusion AB ska bedriva VVS-installationer, rörarbeten och service av värmesystem samt därmed förenlig verksamhet.", ["VVS-installationer", "Rörarbeten och service av värmesystem"]],
    ["Bolaget ska bedriva städ- tjänster, fönsterputs och flyttstädning samt därmed förenlig verksamhet.", ["Städtjänster", "Fönsterputs", "Flyttstädning"]],
    ["Bolaget ska bedriva, uthyrning av lägenheter och förvaltning av fastigheter.", ["Uthyrning av lägenheter och förvaltning av fastigheter"]],
    ["Aktiebolagets ägare kommer bedriva redovisning och lönehantering.", ["Redovisning", "Lönehantering"]],
    ["Verksamheten bedriver konsultverksamhet inom marknadsföring, kommunikation och varumärkesstrategi.", ["Marknadsföring", "Kommunikation", "Varumärkesstrategi"]],
    ["Verksamhetsbeskrivning Bolaget ska bedriva ska bedriva revisionsverksamhet samt därmed föenlig verksmahet.", ["Revisionsverksamhet"]],
    ["Bolaget skatt bedriva snickeri och inredning.", ["Snickeri", "Inredning"]],
    ["Bolaget ska bedriva handel med kläder samt samt accessoarer.", ["Handel med kläder", "Accessoarer"]],
    ["Bolaget ska bedriva e-handel med hemelektronik samt därav förenlig verksamhet.", ["E-handel med hemelektronik"]],
    ["Primär verksamhet är tandvård. Sekunder verksamhet är tandblekning.", ["Tandvård", "Tandblekning"]],
    ["Bolaget ska bedriva restaurang- och Pub-verksamhet samt kunna anordna evenemang.", ["Restaurang- och Pub-verksamhet", "Evenemang"]],
    ["Bolaget ska bedriva projektledning och/ eller delta i projektgrupp.", ["Projektledning och delta i projektgrupp"]],
    ["Bolaget ska tillhandahålla administrativa samt kommersiella och affärsfrämjande tjänster.", ["Administrativa, kommersiella och affärsfrämjande tjänster"]],
    ["Bolaget ska bedriva IT- och kommunikationstjänster samt CE- märkning.", ["IT- och kommunikationstjänster", "CE-märkning"]],
    ["Bolaget ska bedriva konsultverksamhet inom VVS- och energiområdet.", ["Konsultverksamhet inom VVS- och energiområdet"]],
    ["Verksamheten erbjuder redovisning. Tjänsterna omfattar löpande bokföring, avstämningar och årsbokslut.", ["Redovisning", "Löpande bokföring", "Avstämningar", "Årsbokslut"]],
    ["Bolaget ska bedriva hälsa och friskvård. Det omfattar drift av gymanläggning och massage.", ["Hälsa", "Friskvård", "Drift av gymanläggning och massage"]],
  ])("%s", (description, titles) => {
    expect(quickActivities(description, false)).toEqual(titles);
  });

  it("visar aldrig juridisk text, modala verb eller avhuggna sammansättningar", () => {
    const samples = [
      "Verksamhetsbeskrivning Bolaget skall bedriva konsultverksamhet inom byggteknik samt därmed förenlig verksamhet.",
      "Vidare skall bolaget kunna äga aktier. Bolaget ska bedriva målning.",
      "Bolaget kommer att bedriva bygg- och anläggningsarbeten samt annan verksamhet som naturligt hänger ihop med detta.",
    ];
    for (const sample of samples) {
      for (const offering of quickOfferings(sample, false)) {
        const text = `${offering.title} ${offering.description}`;
        expect(text).not.toMatch(/\b(?:bolaget|ska|skall|kunna|förenlig|verksamhetsbeskrivning)\b/iu);
        expect(offering.title).not.toMatch(/-$/u);
      }
    }
  });

  it("delar inte upp en parentes och lämnar inget «ävensom» kvar", () => {
    const vr = "Bolaget ska bedriva utbildningstjänster med hjälp av förstärkt verklighet (Augmented Reality, AR) och utvidgad verklighet (Extended Reality, XR).";
    for (const offering of quickOfferings(vr, false)) {
      const text = `${offering.title} ${offering.description}`;
      expect(text.split("(").length).toBe(text.split(")").length);
    }
    expect(quickActivities("Bolaget skall bedriva utredning, behandling samt forskning inom sjukvård ävensom idka därmed förenlig verksamhet.", false))
      .toEqual(["Utredning", "Behandling", "Forskning inom sjukvård"]);
  });

  it("hoppar över holding och fast egendom utom när det är kärnan", () => {
    const holding = "Bolaget ska äga och förvalta aktier i dotterbolag samt bedriva annan verksamhet som naturligt hänger ihop med detta.";
    expect(quickOfferings(holding, false)).toEqual([]);
    expect(quickActivities("Äga och förvalta fast och lös egendom.", true)).toEqual(["Ägande och förvaltning av fast och lös egendom"]);
  });

  it("listar högst sex erbjudanden", () => {
    const many = "Bolaget ska bedriva målning, tapetsering, golvläggning, kakelsättning, snickeri, takarbeten, plåtslageri och murning.";
    expect(quickOfferings(many, false).length).toBeLessThanOrEqual(6);
  });

  it("skriver rubriker med liten bokstav mitt i en mening men behåller förkortningar", () => {
    expect(sentenceCase("Redovisning")).toBe("redovisning");
    expect(sentenceCase("E-handel")).toBe("e-handel");
    expect(sentenceCase("VVS-installationer")).toBe("VVS-installationer");
  });
});
