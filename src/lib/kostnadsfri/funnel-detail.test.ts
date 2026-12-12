import { describe, expect, it } from "vitest";
import type { KostnadsfriBuildVersion, KostnadsfriFunnelFact } from "@/lib/db/services/kostnadsfri-funnel-events";
import {
  buildKostnadsfriFunnelDetail,
  funnelIndustryKey,
  KOSTNADSFRI_REVISIT_GAP_MS,
  medianMs,
  type FunnelDetailCohortMail,
} from "./funnel-detail";
import { quickThemeForIndustry } from "./quick-site-themes";
import { kostnadsfriDetailPreviousStage } from "./step-funnel-contract";

const A = "a".repeat(32);
const B = "b".repeat(32);
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, 0) + minutes * 60_000);
const mail = (messageId: string, slug: string): FunnelDetailCohortMail => ({
  messageId, slug, flowId: "jocke-first-mail-v1:2026-12-01", campaign: null, industry: null, industryTheme: null,
  acceptedAt: at(0),
});
const fact = (messageId: string | null, slug: string, event: KostnadsfriFunnelFact["event"], minutes: number,
  extra: Partial<KostnadsfriFunnelFact> = {}): KostnadsfriFunnelFact => ({
  slug, event, visitId: "1".repeat(32), env: "production", messageId, firstAt: at(minutes), rows: 1, maxValue: null, ...extra,
});

describe("detaljtrattens hjälpare", () => {
  it("takes the median of whole milliseconds and null for nothing", () => {
    expect(medianMs([])).toBeNull();
    expect(medianMs([3, 1, 2])).toBe(2);
    expect(medianMs([1_000, 2_001])).toBe(1_501);
  });

  it("picks the mail's theme, then the saved draft's, then the register label", () => {
    expect(funnelIndustryKey({ industryTheme: "vard" }, { industry: "Bygg", extra_data: {} })).toBe("vard");
    expect(funnelIndustryKey({ industryTheme: "nonsens" }, {
      industry: "Bygg", extra_data: { quickDemo: { site: { template: "mat" } } },
    })).toBe("mat");
    expect(funnelIndustryKey({ industryTheme: null }, { industry: "IT – AI/Data" }))
      .toBe(quickThemeForIndustry("IT – AI/Data"));
    expect(funnelIndustryKey({ industryTheme: null }, { industry: "Övrigt" })).toBe("original");
    expect(funnelIndustryKey({ industryTheme: null }, undefined)).toBe("okand");
  });
});

