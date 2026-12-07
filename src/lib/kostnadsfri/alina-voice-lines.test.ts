import { describe, expect, it } from "vitest";
import { alinaSpeechParts } from "@/lib/avatar/alina-speech-parts";
import { ALINA_CLOSING_LINES, alinaQuestionCountText, buildAlinaStart, type AlinaStart } from "./alina-questions";
import { alinaCurrentVoiceLine, alinaOpeningLine, alinaVoiceScript, isAlinaVoiceScriptPart } from "./alina-voice-lines";
import type { ThemedQuickSite } from "./quick-site-themed";

const site: ThemedQuickSite = {
  version: 1,
  template: "natur",
  companyName: "Jakobs Vildmarkshotell AB",
  heading: "Vildmark.",
  introduction: "Ett hotell i vildmarken.",
  offerings: [
    { title: "Hotellrum", description: "" },
    { title: "Guidade turer", description: "" },
  ],
  isDemo: false,
  category: "Vildmarkshotell",
  look: 1,
  about: "Jakobs Vildmarkshotell AB.",
  place: "Kiruna",
  orgNumber: "556677-8899",
};
const personal = buildAlinaStart(site, { personal: true, contactFirstName: "Jakob" });
const [focus, action, edge] = personal.questions;

/** Everything the panel shows for the start, as text. */
function shown(start: AlinaStart, free: boolean): string {
  return [...start.intro.lines, alinaQuestionCountText(start.questions.length, free, start.personal),
    ...start.questions.map((question) => question.prompt), ...Object.values(ALINA_CLOSING_LINES)].join(" ");
}

describe("Alinas talmanus på mejllänkens sida (H30 PR B)", () => {
  it("öppnar med hälsningen, första meningen om frågorna och första frågan", () => {
    expect(alinaOpeningLine(personal, true)).toBe(
      "Hej Jakob, jag är Alina. Först har jag bara tre korta frågor, så att anpassningen blir så bra som möjligt. " +
      "Vad ska besökarna se först?");
    expect(alinaOpeningLine(personal, false)).toBe(
      "Hej Jakob, jag är Alina. Först har jag bara tre korta frågor om vad sajten ska lyfta fram. Vad ska besökarna se först?");
  });

  it("säger varje senare fråga när den blir aktuell, och avslutet som visas", () => {
    expect(alinaCurrentVoiceLine(personal, [], true)).toEqual({ id: "opening", text: alinaOpeningLine(personal, true) });
    expect(alinaCurrentVoiceLine(personal, [{}], true)).toEqual({ id: "question:action", text: action.prompt });
    expect(alinaCurrentVoiceLine(personal, [{}, { skipped: true }], true)).toEqual({ id: "question:edge", text: edge.prompt });
    expect(alinaCurrentVoiceLine(personal, [{}, { skipped: true }, {}], true))
      .toEqual({ id: "closing", text: ALINA_CLOSING_LINES.answered });
    expect(alinaCurrentVoiceLine(personal, [{ skipped: true }, { skipped: true }, { skipped: true }], true))
      .toEqual({ id: "closing", text: ALINA_CLOSING_LINES.asIs });
    expect(alinaCurrentVoiceLine(personal, [{}, {}, {}], false)).toEqual({ id: "closing", text: ALINA_CLOSING_LINES.open });
    expect(focus.prompt).toBe("Vad ska besökarna se först?");
  });

  it("säger hälsningen och avslutet när det inte finns några frågor", () => {
    const none: AlinaStart = { ...personal, questions: [] };
    expect(alinaCurrentVoiceLine(none, [], true)).toEqual({ id: "opening", text: `Hej Jakob, jag är Alina. ${ALINA_CLOSING_LINES.asIs}` });
    expect(alinaOpeningLine(none, false)).toBe(`Hej Jakob, jag är Alina. ${ALINA_CLOSING_LINES.open}`);
  });

  it("säger bara det som också står i texten", () => {
    for (const start of [personal, buildAlinaStart(site)]) {
      for (const free of [true, false]) {
        const text = shown(start, free);
        const said = [alinaOpeningLine(start, free), ...start.questions.map((question) => question.prompt),
          ...Object.values(ALINA_CLOSING_LINES)];
        for (const line of said) {
          for (const sentence of line.split(/(?<=[.?])\s/u)) expect(text).toContain(sentence);
        }
      }
    }
  });

  it("godtar bara exakt en av scenens delar av en manusrad", () => {
    for (const line of alinaVoiceScript(personal))
      for (const part of alinaSpeechParts(line)) expect(isAlinaVoiceScriptPart(personal, part)).toBe(true);
    expect(isAlinaVoiceScriptPart(personal, "Hej Jakob, jag är Alina.")).toBe(false);
    expect(isAlinaVoiceScriptPart(personal, focus.prompt + " ")).toBe(false);
    expect(isAlinaVoiceScriptPart(personal, "Köp aktier nu.")).toBe(false);
    expect(isAlinaVoiceScriptPart(personal, "")).toBe(false);
    // Another visitor's first name is not in this page's script.
    expect(isAlinaVoiceScriptPart(personal, alinaOpeningLine(buildAlinaStart(site, { personal: true, contactFirstName: "Anna" }), true)))
      .toBe(false);
  });
});
