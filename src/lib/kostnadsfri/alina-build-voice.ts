import { alinaSpeechParts } from "@/lib/avatar/alina-speech-parts";
import type { AlinaBuildGuide } from "./alina-build-guide";

/**
 * Vad Alina får säga högt om rådkortet under det första kampanjbygget
 * (ägarbeslut 2026-12-09, «blanda in Alina och videoavataren»): guidens egna
 * frågor och inget annat, som på mejllänkens sida (`alina-voice-lines.ts`).
 *
 * - `fraga:mal`: öppningen och målfrågan, när kortet står på den.
 * - `fraga:<id>`: varje följdfråga när kortet står på den.
 * - `klar`: att första versionen är klar och svaren blivit ett förslag.
 *
 * Råden läses inte upp: de är långa, byter av sig själva och skulle ta det
 * mesta av sidans dygnstak. Aldrig kundens egna svar och aldrig det
 * sammanställda förslaget, som bär dem. Kampanjsidans pass får bara säga dessa
 * rader för sidans eget första bygge (`isAlinaBuildVoicePart` i talrutten);
 * konton som släpps in talar som förut. Scenen talar bara när kunden har slagit
 * på rösten och scenen syns.
 *
 * Klientsäker: inga serverimporter.
 */

export type AlinaBuildVoiceLine = { id: string; text: string };

/**
 * Så länge efter byggstarten får kampanjsidans pass säga guidens rader: lika
 * länge som kortet själv lever i fliken (två timmar) och som passet gäller.
 * Kortare skulle neka en sen klar-rad: efter fönstret har sidan inget manus
 * kvar, och då går scenen till text för resten av besöket. Ett chattsvar
 * utanför manuset nekas bara för sig (`reason: "script"`); scenen står kvar.
 */
export const ALINA_BUILD_GUIDE_VOICE_MS = 2 * 60 * 60 * 1000;

export const ALINA_BUILD_VOICE_OPENING = "Medan jag bygger har jag några korta frågor om er affär.";
export const ALINA_BUILD_VOICE_DONE = "Första versionen är klar. Era svar har blivit ett förslag på första ändringen.";

/** Raden för frågan kortet står på (0 är målfrågan). Ingen rad när frågorna är slut. */
export function alinaBuildQuestionLine(guide: AlinaBuildGuide, step: number): AlinaBuildVoiceLine | null {
  if (step === 0) return { id: "fraga:mal", text: `${ALINA_BUILD_VOICE_OPENING} ${guide.goalPrompt}` };
  const question = guide.questions[step - 1];
  return question ? { id: `fraga:${question.id}`, text: question.prompt } : null;
}

export const ALINA_BUILD_DONE_LINE: AlinaBuildVoiceLine = { id: "klar", text: ALINA_BUILD_VOICE_DONE };

/** Varje rad guiden kan säga. */
export function alinaBuildVoiceScript(guide: AlinaBuildGuide): string[] {
  const steps = Array.from({ length: guide.questions.length + 1 }, (_, step) => alinaBuildQuestionLine(guide, step)!.text);
  return [...steps, ALINA_BUILD_VOICE_DONE];
}

/** Om `text` är exakt en av scenens talbegäranden för en rad i guidens manus. */
export function isAlinaBuildVoicePart(guide: AlinaBuildGuide, text: string): boolean {
  return alinaBuildVoiceScript(guide).some((line) => alinaSpeechParts(line).includes(text));
}
