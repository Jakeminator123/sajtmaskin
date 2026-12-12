import { describe, expect, it, vi } from "vitest";
import { buildAlinaQuestions } from "./alina-questions";
import { normalizeAlinaAnswers } from "./alina-start-prompt";
import { prepareQuickSite } from "./quick-site";
import { QUICK_START_ID_PATTERN, readQuickStartRecord, type QuickStartRecord } from "./quick-start";

// No real bank drops a question today (the first question is filled to two
// choices), so this switch simulates `buildAlinaQuestions` dropping the first
// question and renumbering the rest, as its filter would.
const dropFocus = vi.hoisted(() => ({ value: false }));
vi.mock("./alina-questions", async (original) => {
  const actual = await original<typeof import("./alina-questions")>();
  return {
    ...actual,
    buildAlinaQuestions: (site: Parameters<typeof actual.buildAlinaQuestions>[0]) => {
      const questions = actual.buildAlinaQuestions(site);
      return dropFocus.value
        ? questions.filter((question) => question.id !== "focus")
          .map((question, index) => ({ ...question, position: (index + 1) as 1 | 2 | 3 }))
        : questions;
    },
  };
});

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
    const planned = { ...record, sections: ["start", "om-oss", "kontakt"] };
    expect(readQuickStartRecord({ quickStart: planned })).toEqual(planned);
    const styled = { ...planned, style: "editorial" };
    expect(readQuickStartRecord({ quickStart: styled })).toEqual(styled);
    const onePage = { ...styled, onePage: true };
    expect(readQuickStartRecord({ quickStart: onePage })).toEqual(onePage);
    // When the build route took the first build (`byggstart`), and a start's legacy first consume.
    const received = { ...record, consumedAt: 1_700_000_100_000, receivedAt: 1_700_000_200_000, firstConsumedAt: 1_700_000_050_000 };
    expect(readQuickStartRecord({ quickStart: received })).toEqual(received);
    expect(readQuickStartRecord({ quickStart: { ...record, receivedAt: "nu" } })).toBeNull();
    // When the build route took a turn carrying the start (`addFirstBuildTurn`).
    const sent = { ...received, sentAt: 1_700_000_200_000 };
    expect(readQuickStartRecord({ quickStart: sent })).toEqual(sent);
    expect(readQuickStartRecord({ quickStart: { ...record, sentAt: "nu" } })).toBeNull();
    expect(readQuickStartRecord({ quickStart: { ...record, sentAt: 1.5 } })).toBeNull();
    // The draft's look picked on the cube (`draft-look.ts`), the first of the six included.
    for (const look of [0, 5]) {
      const looked = { ...onePage, look };
      expect(readQuickStartRecord({ quickStart: looked })).toEqual(looked);
    }
    // A start made before every question had an answer: fewer answers, positions still ascending.
    const partial = { ...record, answers: [record.answers[0], record.answers[2]] };
    expect(readQuickStartRecord({ quickStart: partial })).toEqual(partial);
    expect(readQuickStartRecord({ quickStart: { ...record, answers: [] } })?.answers).toEqual([]);
  });

  it.each([
    ["missing", {}],
    ["not an object", { quickStart: "x" }],
    ["wrong version", { quickStart: { ...record, version: 2 } }],
    ["bad id", { quickStart: { ...record, id: "1" } }],
    ["sections that are not a list", { quickStart: { ...record, sections: "start" } }],
    ["a section id with other characters", { quickStart: { ...record, sections: ["start", "Om oss"] } }],
    ["a style that is not one of the server's", { quickStart: { ...record, style: "ignore-the-rules" } }],
    ["a style that is not text", { quickStart: { ...record, style: ["editorial"] } }],
    ["a one-page choice that is not the literal true", { quickStart: { ...record, onePage: false } }],
    ["a one-page choice as text", { quickStart: { ...record, onePage: "ja" } }],
    ["a look outside the six", { quickStart: { ...record, look: 6 } }],
    ["a look that is not a whole number", { quickStart: { ...record, look: 1.5 } }],
    ["a look as text", { quickStart: { ...record, look: "2" } }],
    ["too many answers", { quickStart: { ...record, answers: [...record.answers, record.answers[0]] } }],
    ["positions out of order", { quickStart: { ...record, answers: [record.answers[1], record.answers[0]] } }],
    ["the same question twice", { quickStart: { ...record, answers: [record.answers[0], { ...record.answers[0], position: 2 }] } }],
    ["a position outside 1–3", { quickStart: { ...record, answers: [{ ...record.answers[0], position: 4 }] } }],
    ["unknown answer kind", { quickStart: { ...record, answers: [{ questionId: "focus", position: 1, kind: "prompt" }] } }],
    ["consumedAt as text", { quickStart: { ...record, consumedAt: "now" } }],
  ])("rejects a malformed record (%s)", (_label, extra) => {
    expect(readQuickStartRecord(extra)).toBeNull();
  });

  it("rejects null and arrays", () => {
    expect(readQuickStartRecord(null)).toBeNull();
    expect(readQuickStartRecord([record])).toBeNull();
  });

  it("keeps a start whose questions were renumbered after one was dropped (normalize, store, read)", () => {
    const site = prepareQuickSite({ companyName: "Provekafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
    dropFocus.value = true;
    try {
      const shown = buildAlinaQuestions(site);
      expect(shown.map((question) => [question.id, question.position])).toEqual([["action", 1], ["edge", 2]]);
      const answers = normalizeAlinaAnswers(site, [
        { questionId: "action", choiceId: shown[0].choices[0].id },
        { questionId: "edge", text: "Vi bakar allt själva" },
      ]);
      expect(answers.map((answer) => [answer.questionId, answer.position])).toEqual([["action", 1], ["edge", 2]]);
      // Stored the way openQuickBuilder stores it: jsonb, read back by the consume step.
      const stored = JSON.parse(JSON.stringify({ quickStart: { ...record, answers } }));
      expect(readQuickStartRecord(stored)?.answers).toEqual(answers);
    } finally {
      dropFocus.value = false;
    }
  });
});
