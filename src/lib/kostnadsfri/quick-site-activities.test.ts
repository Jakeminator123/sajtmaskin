import { describe, expect, it } from "vitest";
import { quickActivities, quickAffirmedText, quickOfferings, sentenceCase } from "./quick-site-activities";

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

// Standardklausuler i bolagsordningar. Sidan får aldrig påstå att företaget gör
// det registret säger att det inte gör.
describe("undantag i bolagsordningen blir aldrig en tjänst", () => {
  it.each([
    ["Bolaget ska bedriva konsultverksamhet inom management. Bolaget ska inte bedriva verksamhet som avses i lagen (2004:297) om bank- och finansieringsrörelse.", ["Konsultverksamhet inom management"]],
    ["Bolaget ska bedriva redovisningstjänster, dock ej verksamhet som avses i lagen om bank- och finansieringsrörelse.", ["Redovisningstjänster"]],
    ["Bolaget ska bedriva handel med kläder. Bolaget ska ej driva verksamhet som omfattas av lagen om värdepappersmarknaden.", ["Handel med kläder"]],
    ["Bolaget skall bedriva städtjänster. Bolaget skall icke bedriva verksamhet enligt bankrörelselagen.", ["Städtjänster"]],
    ["Bolaget ska bedriva snickeri, men ska inte bedriva byggverksamhet.", ["Snickeri"]],
    ["Bolaget ska bedriva konsultverksamhet inom IT och ska inte bedriva finansieringsrörelse.", ["Konsultverksamhet inom IT"]],
    ["Bolaget ska bedriva transporter med undantag för farligt gods.", ["Transporter"]],
    ["Bolaget ska bedriva försäljning av livsmedel (ej alkohol) och catering.", ["Försäljning av livsmedel och catering"]],
    ["Bolaget ska bedriva odling av grönsaker. Verksamheten är inte tillståndspliktig.", ["Odling av grönsaker"]],
    ["Dock ej sådan verksamhet som kräver tillstånd.", []],
    ["Holding i Umeå AB ska inte bedriva verksamhet som avses i lagen om bank- och finansieringsrörelse.", []],
    ["Rör, Värme och Sanitet AB ska inte bedriva verksamhet som avses i lagen om bank- och finansieringsrörelse.", []],
    ["Bygg och Montage AB ska inte bedriva finansieringsrörelse.", []],
  ])("%s", (description, titles) => {
    expect(quickActivities(description, false)).toEqual(titles);
  });

  it("behåller en egenskap med bindestreck", () => {
    expect(quickActivities("Bolaget ska bedriva ideell, icke-kommersiell kulturverksamhet.", false).join(" ")).toContain("Icke-kommersiell kulturverksamhet");
  });

  it("låter inget undantag nå rubrik, ingress eller kort", () => {
    const texts = [
      "Bolaget ska bedriva konsultverksamhet inom management. Bolaget ska inte bedriva verksamhet som avses i lagen (2004:297) om bank- och finansieringsrörelse.",
      "Bolaget ska bedriva redovisningstjänster, dock ej verksamhet som avses i lagen om bank- och finansieringsrörelse.",
      "Bolaget skall icke bedriva verksamhet enligt bankrörelselagen. Bolaget ska ej driva tillståndspliktig verksamhet.",
    ];
    for (const text of texts) {
      for (const offering of quickOfferings(text, false)) {
        expect(`${offering.title} ${offering.description}`).not.toMatch(/(?<![\p{L}-])(?:ej|inte|icke|dock|bank|finansiering)/iu);
      }
    }
  });
});

