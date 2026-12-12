/**
 * Registrets gatuadress får inte nå genereringen obekräftad (B9, dokument 06
 * §3). Servern ger Alina adressen som underlag för analys
 * (`readCampaignRegisterAddress`); hennes byggkommandon går sedan som en
 * vanlig tur till följdflödet. Där jämförs turens text mot exakt den gata
 * samma server gav henne. Ingen allmän adressigenkänning: bara ett exakt
 * strängvillkor efter normalisering av blanksteg, skiftläge, skiljetecken och
 * diakritiska tecken.
 */
import type { BusinessAddress } from "@/lib/projects/business-facts-schema";

/** Gemener, utan diakritiska tecken, bara bokstäver och siffror med ett blanksteg emellan. */
export function normalizeAddressProbe(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/(\p{L})(\d)/gu, "$1 $2")
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();
}

/**
 * Sant när gatan står som hela ord i texten: «Kafégatan 1» träffar inte
 * «Kafégatan 12». En gata utan siffra prövas inte (registrets gata har alltid
 * en, se `registerAddressForAnalysis`).
 */
export function textMentionsStreet(text: string, street: string): boolean {
  const needle = normalizeAddressProbe(street);
  if (!needle || !/\d/.test(needle) || !/\d/.test(text)) return false;
  return ` ${normalizeAddressProbe(text)} `.includes(` ${needle} `);
}

/** Kunden har bekräftat samma gata i Företagsuppgifter (`meta.business`). */
export function sameStreet(a: string, b: string | null | undefined): boolean {
  return Boolean(b) && normalizeAddressProbe(a) === normalizeAddressProbe(b!);
}

/**
 * Sant när turen nämner registrets gata och kunden inte har bekräftat just den
 * gatan. Läsningarna sker i ordning och bara när de behövs: en tur utan siffra
 * läser ingenting, Företagsuppgifter läses bara när gatan står i texten.
 * Spärren fäller aldrig turen: ett fel i en läsning släpper turen igenom
 * (registrets adress läses då inte heller för Alina, se `openclaw/chat`).
 */
export async function turnHasUnconfirmedRegisterStreet(input: {
  text: string;
  readRegisterStreet: () => Promise<string | null>;
  readConfirmed: () => Promise<BusinessAddress | null>;
}): Promise<boolean> {
  try {
    if (!/\d/.test(input.text)) return false;
    const registerStreet = await input.readRegisterStreet();
    if (!registerStreet || !textMentionsStreet(input.text, registerStreet)) return false;
    const confirmed = await input.readConfirmed();
    return !sameStreet(registerStreet, confirmed?.street);
  } catch (error) {
    console.warn("[register-address-guard] Could not check the turn", error);
    return false;
  }
}

/** Alla strängar i ett värde (meddelande, system, meta), djupast åtta nivåer. */
export function collectTurnText(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectTurnText(item, out, depth + 1);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectTurnText(item, out, depth + 1);
  }
  return out;
}

export const UNCONFIRMED_REGISTER_ADDRESS_MESSAGE =
  "Beställningen innehåller registrets gatuadress, som inte är bekräftad som besöksadress. " +
  "Bekräfta adressen under Företagsuppgifter, eller ta bort den ur beställningen, och skicka igen.";