describe("buildKostnadsfriFunnelDetail", () => {
  it("finds where a recipient left, a failed build and a revisit only after the gap", () => {
    const visitTwo = { visitId: "2".repeat(32) };
    const detail = buildKostnadsfriFunnelDetail({
      cohort: [mail(A, "bolag"), mail(B, "bolag2")],
      stepFirstAt: (id, step) => (id === B && (step === "bygge" || step === "byggstart") ? at(30) : undefined),
      facts: [
        // A saw question 1 and left; the second visit came 10 minutes later, not a return visit.
        fact(A, "bolag", "klick", 1),
        fact(A, "bolag", "sidvisning", 2),
        fact(A, "bolag", "fraga1-visad", 3),
        fact(A, "bolag", "sidvisning", 12, visitTwo),
        // B came back after the gap and pressed build; the build failed.
        fact(B, "bolag2", "sidvisning", 5),
        fact(B, "bolag2", "sidvisning", 5 + KOSTNADSFRI_REVISIT_GAP_MS / 60_000, visitTwo),
        fact(B, "bolag2", "bygg-klick", 20, { maxValue: 15_000 }),
        // Same mail id, wrong slug: outside the cohort.
        fact(A, "bolag2", "sidvisning", 4),
      ],
      available: true,
      complete: true,
      outcomes: new Map([[B, { startedAttributed: true, firstBuildDone: false, registerOpened: false, accountSaved: false, chatId: "chat-b" }]]),
      buildLogs: new Map([["chat-b", [{ at: at(10), success: true, durationMs: 1 }, { at: at(31), success: false, durationMs: 5 }]]]),
      pages: new Map(),
    });
    expect(detail.stoppedAt).toMatchObject({ loaded: 1, buildStarted: 1, versionSaved: 0, pageUsable: 0 });
    expect(detail.questions[0]).toMatchObject({ shown: 1, answered: 0, skipped: 0, leftHere: 1, medianMs: null });
    // B's success before its byggstart belongs to an earlier build and does not count.
    expect(detail.engagement).toMatchObject({
      visited: 2, revisited: 1, buildFailed: 1, medianBuildMs: null, medianToBuildClickMs: 15_000,
    });
    // B byggde utan att svara: frågesteget räknas bara när en fråga besvarades eller hoppades över.
    expect(detail.overall.reached).toMatchObject({ accepted: 2, clicked: 2, loaded: 2, answered: 0, versionSaved: 0, pageUsable: 0 });
    expect(detail.outsideCohortRows).toBe(1);
    expect(detail.byCampaign).toEqual([
      expect.objectContaining({ key: "flode:jocke-first-mail-v1:2026-12-01", label: "Flöde jocke-first-mail-v1:2026-12-01" }),
    ]);
  });

  // Kuben (2026-12-09): bygget kräver inga svar, och registreringsrutan öppnas
  // också efter ett misslyckat första bygge. De stegen räknas bara när de nåddes.
  it("räknar frågorna, sparad version och användbar sida bara för den som själv nådde dem", () => {
    const detail = buildKostnadsfriFunnelDetail({
      cohort: [mail(A, "bolag"), mail(B, "bolag2")],
      stepFirstAt: (id, step) => (id === A && (step === "bygge" || step === "byggstart") ? at(10) : undefined),
      facts: [
        // A byggde utan att svara; bygget misslyckades, men A tryckte på Ladda ner.
        fact(A, "bolag", "sidvisning", 1),
        // B svarade på första frågan och lämnade sidan.
        fact(B, "bolag2", "sidvisning", 1),
        fact(B, "bolag2", "fraga1-svar", 2, { maxValue: 4_000 }),
      ],
      available: true,
      complete: true,
      outcomes: new Map([[A, { startedAttributed: true, firstBuildDone: false, registerOpened: true, accountSaved: false, chatId: "chat-a" }]]),
      buildLogs: new Map([["chat-a", [{ at: at(11), success: false, durationMs: 5 }]]]),
      pages: new Map(),
    });
    expect(detail.overall.reached).toMatchObject({
      accepted: 2, loaded: 2, answered: 1, pressedBuild: 1, buildStarted: 1, versionSaved: 0, pageUsable: 0, registerOpened: 1, accountSaved: 0,
    });
    expect(detail.stoppedAt).toMatchObject({ answered: 1, registerOpened: 1, versionSaved: 0, pageUsable: 0 });
  });

  // Kriterium B3 (2026-12-12): version sparad och sida användbar är skilda händelser,
  // och importerad HTML (skissen, ett importerat repo, en återställd kopia) är inget AI-bygge.
  describe("sparad version och användbar sida", () => {
    const run = (versions: KostnadsfriBuildVersion[], firstBuildDone = false) => buildKostnadsfriFunnelDetail({
      cohort: [mail(A, "bolag")],
      stepFirstAt: (id, step) => (id === A && (step === "bygge" || step === "byggstart") ? at(10) : undefined),
      facts: [fact(A, "bolag", "sidvisning", 1)],
      available: true,
      complete: true,
      outcomes: new Map([[A, { startedAttributed: true, firstBuildDone, registerOpened: false, accountSaved: false, chatId: "chat-a" }]]),
      buildLogs: new Map(),
      buildVersions: new Map([["chat-a", versions]]),
      pages: new Map(),
    });
    // Skissen är chattens första version och befordrad redan före byggstarten.
    const draft: KostnadsfriBuildVersion = { at: at(5), editKind: "kostnadsfri_draft", messageId: "m-skiss", usable: true };

    it("ger sparad men inte användbar när AI-versionen inte klarat granskningen", () => {
      const detail = run([draft, { at: at(14), editKind: null, messageId: "m-1", usable: false }]);
      expect(detail.overall.reached).toMatchObject({ buildStarted: 1, versionSaved: 1, pageUsable: 0 });
      expect(detail.stoppedAt).toMatchObject({ versionSaved: 1, pageUsable: 0 });
      expect(detail.engagement.buildVersionsAvailable).toBe(true);
    });

    it("ger både sparad och användbar när AI-versionen befordrats", () => {
      const detail = run([draft, { at: at(14), editKind: null, messageId: "m-1", usable: true }]);
      expect(detail.overall.reached).toMatchObject({ versionSaved: 1, pageUsable: 1 });
      expect(detail.stoppedAt).toMatchObject({ versionSaved: 0, pageUsable: 1 });
      expect(kostnadsfriDetailPreviousStage("pageUsable")).toBe("versionSaved");
      expect(kostnadsfriDetailPreviousStage("versionSaved")).toBe("buildStarted");
    });

    it("räknar inte importerad HTML eller en filkopia utan meddelande som ett AI-bygge, inte ens befordrad efter starten", () => {
      const detail = run([
        draft,
        { at: at(14), editKind: "restore", messageId: "m-2", usable: true },
        { at: at(15), editKind: "imported_repo", messageId: "m-3", usable: true },
        { at: at(16), editKind: "quick_edit", messageId: null, usable: true },
        // Integrationsbyggets rena filkopia (finalize-design): ingen edit_kind, men inget meddelande, alltså ingen AI.
        { at: at(17), editKind: null, messageId: null, usable: true },
      ]);
      expect(detail.overall.reached).toMatchObject({ buildStarted: 1, versionSaved: 0, pageUsable: 0 });
      expect(detail.stoppedAt).toMatchObject({ buildStarted: 1 });
    });

    it("räknar en godkänd gratisändring som användbar sida också när versionerna inte kunde läsas", () => {
      const detail = buildKostnadsfriFunnelDetail({
        cohort: [mail(A, "bolag")],
        stepFirstAt: (id, step) => (id === A && step === "byggstart" ? at(10) : undefined),
        facts: [],
        available: true,
        complete: true,
        outcomes: new Map([[A, { startedAttributed: true, firstBuildDone: true, registerOpened: false, accountSaved: false, chatId: "chat-a" }]]),
        buildLogs: null,
        buildVersions: null,
        pages: new Map(),
      });
      expect(detail.overall.reached).toMatchObject({ versionSaved: 1, pageUsable: 1 });
      expect(detail.engagement.buildVersionsAvailable).toBe(false);
    });
  });

  // Kuben (2026-12-09): bygget får startas med frågor obesvarade, då väljer Alina.
  it("räknar inte den som byggde med en fråga obesvarad som att den lämnade frågan", () => {
    const detail = buildKostnadsfriFunnelDetail({
      cohort: [mail(A, "bolag"), mail(B, "bolag2")],
      stepFirstAt: () => undefined,
      facts: [
        // A såg båda frågorna, svarade på den första och byggde.
        fact(A, "bolag", "sidvisning", 1),
        fact(A, "bolag", "fraga1-visad", 1),
        fact(A, "bolag", "fraga2-visad", 1),
        fact(A, "bolag", "fraga1-svar", 2, { maxValue: 4_000 }),
        fact(A, "bolag", "bygg-klick", 3, { maxValue: 9_000 }),
        // B såg båda och gick utan att göra något.
        fact(B, "bolag2", "sidvisning", 1),
        fact(B, "bolag2", "fraga1-visad", 1),
        fact(B, "bolag2", "fraga2-visad", 1),
      ],
      available: true,
      complete: true,
      outcomes: new Map(),
      buildLogs: null,
      pages: new Map(),
    });
    expect(detail.questions[0]).toMatchObject({ shown: 2, answered: 1, skipped: 0, leftHere: 1 });
    expect(detail.questions[1]).toMatchObject({ shown: 2, answered: 0, skipped: 0, leftHere: 1 });
  });
});
