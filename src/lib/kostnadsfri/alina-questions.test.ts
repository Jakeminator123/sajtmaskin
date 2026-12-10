import { describe, expect, it } from "vitest";
import {
  ALINA_CLOSING_LINES,
  ALINA_MAX_QUESTIONS,
  alinaClosingLine,
  alinaContactFirstName,
  alinaQuestionCountText,
  buildAlinaIntro,
  buildAlinaQuestions,
  buildAlinaStart,
  buildPersonalAlinaStart,
  type AlinaQuestion,
} from "./alina-questions";
import { alinaPlanDefaults, buildAlinaPlan, normalizeAlinaPlan } from "./alina-plan";
import { prepareQuickSite, type PhotoQuickSite, type QuickSite } from "./quick-site";
import type { ThemedQuickSite } from "./quick-site-themed";
import { QUICK_THEME_IDS } from "./quick-site-themes";

function themed(overrides: Partial<ThemedQuickSite> = {}): ThemedQuickSite {
  return {
    version: 1,
    template: "bygg",
    companyName: "Norrlands Snickeri AB",
    heading: "Byggt för att\nhålla.",
    introduction: "Norrlands Snickeri i Umeå arbetar med snickeri.",
    offerings: [
      { title: "Snickeri", description: "" },
      { title: "Köksrenovering", description: "" },
      { title: "Fönsterbyte", description: "" },
    ],
    isDemo: false,
    category: "Snickeri & inredning",
    look: 2,
    about: "Norrlands Snickeri AB arbetar med snickeri.",
    place: "Umeå",
    orgNumber: "556677-8899",
    founded: "1998",
    ...overrides,
  };
}

const photo: PhotoQuickSite = {
  version: 1,
  template: "cafe",
  companyName: "A&M Café AB",
  heading: "Välkommen\ntill kaféet.",
  introduction: "Upptäck utbudet hos A&M Café AB.",
  offerings: [
    { title: "Kaffe", description: "För morgonens första kopp." },
    { title: "Bakverk", description: "Något sött till kaffet." },
  ],
  isDemo: false,
};

const choiceId = /^[a-z0-9-]{1,60}$/;

function allCopy(questions: AlinaQuestion[]): string[] {
  return questions.flatMap((q) => [
    q.prompt,
    q.freeTextLabel,
    q.freeTextPlaceholder,
    q.promptLabel,
    ...q.choices.map((c) => c.label),
  ]);
}

function assertWellFormed(questions: AlinaQuestion[]) {
  expect(questions.length).toBeGreaterThanOrEqual(1);
  expect(questions.length).toBeLessThanOrEqual(ALINA_MAX_QUESTIONS);
  questions.forEach((q, index) => {
    expect(q.position).toBe(index + 1);
    expect(q.choices.length).toBeGreaterThanOrEqual(2);
    expect(q.choices.length).toBeLessThanOrEqual(6);
    expect(new Set(q.choices.map((c) => c.id)).size).toBe(q.choices.length);
    for (const choice of q.choices) {
      expect(choice.id).toMatch(choiceId);
      expect(choice.label.length).toBeGreaterThan(0);
      expect(choice.label.length).toBeLessThanOrEqual(80);
    }
    expect(q.freeTextLabel).toBeTruthy();
    expect(q.freeTextPlaceholder).toBeTruthy();
    expect(q.promptLabel).toBeTruthy();
  });
  for (const text of allCopy(questions)) {
    expect(text).not.toContain("!");
    expect(text).not.toMatch(/\b(?:slot|token|tier|premium|quick)\b/i);
  }
}

