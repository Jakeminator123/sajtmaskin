import { GENERATION_OVERDRAFT_CREDITS } from "@/lib/credits/pricing";

/**
 * Publika credit-frågor. Prisbelopp ägs av `credit-packages.ts`, gränsen för
 * hur långt ett bygge får gå under noll av `pricing.ts` (H03).
 */
export const homepageCreditFaq = [
  {
    q: "Vad är en credit?",
    a: "Credits är tillgodohavande du köper som engångspaket och använder när du bygger, ändrar eller publicerar. En credit kostar 1 kr i Startpaketet, och större paket ger fler credits per krona.",
  },
  {
    q: "När används credits?",
    a: "När du skapar eller förfinar en sajt, kör frågeguiden, analyserar en befintlig sida eller publicerar. Ett bygge dras efter vad det faktiskt kostade, så kostnaden beror på vad du gör — den är inte densamma varje gång. Prissidan visar startkrav och typisk kostnad per nivå.",
  },
  {
    q: "Finns det en gratis start?",
    a: "Ja. Du kan börja utan kreditkort. Ett nytt konto får sina tre första färdiga versioner på nivån Låg, Mellan eller Hög utan att credits dras, till exempel ett bygge och två ändringar. Mallimport räknas inte som någon av de gratis versionerna.",
  },
  {
    q: "Vad händer när credits tar slut?",
    a: `Ett bygge som har börjat får gå klart även om det kostar upp till ${GENERATION_OVERDRAFT_CREDITS} credits mer än saldot. Saldot blir då negativt, och nästa bygge, ändring eller publicering väntar tills du fyller på. Nedladdning av en färdig sajt fungerar alltid. Credits du redan köpt går inte ut, och det finns ingen prenumeration.`,
  },
] as const;
