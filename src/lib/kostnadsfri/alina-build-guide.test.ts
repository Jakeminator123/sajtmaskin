import { describe, expect, it } from "vitest";
import {
  ALINA_BUILD_ANSWER_MAX,
  ALINA_BUILD_ANSWER_SLOT,
  ALINA_BUILD_QUESTION_MAX,
  ALINA_BUILD_REQUEST_INTRO,
  ALINA_BUILD_REQUEST_KEEP,
  ALINA_BUILD_TIP_MAX,
  buildAlinaBuildGuide,
  cleanAlinaBuildAnswer,
  composeAlinaBuildRequest,
  readAlinaBuildAnswers,
  readAlinaBuildGuide,
  type AlinaBuildAnswers,
} from "./alina-build-guide";
import { ALINA_PLAN_KEYS, buildAlinaPlan } from "./alina-plan";
import { withoutContacts } from "./contact-details";

const ACTIONS = ["offert", "boka", "ring", "fraga", "hitta", "handla"] as const;

function siteOf(key: string) {
  const [template, variant] = key.split("/");
  return variant ? { template, variant } : { template };
}

describe("buildAlinaBuildGuide", () => {
  it("börjar i det företaget ville att besökarna ska göra och slutar i startpunkten", () => {
    const guide = buildAlinaBuildGuide({
      site: { template: "bygg" },
      answers: [{ questionId: "action", choiceId: "offert" }],
    });
    expect(guide.tips.map((tip) => tip.id)).toEqual(["mal-offert", "del-tjanster", "del-projekt", "startpunkt"]);
    // Delens namn är det kunden såg i planen.
    expect(guide.tips[2].text).toContain("«Tidigare jobb»");
    expect(guide.goals.map((goal) => goal.id)).toEqual(["forfragningar", "lokalt", "visa", "fortroende"]);
  });

  it("säger inte samma sak två gånger när svaret och delen är samma", () => {
    const guide = buildAlinaBuildGuide({
      site: { template: "vard" },
      answers: [{ questionId: "action", choiceId: "boka" }],
    });
    const ids = guide.tips.map((tip) => tip.id);
    expect(ids[0]).toBe("mal-boka");
    expect(ids).not.toContain("del-bokning");
    // Den som valde bokning får bokningar som första mål.
    expect(guide.goals[0].id).toBe("bokningar");
  });

  it("följer delarna kunden valde, inte Alinas förval", () => {
    const guide = buildAlinaBuildGuide({
      site: { template: "bygg" },
      answers: [],
      sections: ["start", "faq", "omrade", "kontakt"],
    });
    expect(guide.tips.map((tip) => tip.id)).toEqual(["del-omrade", "del-faq", "startpunkt"]);
  });

  it("talar inte om en del som kunden tog bort ur planen", () => {
    const answers = [{ questionId: "action", choiceId: "boka" }];
    const plan = buildAlinaPlan({ template: "vard" }, answers);
    expect(plan.some((section) => section.id === "bokning")).toBe(true);
    const kept = plan.filter((section) => section.selected || section.locked).map((section) => section.id);
    const withBooking = buildAlinaBuildGuide({ site: { template: "vard" }, answers, sections: [...new Set([...kept, "bokning"])] });
    expect(withBooking.tips[0].id).toBe("mal-boka");
    expect(withBooking.goals[0].id).toBe("bokningar");

    const without = buildAlinaBuildGuide({ site: { template: "vard" }, answers, sections: kept.filter((id) => id !== "bokning") });
    expect(without.tips.map((tip) => tip.id)).not.toContain("mal-boka");
    expect(without.goals.map((goal) => goal.id)).not.toContain("bokningar");
    expect(without.goals[0].id).toBe("forfragningar");
    expect(without.tips.at(-1)?.id).toBe("startpunkt");
  });

  it("ger råd utan ett enda svar och för ett okänt tema", () => {
    const guide = buildAlinaBuildGuide({ site: { template: "finns-inte" }, answers: [] });
    expect(guide.tips.at(-1)?.id).toBe("startpunkt");
    expect(guide.tips.length).toBeGreaterThanOrEqual(2);
    expect(guide.goals).toHaveLength(4);
  });

  it("håller varje tema, undertyp och svar inom gränserna och läsbart för byggaren", () => {
    for (const key of [...ALINA_PLAN_KEYS, "okant"]) {
      for (const action of [undefined, ...ACTIONS]) {
        const site = siteOf(key);
        const answers = action ? [{ questionId: "action", choiceId: action }] : [];
        const guide = buildAlinaBuildGuide({ site, answers });
        expect(guide.tips.length).toBeLessThanOrEqual(ALINA_BUILD_TIP_MAX);
        expect(new Set(guide.tips.map((tip) => tip.id)).size).toBe(guide.tips.length);
        expect(new Set(guide.goals.map((goal) => goal.id)).size).toBe(guide.goals.length);
        // Ingen platshållare lämnas kvar, och serverns svar går igenom byggarens läsare oförändrat.
        expect(JSON.stringify(guide)).not.toContain("{del}");
        expect(readAlinaBuildGuide(JSON.parse(JSON.stringify(guide)))).toEqual(guide);
        // Varje del som nämns finns i planen för temat.
        const labels = buildAlinaPlan(site, answers).map((section) => section.label);
        for (const tip of guide.tips) {
          const named = /«([^»]+)»/.exec(tip.text)?.[1];
          if (named) expect(labels).toContain(named);
        }
      }
    }
  });

  it("bär inga kontaktuppgifter och lovar inga siffror", () => {
    for (const key of ALINA_PLAN_KEYS) {
      for (const action of ACTIONS) {
        const guide = buildAlinaBuildGuide({ site: siteOf(key), answers: [{ questionId: "action", choiceId: action }] });
        for (const line of [...guide.tips.flatMap((tip) => [tip.title, tip.text]), ...guide.goals.flatMap((goal) => [goal.label, goal.advice, goal.request])]) {
          expect(withoutContacts(line)).toBe(line);
          expect(line).not.toMatch(/\d|%|procent/);
        }
      }
    }
  });
});