describe("buildAlinaQuestions", () => {
  it("ställer fokus, handling och särart i den ordningen och är deterministisk", () => {
    const site = themed();
    const questions = buildAlinaQuestions(site);
    expect(questions.map((q) => q.id)).toEqual(["focus", "action", "edge"]);
    expect(buildAlinaQuestions(themed())).toEqual(questions);
    assertWellFormed(questions);
  });

  it("erbjuder företagets egna verksamheter som snabbval i första frågan", () => {
    const site = themed({
      offerings: ["Snickeri", "Kök", "Fönster", "Trappor", "Golv"].map((title) => ({ title, description: "" })),
    });
    const [focus] = buildAlinaQuestions(site);
    expect(focus.choices).toEqual([
      { id: "offering-0", label: "Snickeri" },
      { id: "offering-1", label: "Kök" },
      { id: "offering-2", label: "Fönster" },
      { id: "offering-3", label: "Trappor" },
    ]);
  });

  it("fyller på med temats förval när företaget har färre än två verksamheter", () => {
    const [focus] = buildAlinaQuestions(themed({ offerings: [{ title: "Snickeri", description: "" }] }));
    expect(focus.choices[0]).toEqual({ id: "offering-0", label: "Snickeri" });
    expect(focus.choices.length).toBeGreaterThanOrEqual(2);
    expect(focus.choices.slice(1).every((c) => !c.id.startsWith("offering-"))).toBe(true);
  });

  it("korta etiketter till högst 80 tecken", () => {
    const [focus] = buildAlinaQuestions(themed({ offerings: [{ title: "x".repeat(120), description: "" }, { title: "Kök", description: "" }] }));
    expect(focus.choices[0].label.length).toBeLessThanOrEqual(80);
  });

  it("ordnar handlingarna efter branschen", () => {
    const action = (template: string) =>
      buildAlinaQuestions(themed({ template: template as ThemedQuickSite["template"] }))[1].choices.map((c) => c.id);
    expect(action("vard")[0]).toBe("boka");
    expect(action("bygg")[0]).toBe("offert");
    expect(action("handel").slice(0, 2)).toEqual(["handla", "hitta"]);
    for (const template of QUICK_THEME_IDS) {
      for (const id of action(template)) expect(["ring", "boka", "offert", "hitta", "handla", "fraga"]).toContain(id);
    }
  });

  it("föreslår temats första handling, och inget i de frågor där ordningen inte säger något om företaget", () => {
    for (const template of QUICK_THEME_IDS) {
      const [focus, action, edge] = buildAlinaQuestions(themed({ template: template as ThemedQuickSite["template"] }));
      expect(action.suggestedChoiceId, template).toBe(action.choices[0].id);
      expect(focus.suggestedChoiceId, template).toBeUndefined();
      expect(edge.suggestedChoiceId, template).toBeUndefined();
    }
  });

  it("har en egen frågebank för varje branschtema", () => {
    const generic = buildAlinaQuestions(themed({ template: "original" }));
    for (const template of QUICK_THEME_IDS) {
      const questions = buildAlinaQuestions(themed({ template }));
      assertWellFormed(questions);
      if (template === "original") continue;
      expect(questions[2], template).not.toEqual(generic[2]);
    }
  });

  it("ger varje tema egna fritextexempel och den allmänna banken neutrala", () => {
    const placeholders = (template: string) =>
      buildAlinaQuestions(themed({ template: template as ThemedQuickSite["template"] })).map((q) => q.freeTextPlaceholder);
    const generic = placeholders("original");
    expect(generic).toEqual([
      "Till exempel det ni oftast får frågor om",
      "Till exempel läsa om hur ni arbetar",
      "Till exempel att ni alltid svarar samma dag",
    ]);
    for (const template of QUICK_THEME_IDS) {
      const texts = placeholders(template);
      // Kaféets exempel hörde inte hemma hos en rörfirma.
      for (const text of texts) expect(text, template).not.toMatch(/provsmakning|bakar|säljer mest/);
      if (template === "original") continue;
      expect(texts[1], template).not.toBe(generic[1]);
    }
    expect(placeholders("bygg")[1]).toBe("Till exempel boka ett hembesök");
  });

  it("använder den allmänna banken för det neutrala temat och okända id:n", () => {
    const original = buildAlinaQuestions(themed({ template: "original" }));
    const unknown = buildAlinaQuestions(themed({ template: "framtida-tema" as unknown as ThemedQuickSite["template"] }));
    expect(unknown).toEqual(original);
    expect(buildAlinaQuestions(themed({ template: "constructor" as unknown as ThemedQuickSite["template"] }))).toEqual(original);
    assertWellFormed(unknown);
  });

  it("låter fotomallarna låna sitt branschtemas frågor", () => {
    const cafe = buildAlinaQuestions(photo);
    const mat = buildAlinaQuestions(themed({ template: "mat" }));
    expect(cafe[1]).toEqual(mat[1]);
    expect(cafe[2]).toEqual(mat[2]);
    expect(cafe[0].choices.map((c) => c.label)).toEqual(["Kaffe", "Bakverk"]);
    const barber = buildAlinaQuestions({ ...photo, template: "barber" });
    // Frisör hör till vård i branschreglerna, så barberaren får vårdens frågor.
    expect(barber[2]).toEqual(buildAlinaQuestions(themed({ template: "vard" }))[2]);
    const wild = buildAlinaQuestions({ ...photo, template: "wilderness" });
    expect(wild[2]).toEqual(buildAlinaQuestions(themed({ template: "natur" }))[2]);
  });

  it("ger snabbval som passar alla branscher temat täcker", () => {
    // Ett tema täcker flera branscher (mat även hotell och catering, transport även
    // bilverkstad, natur även lantbruk och veterinär): valen får inte förutsätta en av dem.
    const labels = (template: string) =>
      buildAlinaQuestions(themed({ template: template as ThemedQuickSite["template"], offerings: [] }))
        .flatMap((q) => [...q.choices.map((c) => c.label), q.freeTextPlaceholder]);
    const narrow = /Boka bord|Menyn|Hemlagat|Var vi kör|Vi kör dygnet runt|förare|guider|Äventyr|Kurser och upplägg|Små grupper|Flexibla serier|Mottagningen|portfolio/;
    for (const template of QUICK_THEME_IDS) {
      for (const label of labels(template)) expect(label, template).not.toMatch(narrow);
    }
  });
});

