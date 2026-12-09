import { describe, expect, it } from "vitest";
import {
  buildKostnadsfriRegistrationFunnel,
  registerOpenedSlugs,
  type CampaignRegisterFact,
} from "./registration-funnel";

const fact = (
  stage: CampaignRegisterFact["stage"],
  intent: CampaignRegisterFact["intent"],
  slug: string | null,
  rows = 1,
): CampaignRegisterFact => ({ stage, intent, slug, rows });

describe("buildKostnadsfriRegistrationFunnel", () => {
  const facts = [
    // bolag: ZIP, registrerade sig, nedladdningen startade; tryckte också på Publicera.
    fact("visad", "download", "bolag", 3),
    fact("visad", "publish", "bolag"),
    fact("klar", "download", "bolag"),
    fact("aterupptagen", "download", "bolag"),
    // bolag2: GitHub, registrerade sig utan sparad åtgärd.
    fact("visad", "github", "bolag2"),
    fact("klar", null, "bolag2"),
    // klassisk: den klassiska vägen, bara rutan.
    fact("visad", "publish", "klassisk"),
    // En äldre klar-rad med kundens eget konto.
    fact("klar", "publish", null, 2),
  ];

  it("räknar varje kampanjkonto en gång per steg och åtgärd", () => {
    const funnel = buildKostnadsfriRegistrationFunnel({
      facts,
      complete: true,
      cohortSlugs: new Set(["bolag", "bolag2"]),
    });

    expect(funnel).toMatchObject({ available: true, complete: true, unlinkedRows: 2 });
    expect(funnel.all.byIntent).toEqual({
      download: { opened: 1, done: 1, resumed: 1 },
      github: { opened: 1, done: 0, resumed: 0 },
      publish: { opened: 2, done: 0, resumed: 0 },
    });
    expect(funnel.all.total).toEqual({ opened: 3, done: 2, resumed: 1 });
    expect(funnel.all.doneWithoutIntent).toBe(1);
    expect(funnel.cohort.byIntent.publish).toEqual({ opened: 1, done: 0, resumed: 0 });
    expect(funnel.cohort.total).toEqual({ opened: 2, done: 2, resumed: 1 });
  });

  it("säger att stegen inte kunde läsas i stället för att visa nollor som fakta", () => {
    const funnel = buildKostnadsfriRegistrationFunnel({ facts: null, complete: true, cohortSlugs: new Set() });
    expect(funnel).toMatchObject({ available: false, complete: false, unlinkedRows: 0 });
    expect(funnel.all.total).toEqual({ opened: 0, done: 0, resumed: 0 });
  });

  it("listar inbjudningarna som öppnade rutan", () => {
    expect([...registerOpenedSlugs(facts)].sort()).toEqual(["bolag", "bolag2", "klassisk"]);
  });
});