describe("följdfrågorna", () => {
  const ids = (guide: ReturnType<typeof buildAlinaBuildGuide>) => guide.questions.map((question) => question.id);

  it("väljs ur planens delar: det som säljer, kunderna, orter eller öppettider, och sist kontakten", () => {
    expect(ids(buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [] }))).toEqual(["erbjudande", "kunder", "kontakt"]);
    expect(ids(buildAlinaBuildGuide({ site: { template: "service" }, answers: [] }))).toEqual(["erbjudande", "kunder", "omrade", "kontakt"]);
    const mat = buildAlinaBuildGuide({ site: { template: "mat" }, answers: [] });
    expect(ids(mat)).toEqual(["erbjudande", "kunder", "oppettider", "kontakt"]);
    // Frågan och raden följer delen och dess namn som kunden såg det.
    expect(mat.questions[0].prompt).toBe("Vad beställer gästerna oftast?");
    expect(mat.questions[0].request).toContain("«Meny och utbud»");
    expect(mat.questions[2].request).toContain("«Hitta hit och öppettider»");
    expect(buildAlinaBuildGuide({ site: { template: "handel" }, answers: [] }).questions[0].prompt).toBe("Vilka produkter säljer ni mest?");
    expect(buildAlinaBuildGuide({ site: { template: "it", variant: "spel" }, answers: [] }).questions[0].prompt).toBe("Vad säljer ni mest?");
  });

  it("följer delarna kunden valde, och stryker frågan om kunderna när både orter och öppettider behövs", () => {
    const guide = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [], sections: ["start", "projekt", "kontakt"] });
    expect(guide.questions[0].prompt).toBe("Vad säljer ni mest?");
    const both = buildAlinaBuildGuide({
      site: { template: "service" },
      answers: [{ questionId: "action", choiceId: "hitta" }],
      sections: ["start", "tjanster", "hitta", "omrade", "kontakt"],
    });
    expect(ids(both)).toEqual(["erbjudande", "omrade", "oppettider", "kontakt"]);
  });

  it("håller högst fem frågor, en plats för kundens ord per rad och inga siffror eller kontaktuppgifter i manuset", () => {
    for (const key of [...ALINA_PLAN_KEYS, "okant"]) {
      for (const action of [undefined, ...ACTIONS]) {
        const site = siteOf(key);
        const answers = action ? [{ questionId: "action", choiceId: action }] : [];
        const guide = buildAlinaBuildGuide({ site, answers });
        expect(guide.questions.length).toBeLessThanOrEqual(ALINA_BUILD_QUESTION_MAX);
        expect(1 + guide.questions.length).toBeLessThanOrEqual(5);
        expect(new Set(ids(guide)).size).toBe(guide.questions.length);
        expect(guide.questions.at(-1)?.id).toBe("kontakt");
        const labels = buildAlinaPlan(site, answers).map((section) => section.label);
        for (const question of guide.questions) {
          expect(question.request.split(ALINA_BUILD_ANSWER_SLOT)).toHaveLength(2);
          const lines = [question.prompt, question.freeTextLabel, question.placeholder, question.request.replace(ALINA_BUILD_ANSWER_SLOT, ""),
            ...question.choices.flatMap((choice) => [choice.label, choice.request])];
          for (const line of lines) {
            expect(withoutContacts(line)).toBe(line);
            expect(line).not.toMatch(/\d|%|procent|\{del\}/);
          }
          for (const named of [...question.request.matchAll(/«([^»{]+)»/g)].map((match) => match[1])) expect([...labels, "Kontakt"]).toContain(named);
        }
      }
    }
  });
});