describe("buildAlinaIntro", () => {
  it("hälsar med varumärket och säger bransch och ort ur registret", () => {
    const intro = buildAlinaIntro(themed());
    expect(intro).toMatchObject({ companyName: "Norrlands Snickeri AB", categoryLabel: "Snickeri & inredning", place: "Umeå" });
    expect(intro.lines[0]).toBe("Hej Norrlands Snickeri, jag är Alina.");
    expect(intro.lines[1]).toContain("Snickeri & inredning i Umeå");
    expect(intro.lines.length).toBeLessThanOrEqual(2);
  });

  it("säger i varje variant att det grå är en första skiss till sajten", () => {
    const variants = [
      themed(),
      themed({ place: undefined }),
      photo,
    ];
    for (const site of variants) {
      expect(buildAlinaIntro(site).lines[1]).toMatch(/^Jag har gjort en första skiss till er sajt utifrån registret/);
    }
    expect(buildAlinaIntro(themed()).lines[1]).toBe(
      "Jag har gjort en första skiss till er sajt utifrån registret: Snickeri & inredning i Umeå.",
    );
  });

  it("nämner aldrig org.nr eller grundandeår och klarar saknad ort", () => {
    const site = themed({ place: undefined });
    const intro = buildAlinaIntro(site);
    const text = intro.lines.join(" ");
    expect(intro.place).toBeNull();
    expect(text).not.toContain("556677");
    expect(text).not.toContain("1998");
    expect(text).not.toContain(" i ,");
    expect(text).not.toContain("!");
  });

  it("visar vad hon vet ur registret, utan org.nr, och aldrig som tal", () => {
    const intro = buildAlinaIntro(themed());
    expect(intro.facts.map((fact) => fact.label)).toEqual(["Bransch", "Ort", "Registrerat", "Verksamhet"]);
    expect(intro.facts.find((fact) => fact.label === "Ort")?.value).toBe("Umeå");
    expect(intro.facts.find((fact) => fact.label === "Registrerat")?.value).toBe("1998");
    expect(JSON.stringify(intro.facts)).not.toContain("556677");
    // The scene says the lines only; the facts are shown.
    expect(intro.lines.join(" ")).not.toContain("1998");
    expect(buildAlinaIntro(photo).facts.map((fact) => fact.label)).toEqual(["Bransch", "Verksamhet"]);
  });

  it("visar aldrig kontaktuppgifter ur ett sparat utkasts erbjudande, varken som fakta eller svarsval", () => {
    // Ett utkast sparat innan kontaktuppgifter hölls utanför erbjudandet.
    const stored = themed({
      offerings: [
        { title: "Snickeri", description: "" },
        { title: "Tel 0701234567 och info@snickarn.se", description: "" },
        { title: "Renovering (www.snickarn.se)", description: "" },
        { title: "Köksrenovering", description: "" },
      ],
    });
    // «Snickeri» står redan i branschen («Snickeri & inredning») och upprepas inte.
    expect(buildAlinaIntro(stored).facts.find((fact) => fact.label === "Verksamhet")?.value).toBe("Köksrenovering");
    const [focus] = buildAlinaQuestions(stored);
    expect(focus.choices.slice(0, 2)).toEqual([{ id: "offering-0", label: "Snickeri" }, { id: "offering-3", label: "Köksrenovering" }]);
    expect(JSON.stringify(focus.choices)).not.toMatch(/snickarn|0701234567|@/iu);
  });

  it("visar inte utkastets platshållare eller branschen en gång till som registerfakta", () => {
    const bare = prepareQuickSite({ companyName: "Okänt Bolag AB" })!;
    expect(buildAlinaIntro(bare).facts).toEqual([]);
    const industryOnly = prepareQuickSite({ companyName: "Bygget AB", industry: "Bygg" })!;
    expect(buildAlinaIntro(industryOnly).facts).toEqual([{ label: "Bransch", value: "Bygg" }]);
    const labelParts = prepareQuickSite({ companyName: "Bygget AB", industry: "Bygg/Snickeri" })!;
    expect(buildAlinaIntro(labelParts).facts.map((fact) => fact.label)).toEqual(["Bransch"]);
  });

  it("ger sidan samma plan som servern bygger för ett utkast med undertyp", () => {
    const staffing = prepareQuickSite({
      companyName: "Norrbemanning AB",
      industry: "Bemanning/Rekrytering",
      businessDescription: "Bolaget ska bedriva bemanning och rekrytering av personal.",
      city: "Sundsvall",
    })!;
    const start = buildAlinaStart(staffing);
    // What the page knows: the theme and its subtype, never the whole draft.
    const page = { template: start.planTheme, variant: start.planVariant };
    expect(start.planVariant).toBe("bemanning");
    expect(buildAlinaPlan(page)).toEqual(buildAlinaPlan(staffing));
    expect(normalizeAlinaPlan(staffing, [], alinaPlanDefaults(page))).toEqual(alinaPlanDefaults(staffing));
    expect(alinaPlanDefaults(page)).toContain("kunder");
  });

  it("använder fotomallens kategori", () => {
    const intro = buildAlinaIntro(photo);
    expect(intro.categoryLabel).toBe("Kafé");
    expect(intro.place).toBeNull();
    expect(intro.lines[0]).toBe("Hej A&M Café, jag är Alina.");
  });

  it("buildAlinaStart samlar intro och frågor", () => {
    const site: QuickSite = themed();
    expect(buildAlinaStart(site)).toEqual({ intro: buildAlinaIntro(site), questions: buildAlinaQuestions(site), planTheme: "bygg" });
  });
});

