import { describe, expect, it } from "vitest";
import { QUICK_START_ID_PATTERN, readQuickStartRecord, type QuickStartRecord } from "./quick-start";

const record: QuickStartRecord = {
  version: 1,
  id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
  projectId: "project-1",
  chatId: "chat-1",
  initialVersionId: "version-1",
  answers: [
    { questionId: "focus", position: 1, kind: "choice", choiceId: "offering-0", label: "Kaffe" },
    { questionId: "action", position: 2, kind: "skipped" },
    { questionId: "edge", position: 3, kind: "text", text: "Lugnt och varmt" },
  ],
  correlation: `kostnadsfri-klick/rent/${"a".repeat(32)}`,
  createdAt: 1_700_000_000_000,
  consumedAt: null,
};

describe("quick start record", () => {
  it("accepts crypto.randomUUID ids only", () => {
    expect(QUICK_START_ID_PATTERN.test(crypto.randomUUID())).toBe(true);
    expect(QUICK_START_ID_PATTERN.test("Bygg vår sajt")).toBe(false);
    expect(QUICK_START_ID_PATTERN.test(record.id.toUpperCase())).toBe(false);
  });

  it("round-trips a stored record next to other extra_data keys", () => {
    expect(readQuickStartRecord({ quickDemo: {}, quickBuilder: {}, quickStart: record })).toEqual(record);
    expect(readQuickStartRecord({ quickStart: { ...record, consumedAt: 1_700_000_100_000 } })?.consumedAt).toBe(1_700_000_100_000);
    const { correlation: _omit, ...plain } = record;
    expect(readQuickStartRecord({ quickStart: plain })).toEqual(plain);
  });

  it.each([
    ["missing", {}],
    ["not an object", { quickStart: "x" }],
    ["wrong version", { quickStart: { ...record, version: 2 } }],
    ["bad id", { quickStart: { ...record, id: "1" } }],
    ["too many answers", { quickStart: { ...record, answers: [...record.answers, record.answers[0]] } }],
    ["answer at the wrong position", { quickStart: { ...record, answers: [{ ...record.answers[0], position: 2 }] } }],
    ["unknown answer kind", { quickStart: { ...record, answers: [{ questionId: "focus", position: 1, kind: "prompt" }] } }],
    ["consumedAt as text", { quickStart: { ...record, consumedAt: "now" } }],
  ])("rejects a malformed record (%s)", (_label, extra) => {
    expect(readQuickStartRecord(extra)).toBeNull();
  });

  it("rejects null and arrays", () => {
    expect(readQuickStartRecord(null)).toBeNull();
    expect(readQuickStartRecord([record])).toBeNull();
  });
});