describe("undantag som står sist, andra nekande ord och förstärkningar", () => {
  it.each([
    // Undantaget står sist: det som står före är det nekade, inte en tjänst.
    ["Bolaget ska bedriva bokföring. Bankrörelse bedrivs inte.", ["Bokföring"]],
    ["Bolaget ska bedriva bokföring. Bankverksamhet omfattas ej.", ["Bokföring"]],
    ["Bolaget ska bedriva bokföring. Verksamhet enligt lagen om bank- och finansieringsrörelse bedrivs inte.", ["Bokföring"]],
    ["Bolaget ska bedriva bokföring och bankrörelse bedrivs inte.", ["Bokföring"]],
    // Andra sätt att neka.
    ["Bolaget ska bedriva konsultverksamhet. Bolaget ska aldrig bedriva bankrörelse.", ["Konsultverksamhet"]],
    ["Bolaget ska bedriva konsultverksamhet, exklusive finansiell rådgivning.", ["Konsultverksamhet"]],
    ["Bolaget ska bedriva konsultverksamhet utan att bedriva tillståndspliktig verksamhet.", ["Konsultverksamhet"]],
    ["Bolaget ska bedriva konsultverksamhet. Inga finansiella tjänster erbjuds.", ["Konsultverksamhet"]],
    // Inga halva rader blir kvar.
    ["Bolaget ska bedriva försäljning såvida inte tillstånd krävs.", ["Försäljning"]],
    ["Bolaget ska bedriva redovisning \"ej bankrörelse\".", ["Redovisning"]],
  ])("%s", (description, titles) => {
    expect(quickActivities(description, false)).toEqual(titles);
  });

  it("behåller förstärkningar och «inom och utom»", () => {
    expect(quickActivities("Bolaget ska bedriva redovisning och inte minst skatterådgivning.", false).join(" ")).toMatch(/skatterådgivning/iu);
    const abroad = quickActivities("Bolaget ska bedriva handel med maskiner inom och utom Sverige.", false).join(" ");
    expect(abroad).toMatch(/Handel med maskiner/u);
  });

  // Ur riktiga registertexter: fraserna nekar ingenting.
  it("«inte begränsat till», «inte uteslutande» och «förutom» är inga undantag", () => {
    const notLimited = quickActivities("Aktiebolaget ska bedriva konsultverksamhet med vetenskaplig rådgivning inom bioteknologi, inklusive men inte begränsat till preklinisk läkemedelsutveckling.", false);
    expect(notLimited.join(" ")).not.toMatch(/inte|begränsat/iu);
    expect(notLimited[0]).toMatch(/^Konsultverksamhet/u);
    const listed = quickActivities("Bolaget ska bedriva konsultverksamhet inom IT, teknik och affärsutveckling, inklusive men inte begränsat till rådgivning, utveckling, projektledning och analys.", false).join(" | ");
    expect(listed).not.toMatch(/inte|begränsat/iu);
    expect(listed).toMatch(/projektledning/iu);
    const aimed = quickActivities("Aktiebolaget ska erbjuda konsulttjänster, riktade primärt, men inte uteslutande, mot företag inom detaljhandel.", false).join(" | ");
    expect(aimed).not.toMatch(/inte|uteslutande/iu);
    const besides = quickActivities("Aktiebolaget ska bedriva lunch och café verksamhet. Förutom detta kommer AB driva försäljning av olika kattprylar, souvenirer och presentkort.", false).join(" | ");
    expect(besides).toMatch(/kattprylar/iu);
  });

  it("gör aldrig en tjänst av kontaktuppgifter i registertexten", () => {
    // Hela meningen med uppgiften faller bort, också orden och namnet omkring den.
    expect(quickActivities("Bolaget ska bedriva snickeri. Kontakt: 070-123 45 67. Tfn 08-123 45 67.", false)).toEqual(["Snickeri"]);
    expect(quickActivities("Bolaget ska bedriva snickeri och renovering. Kontaktperson: Anna Svensson, 070-123 45 67.", false))
      .toEqual(["Snickeri", "Renovering"]);
    expect(quickActivities("Bolaget ska bedriva snickeri. Org.nr. 556000-0000.", false)).toEqual(["Snickeri"]);
    // Står uppgiften i den enda meningen finns inget kvar att tolka; utkastet faller då tillbaka på branschen.
    expect(quickActivities("Bolaget ska bedriva snickeri, tel 0701234567 och info@snickarn.se, www.snickarn.se samt renovering.", false)).toEqual([]);
    expect(quickActivities("Bolaget ska bedriva café- och restaurangverksamhet på Storgatan 12 i Norrtälje samt därmed förenlig verksamhet.", false)).toEqual([]);
    expect(quickActivities("Bolaget ska bedriva försäljning av möbler (soffor, stolar och bord) på Storgatan 12.", false)).toEqual([]);
  });

  it("behåller verksamheter med årtal, mått och intervall", () => {
    expect(quickActivities("Bolaget ska bedriva snickeri och renovering av lokaler om 1 200-1 500 kvm.", false).join(" | ")).toMatch(/1 200-1 500 kvm/u);
    expect(quickActivities("Bolaget ska bedriva transporter med fordon 3 500-12 000 kg.", false).join(" | ")).toMatch(/3 500-12 000 kg/u);
    expect(quickActivities("Bolaget ska bedriva uthyrning av lokaler 2014-2024, byggnation.", false).join(" | ")).toMatch(/byggnation/iu);
    expect(quickActivities("Bolaget ska bedriva frisörverksamhet med öppettider 0900-1800 samt därmed förenlig verksamhet.", false).join(" | ")).toMatch(/frisör/iu);
  });

  it("ger texten utan det nekade som underlag för val ur texten", () => {
    const affirmed = quickAffirmedText("Bolaget ska bedriva godstransporter och åkeri. Bolaget ska inte bedriva taxitrafik eller färdtjänst.");
    expect(affirmed).toMatch(/godstransporter och åkeri/u);
    expect(affirmed).not.toMatch(/taxi|färdtjänst/iu);
    expect(quickAffirmedText("Bolaget ska bedriva juridisk rådgivning.")).toMatch(/juridisk rådgivning/u);
    expect(quickAffirmedText(null)).toBe("");
  });
});
