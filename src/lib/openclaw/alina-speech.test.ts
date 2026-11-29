import { expect, it } from "vitest";
import { alinaSpeechVersion, splitAlinaSpeech, splitDemoAlinaReply } from "./alina-speech";
import { alinaArithmeticAnswer } from "./alina-arithmetic";

it("keeps code and hides only the separate spoken version during streaming", () => {
  const code = "Exempel\n```txt\n[ALINA-TAL] i koden\n```";
  expect(splitAlinaSpeech(code).full).toBe(code);
  expect(splitAlinaSpeech(code + "\n[ALINA-").full).toBe(code);
  expect(splitAlinaSpeech(code + "\n[ALINA-TAL] Huvudsakligt resultat.")).toEqual({
    full: code, spoken: "Huvudsakligt resultat.",
  });
});

it("uses the same completion's conclusion for a fourth sentence, even for a short written answer", () => {
  const full = "Modellen är en 4090. Ljudet är klart. Videon är testad. Premiären flyttas till fredag.";
  const spoken = "Videon är klar på 4090, men premiären blir på fredag.";
  expect(alinaSpeechVersion(full, spoken)).toEqual({
    text: "Jag sammanfattar. " + spoken + " Hela svaret finns i chatten.", summary: true,
  });
  expect(alinaSpeechVersion("Ett. Två. Tre.", "Förkortning.")).toEqual({text: "Ett. Två. Tre.", summary: false});
  expect(alinaSpeechVersion("Hej!")).toEqual({text: "Hej!", summary: false});
  expect(alinaSpeechVersion("De öppnar tio.\n\nKällor:\nhttps://example.com/" + "a".repeat(320))).toEqual({text: "De öppnar tio.", summary: false});
  expect(alinaSpeechVersion(full, "x".repeat(450)).text).toBe("Ur mitt svar. Modellen är en 4090. Premiären flyttas till fredag. Hela svaret finns i chatten.");
  expect(alinaSpeechVersion("x".repeat(500)).text).toBe("Hela svaret finns i chatten.");
});

it("isolates speech, proposed work and examples in both output orders", () => {
  const full = "Råd med ett exempel.\n~~~text\n[DEMOFÖRSLAG]\n[ALINA-TAL]\n~~~";
  for (const tail of [
    "[ALINA-TAL] Slutsats.\n[DEMOFÖRSLAG]\nLägg till bokning.",
    "[DEMOFÖRSLAG]\nLägg till bokning.\n[ALINA-TAL]\nSlutsats.",
  ]) expect(splitDemoAlinaReply(full + "\n" + tail)).toEqual({full, spoken: "Slutsats.", proposal: "Lägg till bokning."});
  expect(splitDemoAlinaReply("Text\n[DEMOFÖRSLAG]\nEtt\n[DEMOFÖRSLAG]\nTvå").proposal).toBe("");
  const indented = "Ett kodexempel:\n\n    [DEMOFÖRSLAG]\n    Råtext.\n    [ALINA-TAL]\n    Exempel.";
  expect(splitDemoAlinaReply(indented)).toEqual({full: indented, spoken: "", proposal: ""});
});

it("answers literal integer arithmetic and leaves contextual or ambiguous questions to OpenClaw", () => {
  for (const [question, expected] of [
    ["Vad är 2+2?", "4"], ["7 × −3", "-21"], ["Hur mycket blir 12/4?", "3"], ["Räkna ut 7 − 8", "-1"],
  ]) expect(alinaArithmeticAnswer(question)).toBe("Det blir " + expected + ".");
  for (const question of ["Vad kostar 2+2 biljetter?", "Vad är 2+2 och varför?", "1/0", "7/3", "2+2*5", "Ändra priset till 2+2"]) {
    expect(alinaArithmeticAnswer(question)).toBeNull();
  }
});
