import { describe, expect, it } from "vitest";
import {
  ALINA_BUILD_TIP_MAX,
  buildAlinaBuildGuide,
  readAlinaBuildGuide,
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

describe("readAlinaBuildGuide", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [] });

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
