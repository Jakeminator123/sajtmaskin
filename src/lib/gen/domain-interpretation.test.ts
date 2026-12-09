import { describe, expect, it, vi } from "vitest";
import {
  interpretedDomainForVariant,
  logDomainInterpretationShadow,
  readBriefDomainProfile,
} from "./domain-interpretation";

const PLUMBER = "Hemsida för en rörmokare i Göteborg med jour dygnet runt";

describe("domainInference (tolkningsplanen PR-7)", () => {
  it("accepts only canonical profiles from the brief", () => {
    expect(readBriefDomainProfile({ domainProfile: "trades" })).toBe("trades");
    expect(readBriefDomainProfile({ domainProfile: "rörmokeri" })).toBeNull();
    expect(readBriefDomainProfile(null)).toBeNull();
  });

  it("gives the variant picker the brief's industry only in interpretation", () => {
    const brief = { domainProfile: "trades" };
    expect(interpretedDomainForVariant(brief, { mode: () => "keyword" })).toBeUndefined();
    expect(interpretedDomainForVariant(brief, { mode: () => "shadow" })).toBeUndefined();
    expect(interpretedDomainForVariant(brief, { mode: () => "interpretation" })).toBe("trades");
    expect(interpretedDomainForVariant({}, { mode: () => "interpretation" })).toBe("general");
  });

  it("logs the word inference next to the brief's profile in shadow, slugs only", () => {
    const log = vi.fn();
    const diff = logDomainInterpretationShadow({ prompt: PLUMBER, brief: { domainProfile: "trades" } }, { mode: () => "shadow", log });
    expect(diff).toMatchObject({ point: "domainInference", source: "brief", agreed: ["trades"], same: true });

    const fallback = logDomainInterpretationShadow({ prompt: PLUMBER, brief: {} }, { mode: () => "shadow", log });
    expect(fallback).toMatchObject({ source: "fallback", keywordOnly: ["trades"], interpretationOnly: ["general"] });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Göteborg|rörmokare/);
  });

  it("stays silent outside shadow", () => {
    const log = vi.fn();
    expect(logDomainInterpretationShadow({ prompt: PLUMBER, brief: {} }, { mode: () => "interpretation", log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });
});