// H30 PR B: Alina greets the contact person by first name on the mail link's
// page, only when ALINA_AVATAR_AUDIENCE includes `campaign`.
describe("alinaContactFirstName", () => {
  it.each([
    ["Jakob Eberg", "Jakobs Vildmarkshotell AB", "Jakob"],
    ["JAKOB EBERG", "Fika AB", "Jakob"],
    ["jakob", "Fika AB", "Jakob"],
    ["Jean-Pierre Dupont", "Fika AB", "Jean-Pierre"],
    ["jean-pierre", "Fika AB", "Jean-Pierre"],
    ["McKenzie", "Fika AB", "McKenzie"],
    ["O’Brien", "Fika AB", "O’Brien"],
    ["  Åsa   Öberg ", "Fika AB", "Åsa"],
    ["Bo Ek", "Fika AB", "Bo"],
    ["Ölwen", null, "Ölwen"],
    // A name that only starts like a listed word is still a name.
    ["Infanta Berg", "Fika AB", "Infanta"],
    ["Hejdi Ek", "Fika AB", "Hejdi"],
    ["Anna Svensson VD", "Fika AB", "Anna"],
    // Known limit: a surname written first cannot be told from a first name.
    ["Svensson Anna", "Fika AB", "Svensson"],
  ])("godtar %j hos %j som %j", (contact, company, expected) => {
    expect(alinaContactFirstName(contact, company)).toBe(expected);
  });

  it.each([
    ["VD", "Fika AB"],
    ["AB Kontakt", "Fika AB"],
    ["CEO Anna", "Fika AB"],
    ["Fika AB", "Fika AB"],
    ["fika ab", "Fika AB"],
    ["Fika Andersson", "Fika AB"],
    ["Jakob1", "Fika AB"],
    // Roles, titles, departments and greetings as first word.
    ["Info", "Fika AB"],
    ["Reception", "Fika AB"],
    ["kundtjänst", "Fika AB"],
    ["Innehavare", "Fika AB"],
    ["Styrelseledamot Anna Berg", "Fika AB"],
    ["Suppleant", "Fika AB"],
    ["Växel", "Fika AB"],
    ["SÄLJARE", "Fika AB"],
    ["Info Fika", "Kaffe AB"],
    ["info avdelningen", "Fika AB"],
    ["Vd Anna Svensson", "Fika AB"],
    ["Styrelsen i Fika", "Kaffe AB"],
    ["STYRELSEN I FIKA", "Kaffe AB"],
    ["Hej Hej", "Fika AB"],
    ["Herr Svensson", "Fika AB"],
    ["Dr Anna Berg", "Fika AB"],
    ["Familjen Svensson", "Fika AB"],
    ["Kundtjänst Väst", "Fika AB"],
    ["Ägaren Anna", "Fika AB"],
    ["ÄGAREN ANNA", "Fika AB"],
    ["J.", "Fika AB"],
    ["J", "Fika AB"],
    ["info@fika.se", "Fika AB"],
    ["-Jakob", "Fika AB"],
    ["Jakob-", "Fika AB"],
    ["x".repeat(31), "Fika AB"],
    ["", "Fika AB"],
    ["   ", "Fika AB"],
    [null, "Fika AB"],
    [undefined, "Fika AB"],
  ])("underkänner %j hos %j", (contact, company) => {
    expect(alinaContactFirstName(contact, company)).toBeUndefined();
  });
});

