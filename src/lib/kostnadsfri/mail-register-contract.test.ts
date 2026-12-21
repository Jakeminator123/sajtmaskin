import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS,
  normalizeKostnadsfriGeneration,
  parseKostnadsfriRegisterEnvelopes,
  parseKostnadsfriRegisterResponse,
  resolveKostnadsfriGenerationProjection,
} from "./mail-register-contract";

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), "docs", "mail-register-contract.fixture.json"), "utf8"),
) as unknown;

describe("kostnadsfri mail register contract", () => {
  it("classifies the synthetic GET fixture without inventing legacy provenance", () => {
    const pages = parseKostnadsfriRegisterResponse(fixture);
    expect(pages).toHaveLength(3);
    expect(pages.map((page) => page.mailType).sort()).toEqual([
      "animated",
      "text",
      "unregistered",
    ]);
    expect(pages.filter((page) => page.generation.state === "succeeded")).toHaveLength(1);
    expect(pages.filter((page) => page.generation.state === "in-progress")).toHaveLength(1);
    expect(pages.filter((page) => page.generation.state === "unknown")).toHaveLength(1);
    expect(pages.find((page) => page.slug === "legacy-ab")?.started).toBe(1);
  });

  it("degrades missing or invalid generation independently of the send row", () => {
    expect(normalizeKostnadsfriGeneration(undefined).state).toBe("unknown");
    expect(
      normalizeKostnadsfriGeneration({
        state: "succeeded",
        completedAt: "999999-01-01T00:00:00Z",
        siteId: "site_1",
      }),
    ).toEqual({ state: "unknown", completedAt: null, siteId: null });
    expect(
      normalizeKostnadsfriGeneration({
        state: "in-progress",
        completedAt: "2026-10-01T00:00:00Z",
        siteId: null,
      }).state,
    ).toBe("unknown");
  });

  it("preserves quick counters when present and accepts legacy records without them", () => {
    const snapshot = structuredClone(fixture) as { pages: Record<string, unknown>[] };
    const quick = { views: 4, accounts: 1, downloads: 2, requests: 2, edits: 1, errors: 1 };
    snapshot.pages[0].quick = quick;
    const pages = parseKostnadsfriRegisterResponse(snapshot);
    expect(pages[0].quick).toEqual(quick);
    expect(pages[1].quick).toBeUndefined();
  });

  it("preserves unavailable and legacy builder data separately and rejects impossible counts or identifiers", () => {
    const snapshot = structuredClone(fixture) as { pages: Record<string, unknown>[] };
    snapshot.pages[0].quickBuilder = { activated: true, completedEdits: 3, mailMessageId: "b".repeat(32) };
    snapshot.pages[1].quickBuilder = null;
    const pages = parseKostnadsfriRegisterResponse(snapshot);
    expect(pages[0].quickBuilder).toEqual(snapshot.pages[0].quickBuilder);
    expect(pages[1].quickBuilder).toBeNull();
    expect(pages[2].quickBuilder).toBeUndefined();
    for (const invalid of [
      { activated: true, completedEdits: 4, mailMessageId: null },
      { activated: false, completedEdits: 1, mailMessageId: null },
      { activated: true, completedEdits: 0, mailMessageId: "unverified-id" },
    ]) {
      snapshot.pages[0].quickBuilder = invalid;
      expect(() => parseKostnadsfriRegisterResponse(snapshot)).toThrow();
    }
  });

  it("does not infer an accepted mail or generation from URL correlation fields", () => {
    const pages = parseKostnadsfriRegisterResponse({
      ...(fixture as Record<string, unknown>),
      pages: [
        {
          ...(fixture as { pages: Record<string, unknown>[] }).pages[0],
          source: null,
          sentAt: null,
          generation: undefined,
          url: "/kostnadsfri/textbolaget-ab?mail_id=abc&variant=animated",
        },
      ],
    });
    expect(pages[0].mailType).toBe("unregistered");
    expect(pages[0].generation.state).toBe("unknown");
  });

  it("projects only server-owned generation milestones", () => {
    expect(
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: null,
        initialVersionId: null,
        completedAt: null,
        latestGenerationSucceeded: null,
      }).state,
    ).toBe("not-started");
    expect(
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        completedAt: null,
        latestGenerationSucceeded: null,
        lastActivityAt: new Date("2026-12-12T09:50:00Z"),
        now: new Date("2026-12-12T10:00:00Z"),
      }).state,
    ).toBe("in-progress");
    expect(
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        completedAt: null,
        latestGenerationSucceeded: false,
      }).state,
    ).toBe("failed");
    expect(
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
        completedAt: new Date("2026-10-03T08:42:00Z"),
        latestGenerationSucceeded: true,
      }),
    ).toEqual({
      state: "succeeded",
      completedAt: "2026-10-03T08:42:00.000Z",
      siteId: "site_1",
    });
  });

  // SM-187: an imported base is in progress only while the latest turn or log is fresh.
  it("bounds in-progress for an imported base by the activity window", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const imported = (lastActivityAt: Date | null, latestGenerationSucceeded: boolean | null = null) =>
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: "chat_1",
        initialVersionId: "draft_1",
        completedAt: null,
        latestGenerationSucceeded,
        initialVersionImported: true,
        firstAiVersionAt: null,
        generationRequested: true,
        lastActivityAt,
        now,
      }).state;
    const ago = (ms: number) => new Date(now.getTime() - ms);

    expect(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS).toBe(30 * 60 * 1000);
    expect(imported(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS))).toBe("in-progress");
    expect(imported(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS + 1))).toBe("not-started");
    expect(imported(null)).toBe("not-started");
    // A failed log still wins, fresh or not.
    expect(imported(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS + 1), false)).toBe("failed");
  });

  // SM-216: the classic path (a bound chat without any version) has the same window.
  it("bounds in-progress for a bound chat without a version by the same activity window", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const classic = (lastActivityAt: Date | null, latestGenerationSucceeded: boolean | null = null) =>
      resolveKostnadsfriGenerationProjection({
        projectId: "site_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        completedAt: null,
        latestGenerationSucceeded,
        lastActivityAt,
        now,
      }).state;
    const ago = (ms: number) => new Date(now.getTime() - ms);

    expect(classic(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS))).toBe("in-progress");
    expect(classic(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS + 1))).toBe("not-started");
    expect(classic(null)).toBe("not-started");
    // A succeeded log without a version (a question, Avbryt) does not keep it in progress either.
    expect(classic(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS + 1), true)).toBe("not-started");
    expect(classic(ago(KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS + 1), false)).toBe("failed");
  });

  describe("advertised metadata envelopes", () => {
    const base = fixture as Record<string, Record<string, unknown>>;
    const withEnvelope = (key: string, patch: Record<string, unknown> | undefined) => {
      const copy: Record<string, unknown> = structuredClone(fixture) as Record<string, unknown>;
      if (patch === undefined) delete copy[key];
      else copy[key] = { ...base[key], ...patch };
      return copy;
    };

    it("validates registry, analytics and generation on the fixture", () => {
      expect(parseKostnadsfriRegisterEnvelopes(fixture)).toEqual({
        registry: base.registry,
        analytics: base.analytics,
        generation: base.generation,
      });
    });

    it("rejects a response that omits any envelope", () => {
      for (const key of ["registry", "analytics", "generation"]) {
        expect(() => parseKostnadsfriRegisterResponse(withEnvelope(key, undefined))).toThrow();
      }
    });

    it("rejects corrupted pagination metadata", () => {
      for (const patch of [
        { complete: false, nextCursor: null },
        { complete: true, nextCursor: "11" },
        { complete: "yes" },
        { nextCursor: "11abc", complete: false },
        { returned: -1 },
      ]) {
        expect(() => parseKostnadsfriRegisterEnvelopes(withEnvelope("registry", patch))).toThrow();
      }
    });

    it("accepts a capped partial read with partial-unavailable analytics and generation", () => {
      const partial = {
        ...(structuredClone(fixture) as Record<string, unknown>),
        pages: (fixture as { pages: Record<string, unknown>[] }).pages.map((page) => ({
          ...page,
          visits: null,
          verified: null,
          started: null,
          generation: undefined,
        })),
        registry: { ...base.registry, complete: false, nextCursor: "0", paginationMode: "legacy-send-order" },
        analytics: { ...base.analytics, available: false, complete: false },
        generation: { ...base.generation, available: false },
      };
      const envelopes = parseKostnadsfriRegisterEnvelopes(partial);
      expect(envelopes.registry).toMatchObject({ complete: false, nextCursor: "0" });
      expect(envelopes.analytics).toMatchObject({ available: false, complete: false });
      expect(envelopes.generation.available).toBe(false);
      // A legacy row without generation still degrades to unknown, row kept.
      const legacy = parseKostnadsfriRegisterResponse(partial).find((p) => p.slug === "legacy-ab");
      expect(legacy?.generation.state).toBe("unknown");
    });

    it.each(["visits", "verified", "started"])(
      "rejects numeric %s when analytics is unavailable in both parsers",
      (field) => {
        const contradictory = withEnvelope("analytics", { available: false, complete: false });
        for (const parse of [parseKostnadsfriRegisterResponse, parseKostnadsfriRegisterEnvelopes]) {
          expect(() => parse(contradictory)).toThrow();
          const valid = structuredClone(contradictory) as { pages: Record<string, unknown>[] };
          valid.pages = valid.pages.map((page) => ({ ...page, visits: null, verified: null, started: null }));
          expect(() => parse(valid)).not.toThrow();
          valid.pages[0][field] = 0;
          expect(() => parse(valid)).toThrow();
        }
      },
    );

    it("requires unknown generation while unavailable but keeps legacy fallback", () => {
      const unavailable = withEnvelope("generation", { available: false }) as {
        pages: Record<string, unknown>[];
      };
      for (const parse of [parseKostnadsfriRegisterResponse, parseKostnadsfriRegisterEnvelopes]) {
        expect(() => parse(unavailable)).toThrow();
        const legacy = structuredClone(unavailable);
        legacy.pages = legacy.pages.map((page) => ({ ...page, generation: undefined }));
        expect(() => parse(legacy)).not.toThrow();
        legacy.pages[0].generation = { state: "unknown", completedAt: null, siteId: null };
        expect(() => parse(legacy)).not.toThrow();
        legacy.pages[0].generation = { state: "in-progress", completedAt: null, siteId: null };
        expect(() => parse(legacy)).toThrow();
      }
    });

    describe("suppression list per mail address (additive)", () => {
      const suppressions = {
        available: true,
        checkedAt: "2026-12-14T08:00:00.000Z",
        complete: true,
        addresses: [
          { email: "nej@exempel.se", suppressedAt: "2026-12-13T07:30:00.000Z", source: "reply" },
          // A source this reader does not know yet must not reject the register.
          { email: "ny@exempel.se", suppressedAt: "2026-12-13T07:31:00.000Z", source: "framtida-källa" },
        ],
      };
      const withSuppressions = (patch: Record<string, unknown> = {}) => ({
        ...(structuredClone(fixture) as Record<string, unknown>),
        suppressions: { ...suppressions, ...patch },
      });

      it("parses the list and keeps the unchanged fixture valid without it", () => {
        expect(parseKostnadsfriRegisterEnvelopes(withSuppressions()).suppressions).toEqual(suppressions);
        expect(parseKostnadsfriRegisterEnvelopes(fixture)).not.toHaveProperty("suppressions");
      });

      it("accepts an unread list only as unavailable, incomplete and empty", () => {
        const unavailable = { available: false, complete: false, addresses: [] };
        expect(parseKostnadsfriRegisterEnvelopes(withSuppressions(unavailable)).suppressions).toMatchObject(unavailable);
        for (const patch of [
          { available: false, complete: true, addresses: [] },
          { available: false, complete: false },
          { addresses: [{ email: "", suppressedAt: "2026-12-13T07:30:00.000Z", source: "reply" }] },
          { addresses: [{ email: "nej@exempel.se", suppressedAt: "igår", source: "reply" }] },
          { addresses: [{ email: "nej@exempel.se", suppressedAt: "2026-12-13T07:30:00.000Z" }] },
          { complete: "yes" },
        ]) {
          expect(() => parseKostnadsfriRegisterEnvelopes(withSuppressions(patch)), JSON.stringify(patch)).toThrow();
        }
      });
    });

    describe("direct-link steps (additive)", () => {
      const steps = {
        byMail: [{
          messageId: "a".repeat(32), variant: "animated", mailStep: "first",
          firstAt: { alina: "2026-12-01T08:00:00.000Z", "fraga1-besvarad": "2026-12-01T08:02:00.000Z" },
        }],
        unlinked: { alina: 1 },
      };
      const withSteps = (patch: { steps?: unknown; accountSaved?: unknown; envelope?: unknown } = {}) => {
        const copy = structuredClone(fixture) as { pages: Record<string, unknown>[]; steps?: unknown };
        copy.pages[0].steps = "steps" in patch ? patch.steps : steps;
        copy.pages[0].accountSaved = "accountSaved" in patch ? patch.accountSaved : true;
        copy.pages[1].steps = { byMail: [], unlinked: {} };
        copy.pages[1].accountSaved = null;
        copy.steps = "envelope" in patch
          ? patch.envelope
          : { available: true, windowDays: 90, checkedAt: "2026-10-03T10:00:00.000Z", complete: true };
        return copy;
      };

      it("parses valid steps, accountSaved and the steps envelope", () => {
        const value = withSteps();
        const pages = parseKostnadsfriRegisterResponse(value);
        expect(pages[0]).toMatchObject({ steps, accountSaved: true });
        expect(pages[1]).toMatchObject({ steps: { byMail: [], unlinked: {} }, accountSaved: null });
        expect(pages[2].steps).toBeUndefined();
        expect(parseKostnadsfriRegisterEnvelopes(value).steps).toEqual(value.steps);
      });

      it("keeps the unchanged fixture valid for old readers, without a steps envelope", () => {
        expect(parseKostnadsfriRegisterEnvelopes(fixture)).not.toHaveProperty("steps");
        expect(parseKostnadsfriRegisterResponse(fixture).every((page) => page.steps === undefined)).toBe(true);
      });

      it.each([
        ["a bad messageId", { ...steps, byMail: [{ ...steps.byMail[0], messageId: "A".repeat(32) }] }],
        ["an unknown step key in firstAt", { ...steps, byMail: [{ ...steps.byMail[0], firstAt: { besok: "2026-12-01T08:00:00.000Z" } }] }],
        ["an unknown step key in unlinked", { ...steps, unlinked: { skapad: 1 } }],
        ["a zero unlinked count", { ...steps, unlinked: { alina: 0 } }],
        ["a naive timestamp", { ...steps, byMail: [{ ...steps.byMail[0], firstAt: { alina: "2026-12-01T08:00:00" } }] }],
        ["an unknown mail step", { ...steps, byMail: [{ ...steps.byMail[0], mailStep: "third" }] }],
      ])("rejects %s", (_label, invalid) => {
        expect(() => parseKostnadsfriRegisterResponse(withSteps({ steps: invalid }))).toThrow();
      });

      it("rejects page steps while the steps envelope is unavailable, and completeness without availability", () => {
        const unavailable = { available: false, windowDays: 90, checkedAt: "2026-10-03T10:00:00.000Z", complete: false };
        for (const parse of [parseKostnadsfriRegisterResponse, parseKostnadsfriRegisterEnvelopes]) {
          expect(() => parse(withSteps({ envelope: unavailable }))).toThrow();
          const value = withSteps({ envelope: unavailable, steps: null });
          (value.pages[1] as Record<string, unknown>).steps = null;
          expect(() => parse(value)).not.toThrow();
          expect(() => parse(withSteps({ envelope: { ...unavailable, complete: true }, steps: null }))).toThrow();
        }
      });
    });

    it("rejects analytics that claims completeness while unavailable", () => {
      expect(() =>
        parseKostnadsfriRegisterEnvelopes(withEnvelope("analytics", { available: false, complete: true })),
      ).toThrow();
    });
  });
});
