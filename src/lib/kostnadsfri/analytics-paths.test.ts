import { describe, expect, it } from "vitest";
import {
  KOSTNADSFRI_INFORMATION_PATH,
  KOSTNADSFRI_STEP_EVENTS,
  alinaQuestionStepEvent,
  classifyKostnadsfriSlug,
  isInviteSlug,
  isKostnadsfriStepEvent,
  isServerOnlyKostnadsfriPath,
  kostnadsfriEventPath,
  kostnadsfriStepEventPath,
  kostnadsfriVisitPath,
  parseKostnadsfriAnalyticsPath,
  parseKostnadsfriStepPath,
  quickMailCorrelationReferrer,
  readQuickMailCorrelation,
} from "./analytics-paths";

describe("kostnadsfri analytics paths", () => {
  it("stores only a valid link id and an allowlisted variant and reads legacy correlations", () => {
    const id = "a".repeat(32);
    expect(quickMailCorrelationReferrer(id, "rent")).toBe(`kostnadsfri-klick/rent/${id}`);
    expect(quickMailCorrelationReferrer(id, "animated")).toBe(`kostnadsfri-klick/animated/${id}`);
    expect(quickMailCorrelationReferrer(id.toUpperCase(), null)).toBe(`kostnadsfri-klick/okand/${id}`);
    expect(quickMailCorrelationReferrer(id, "https://example.com")).toBe(`kostnadsfri-klick/okand/${id}`);
    expect(quickMailCorrelationReferrer(id + "\n", "rent")).toBeUndefined();
    expect(quickMailCorrelationReferrer("invalid", "rent")).toBeUndefined();
    expect(quickMailCorrelationReferrer(null, "animated")).toBeUndefined();
    expect(readQuickMailCorrelation(`kostnadsfri-mail/text/${id}`, null)).toEqual({ messageId: id, variant: "text", status: "reported" });
    expect(readQuickMailCorrelation(`kostnadsfri-klick/okand/${id}`, null)?.variant).toBeNull();
    expect(readQuickMailCorrelation(`kostnadsfri-klick/rent/${id}`, "animated")).toEqual({ messageId: id, variant: "animated", status: "confirmed" });
    expect(readQuickMailCorrelation(`https://example.com/${id}`, "animated")).toBeNull();
    expect(readQuickMailCorrelation(`kostnadsfri-mail/text/${id}/extra`, "text")).toBeNull();
  });

  it("round-trips visit and event paths", () => {
    expect(parseKostnadsfriAnalyticsPath(kostnadsfriVisitPath("jakobs-foretag-ab"))).toEqual({
      slug: "jakobs-foretag-ab",
      event: "besok",
    });
    expect(
      parseKostnadsfriAnalyticsPath(kostnadsfriEventPath("jakobs-foretag-ab", "verifierad")),
    ).toEqual({ slug: "jakobs-foretag-ab", event: "verifierad" });
    expect(kostnadsfriEventPath("ikea-ab", "wizard")).toBe("/kostnadsfri/ikea-ab/wizard");
    expect(kostnadsfriEventPath("ikea-ab", "konto")).toBe("/kostnadsfri/ikea-ab/konto");
    expect(parseKostnadsfriAnalyticsPath(kostnadsfriEventPath("ikea-ab", "wizard"))).toEqual({
      slug: "ikea-ab",
      event: "wizard",
    });
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/konto/")).toEqual({
      slug: "ikea-ab",
      event: "konto",
    });
    expect(parseKostnadsfriAnalyticsPath(kostnadsfriEventPath("ikea-ab", "skapad"))).toEqual({
      slug: "ikea-ab",
      event: "skapad",
    });
  });

  it("tolerates a trailing slash on the landing page", () => {
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/")).toEqual({
      slug: "ikea-ab",
      event: "besok",
    });
  });

  it.each([
    "snabbvisning", "demokonto", "nedladdning", "demoonskemal", "demoandring", "demofel",
  ] as const)("round-trips the server-authored quick event %s", (event) => {
    const path = kostnadsfriEventPath("kafe-ab", event);
    expect(parseKostnadsfriAnalyticsPath(path)).toEqual({ slug: "kafe-ab", event });
    expect(isServerOnlyKostnadsfriPath(path + "/")).toBe(true);
  });

  it("marks the server-authored funnel events as server-only, client diagnostics not", () => {
    expect(isServerOnlyKostnadsfriPath(kostnadsfriEventPath("ikea-ab", "verifierad"))).toBe(true);
    expect(isServerOnlyKostnadsfriPath("/kostnadsfri/ikea-ab/verifierad/")).toBe(true);
    expect(isServerOnlyKostnadsfriPath(kostnadsfriEventPath("ikea-ab", "skapad"))).toBe(true);
    expect(isServerOnlyKostnadsfriPath(kostnadsfriVisitPath("ikea-ab"))).toBe(false);
    expect(isServerOnlyKostnadsfriPath(kostnadsfriEventPath("ikea-ab", "wizard"))).toBe(false);
    expect(isServerOnlyKostnadsfriPath(kostnadsfriEventPath("ikea-ab", "konto"))).toBe(false);
    expect(isServerOnlyKostnadsfriPath("/builder")).toBe(false);
  });

  it.each([...KOSTNADSFRI_STEP_EVENTS])("round-trips the server-only step event %s", (event) => {
    const path = kostnadsfriStepEventPath("kafe-ab", event);
    expect(path).toBe(`/kostnadsfri/kafe-ab/${event}`);
    expect(parseKostnadsfriStepPath(path)).toEqual({ slug: "kafe-ab", event });
    expect(parseKostnadsfriStepPath(path + "/")).toEqual({ slug: "kafe-ab", event });
    expect(isKostnadsfriStepEvent(event)).toBe(true);
    expect(isServerOnlyKostnadsfriPath(path)).toBe(true);
    expect(isServerOnlyKostnadsfriPath(path + "/")).toBe(true);
    // The admin funnel parser and its types stay unchanged until the read side counts steps.
    expect(parseKostnadsfriAnalyticsPath(path)).toBeNull();
  });

  it("maps question outcomes to step events and rejects other step-like paths", () => {
    expect(alinaQuestionStepEvent(1, "besvarad")).toBe("fraga1-besvarad");
    expect(alinaQuestionStepEvent(2, "hoppad")).toBe("fraga2-hoppad");
    expect(alinaQuestionStepEvent(3, "besvarad")).toBe("fraga3-besvarad");
    expect(isKostnadsfriStepEvent("fraga4-besvarad")).toBe(false);
    expect(isKostnadsfriStepEvent("snabbvisning")).toBe(false);
    expect(parseKostnadsfriStepPath("/kostnadsfri/kafe-ab")).toBeNull();
    expect(parseKostnadsfriStepPath("/kostnadsfri/kafe-ab/bygge/mer")).toBeNull();
    expect(parseKostnadsfriStepPath("/kostnadsfri//bygge")).toBeNull();
    expect(parseKostnadsfriStepPath("/kostnadsfri/kafe-ab/snabbvisning")).toBeNull();
    expect(parseKostnadsfriStepPath("/annat/kafe-ab/bygge")).toBeNull();
    expect(isServerOnlyKostnadsfriPath("/kostnadsfri/kafe-ab/bygge/mer")).toBe(false);
  });

  it("accepts generated company slugs and rejects junk tokens", () => {
    expect(isInviteSlug("growth-embedded-ab")).toBe(true);
    expect(isInviteSlug("ikea-ab")).toBe(true);
    expect(isInviteSlug("zax-2-0-ab")).toBe(true);
    expect(isInviteSlug("Z3Jvd3RoLW")).toBe(false);
    expect(isInviteSlug("Growth-Embedded-AB")).toBe(false);
    expect(isInviteSlug("-leading")).toBe(false);
    expect(isInviteSlug("trailing-")).toBe(false);
    expect(isInviteSlug("a--b")).toBe(false);
    expect(isInviteSlug("")).toBe(false);
    expect(isInviteSlug("a".repeat(121))).toBe(false);
  });

  it("classifies register hits, valid orphans and junk separately", () => {
    expect(classifyKostnadsfriSlug("growth-embedded-ab", true)).toBe("utskick");
    expect(classifyKostnadsfriSlug("growth-embedded-ab", false)).toBe("ej_utskick");
    expect(classifyKostnadsfriSlug("Z3Jvd3RoLW", true)).toBe("skrap");
    expect(classifyKostnadsfriSlug("Z3Jvd3RoLW", false)).toBe("skrap");
  });

  it("ignores unrelated and malformed paths", () => {
    expect(parseKostnadsfriAnalyticsPath("/builder")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/okand")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/constructor")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/skapad/mer")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath("/kostnadsfri/ikea-ab/wizard/mer")).toBeNull();
    expect(parseKostnadsfriAnalyticsPath(KOSTNADSFRI_INFORMATION_PATH)).toBeNull();
  });
});
