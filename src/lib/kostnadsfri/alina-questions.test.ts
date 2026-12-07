import { describe, expect, it } from "vitest";
import {
  ALINA_MAX_QUESTIONS,
  buildAlinaIntro,
  buildAlinaQuestions,
  buildAlinaStart,
  type AlinaQuestion,
} from "./alina-questions";
import type { PhotoQuickSite, QuickSite } from "./quick-site";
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

  it("säger i varje variant att det grå är ett första utkast till sajten", () => {
    const variants = [
      themed(),
      themed({ place: undefined }),
      photo,
    ];
    for (const site of variants) {
      expect(buildAlinaIntro(site).lines[1]).toMatch(/^Jag har gjort ett första utkast till er sajt utifrån registret/);
    }
    expect(buildAlinaIntro(themed()).lines[1]).toBe(
      "Jag har gjort ett första utkast till er sajt utifrån registret: Snickeri & inredning i Umeå.",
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

  it("använder fotomallens kategori", () => {
    const intro = buildAlinaIntro(photo);
    expect(intro.categoryLabel).toBe("Kafé");
    expect(intro.place).toBeNull();
    expect(intro.lines[0]).toBe("Hej A&M Café, jag är Alina.");
  });

  it("buildAlinaStart samlar intro och frågor", () => {
    const site: QuickSite = themed();
    expect(buildAlinaStart(site)).toEqual({ intro: buildAlinaIntro(site), questions: buildAlinaQuestions(site) });
  });
});
