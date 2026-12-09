import { describe, expect, it } from "vitest";
import type { KostnadsfriFunnelFact } from "@/lib/db/services/kostnadsfri-funnel-events";
import {
  buildKostnadsfriFunnelDetail,
  funnelIndustryKey,
  KOSTNADSFRI_REVISIT_GAP_MS,
  medianMs,
  type FunnelDetailCohortMail,
} from "./funnel-detail";
import { quickThemeForIndustry } from "./quick-site-themes";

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
    expect(detail.stoppedAt).toMatchObject({ loaded: 1, buildStarted: 1, buildDone: 0 });
    expect(detail.questions[0]).toMatchObject({ shown: 1, answered: 0, skipped: 0, leftHere: 1, medianMs: null });
    // B's success before its byggstart belongs to an earlier build and does not count.
    expect(detail.engagement).toMatchObject({
      visited: 2, revisited: 1, buildFailed: 1, medianBuildMs: null, medianToBuildClickMs: 15_000,
    });
    expect(detail.overall.reached).toMatchObject({ accepted: 2, clicked: 2, loaded: 2, answered: 1, buildDone: 0 });
    expect(detail.outsideCohortRows).toBe(1);
    expect(detail.byCampaign).toEqual([
      expect.objectContaining({ key: "flode:jocke-first-mail-v1:2026-12-01", label: "Flöde jocke-first-mail-v1:2026-12-01" }),
    ]);
  });
});
