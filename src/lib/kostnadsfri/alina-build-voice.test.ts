import { describe, expect, it } from "vitest";
import { alinaSpeechParts } from "@/lib/avatar/alina-speech-parts";
import { buildAlinaBuildGuide, composeAlinaBuildRequest } from "./alina-build-guide";
import {
  ALINA_BUILD_DONE_LINE,
  ALINA_BUILD_VOICE_OPENING,
  alinaBuildQuestionLine,
  alinaBuildVoiceScript,
  isAlinaBuildVoicePart,
} from "./alina-build-voice";

const guide = buildAlinaBuildGuide({
  site: { template: "service" },
  answers: [{ questionId: "action", choiceId: "offert" }],
});

describe("alina-build-voice", () => {
  it("opens with the goal question and then says each follow-up question as the card shows it", () => {
    expect(alinaBuildQuestionLine(guide, 0)).toEqual({ id: "fraga:mal", text: `${ALINA_BUILD_VOICE_OPENING} ${guide.goalPrompt}` });
    guide.questions.forEach((question, index) => {
      expect(alinaBuildQuestionLine(guide, index + 1)).toEqual({ id: `fraga:${question.id}`, text: question.prompt });
    });
    // Past the last question there is nothing more to ask.
    expect(alinaBuildQuestionLine(guide, guide.questions.length + 1)).toBeNull();
  });

  it("has a script of the questions and the done line, without the tips", () => {
    const script = alinaBuildVoiceScript(guide);
    expect(script).toHaveLength(guide.questions.length + 2);
    expect(script.at(-1)).toBe(ALINA_BUILD_DONE_LINE.text);
    for (const tip of guide.tips) expect(script.join(" ")).not.toContain(tip.text);
  });

  it("accepts exactly the scene's speech requests for the script and nothing the customer wrote", () => {
    for (const line of alinaBuildVoiceScript(guide)) {
      for (const part of alinaSpeechParts(line)) expect(isAlinaBuildVoicePart(guide, part)).toBe(true);
    }
    const request = composeAlinaBuildRequest(guide, {
      goalId: guide.goals[0]!.id,
      questions: { [guide.questions[0]!.id]: { text: "Altaner och fönsterbyten" } },
      step: 0,
    })!;
    for (const text of [request, "Altaner och fönsterbyten", guide.goals[0]!.request, guide.questions[0]!.prompt + " Altaner"]) {
      expect(isAlinaBuildVoicePart(guide, text)).toBe(false);
    }
  });

  it("refuses another guide's question: the lines follow the plan the server rebuilds", () => {
    const other = buildAlinaBuildGuide({
      site: { template: "mat" },
      answers: [{ questionId: "action", choiceId: "hitta" }],
    });
    const theirs = alinaBuildVoiceScript(other).filter((line) => !alinaBuildVoiceScript(guide).includes(line));
    expect(theirs.length).toBeGreaterThan(0);
    for (const line of theirs) expect(isAlinaBuildVoicePart(guide, line)).toBe(false);
  });
});