describe("composeAlinaBuildRequest", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "service" }, answers: [] });
  const empty: AlinaBuildAnswers = { questions: {}, step: 0 };

  it("föreslår ingenting utan svar och målets egen mening när bara målet är valt", () => {
    expect(composeAlinaBuildRequest(guide, empty)).toBeNull();
    expect(composeAlinaBuildRequest(guide, { ...empty, goalId: guide.goals[1].id })).toBe(guide.goals[1].request);
    expect(composeAlinaBuildRequest(guide, { ...empty, goalId: "finns-inte" })).toBeNull();
  });

  it("gör ETT förslag av alla svar, med kundens egna ord på sina platser", () => {
    const request = composeAlinaBuildRequest(guide, {
      goalId: guide.goals[0].id,
      questions: {
        erbjudande: { text: "Stambyten\noch  badrum" },
        kunder: { choiceId: "privat" },
        omrade: { text: "Kumla och Hallsberg" },
        kontakt: { text: "019-10 20 30, hej@exempel.se" },
      },
      step: 5,
    });
    expect(request).toBe([
      ALINA_BUILD_REQUEST_INTRO,
      `- ${guide.goals[0].request}`,
      "- Det kunderna frågar mest efter, med deras ord: «Stambyten och badrum». Lyft fram det först under «Tjänster» och skriv texterna utifrån det.",
      "- Våra vanligaste kunder är privatpersoner. Skriv texterna till dem.",
      "- Vi arbetar i: «Kumla och Hallsberg». Skriv in det under «Var vi arbetar».",
      "- Telefon och e-post som ska stå på sajten: «019-10 20 30, hej@exempel.se». Byt de markerade platserna under «Kontakt» mot dem.",
      ALINA_BUILD_REQUEST_KEEP,
    ].join("\n"));
  });

  it("skriver kundens ord som de står, inom taket och utan att bryta citatet", () => {
    const once = (text: string) => composeAlinaBuildRequest(guide, { questions: { omrade: { text } }, step: 0 });
    expect(once("$& och $1 {svar}")).toBe("Vi arbetar i: «$& och $1 {svar}». Skriv in det under «Var vi arbetar».");
    expect(once("«Hela» länet")).toContain("«\"Hela\" länet»");
    const long = once("a".repeat(ALINA_BUILD_ANSWER_MAX + 50))!;
    expect(long).toContain(`«${"a".repeat(ALINA_BUILD_ANSWER_MAX)}»`);
    expect(once("   ")).toBeNull();
    // Ett okänt val och en fråga som guiden inte har ger ingen rad.
    expect(composeAlinaBuildRequest(guide, { questions: { kunder: { choiceId: "alla" }, okand: { text: "x" } }, step: 0 })).toBeNull();
    expect(cleanAlinaBuildAnswer(" rad ett\n\nrad två ")).toBe("rad ett rad två");
  });
});

describe("readAlinaBuildAnswers", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "mat" }, answers: [] });

  it("behåller bara svar som guiden har plats för", () => {
    expect(readAlinaBuildAnswers(guide, null)).toBeNull();
    expect(readAlinaBuildAnswers(guide, {
      goalId: "inte-ett-mal",
      questions: {
        erbjudande: { text: "Lunch" },
        kunder: { choiceId: "foretag" },
        oppettider: { choiceId: "dygnet-runt" },
        kontakt: { text: "x".repeat(ALINA_BUILD_ANSWER_MAX + 1) },
        omrade: { text: "Finns inte i guiden" },
      },
      step: 99,
    })).toEqual({ questions: { erbjudande: { text: "Lunch" }, kunder: { choiceId: "foretag" } }, step: guide.questions.length + 1 });
  });
});

describe("readAlinaBuildGuide", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [] });

  it("läser följdfrågorna och nekar en guide med trasiga frågor", () => {
    const { questions: _questions, ...older } = guide;
    expect(readAlinaBuildGuide(older)).toEqual({ ...guide, questions: [] });
    const question = guide.questions[0];
    expect(readAlinaBuildGuide({ ...guide, questions: [{ ...question, request: "Utan plats för svaret." }] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, questions: [{ ...question, request: "{svar} och {svar}" }] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, questions: [question, question] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, questions: Array.from({ length: ALINA_BUILD_QUESTION_MAX + 1 }, (_, index) => ({ ...question, id: `q-${index}` })) })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, questions: [{ ...question, choices: [{ id: "a", label: "A", request: "Med {svar}" }] }] })).toBeNull();
  });

  it("nekar allt som inte är en hel guide", () => {
    expect(readAlinaBuildGuide(undefined)).toBeNull();
    expect(readAlinaBuildGuide([])).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, tips: [] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, goals: [{ ...guide.goals[0], request: "" }] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, tips: [{ ...guide.tips[0], id: "Inte ett id" }] })).toBeNull();
    expect(readAlinaBuildGuide({ ...guide, tips: [{ ...guide.tips[0], text: "x".repeat(241) }] })).toBeNull();
  });

  it("släpper inte igenom fält som guiden inte har", () => {
    const read = readAlinaBuildGuide({ ...guide, extra: "x", tips: guide.tips.map((tip) => ({ ...tip, html: "<b>" })) });
    expect(read).toEqual(guide);
  });
});