describe("Alinas personliga hälsning (H30 PR B)", () => {
  it("hälsar med förnamnet och nämner företaget i skissraden", () => {
    const start = buildAlinaStart(themed(), { personal: true, contactFirstName: "Jakob" });
    expect(start.personal).toBe(true);
    expect(start.intro.lines).toEqual([
      "Hej Jakob, jag är Alina.",
      "Jag har gjort en första skiss till sajten för Norrlands Snickeri utifrån registret: Snickeri & inredning i Umeå.",
    ]);
    expect(buildAlinaIntro(themed({ place: undefined, category: "" }), { personal: true, contactFirstName: "Jakob" }).lines[1])
      .toBe("Jag har gjort en första skiss till sajten för Norrlands Snickeri utifrån registret.");
    expect(buildAlinaIntro(themed({ category: "" }), { personal: true, contactFirstName: "Jakob" }).lines[1])
      .toBe("Jag har gjort en första skiss till sajten för Norrlands Snickeri utifrån registret, där ni finns i Umeå.");
  });

  it("behåller dagens rader när förnamnet saknas, och utan personal", () => {
    const plain = buildAlinaStart(themed());
    expect(buildAlinaStart(themed(), { personal: true }).intro).toEqual(plain.intro);
    expect(plain).not.toHaveProperty("personal");
    expect(plain.intro.lines).toEqual([
      "Hej Norrlands Snickeri, jag är Alina.",
      "Jag har gjort en första skiss till er sajt utifrån registret: Snickeri & inredning i Umeå.",
    ]);
  });

  it("bygger samma start ur sidans kontaktnamn och företagsnamn, och lägger aldrig namnet i förslaget", () => {
    const site = themed();
    const before = JSON.stringify(site);
    const start = buildPersonalAlinaStart(site, { contact_name: "JAKOB Eberg", company_name: "Norrlands Snickeri AB" });
    expect(start.intro.lines[0]).toBe("Hej Jakob, jag är Alina.");
    expect(JSON.stringify(site)).toBe(before);
    expect(buildPersonalAlinaStart(site, { contact_name: "Norrlands Snickeri AB", company_name: "Norrlands Snickeri AB" })
      .intro.lines[0]).toBe("Hej Norrlands Snickeri, jag är Alina.");
  });

  it("säger frågornas antal som i dag utan personal, och «Först har jag bara …» med", () => {
    expect(alinaQuestionCountText(3, true)).toBe(
      "Jag har tre korta frågor, sedan bygger jag en riktig första version. Bygget kostar inget, och ni kan hoppa över det som inte passar.");
    expect(alinaQuestionCountText(1, true)).toBe(
      "Jag har en kort fråga, sedan bygger jag en riktig första version. Bygget kostar inget, och ni kan hoppa över frågan.");
    expect(alinaQuestionCountText(2, false)).toBe("Jag har två korta frågor om vad sajten ska lyfta fram. Ni kan hoppa över det som inte passar.");
    expect(alinaQuestionCountText(3, true, true)).toBe(
      "Först har jag bara tre korta frågor, så att anpassningen blir så bra som möjligt. Bygget kostar inget, och ni kan hoppa över det som inte passar.");
    expect(alinaQuestionCountText(1, false, true)).toBe("Först har jag bara en kort fråga om vad sajten ska lyfta fram. Ni kan hoppa över frågan.");
  });

  it("delar avslutsrepliken oförändrad", () => {
    expect(alinaClosingLine(false, true)).toBe("Tack. Skissen öppnas i byggaren, där ni kan fortsätta.");
    // Felsyftning 1 (2026-12-10): the build never builds on the sketch, it uses it as a reference.
    expect(alinaClosingLine(true, false)).toBe("Då gör jag en första riktig version åt er, med skissen som förlaga.");
    expect(alinaClosingLine(true, false)).not.toMatch(/bygger jag vidare/);
    expect(alinaClosingLine(true, true)).toBe("Tack, nu vet jag vad jag ska bygga vidare på. Jag gör en första riktig version av sajten åt er.");
    expect(Object.values(ALINA_CLOSING_LINES)).toHaveLength(3);
  });
});
