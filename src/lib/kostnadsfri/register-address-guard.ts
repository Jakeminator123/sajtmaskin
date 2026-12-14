/**
 * Registrets gatuadress får inte föras in i sajten av Alina obekräftad (B9,
 * dokument 06 §3). Servern ger Alina adressen som underlag för analys
 * (`readCampaignRegisterAddress`). Spärren gäller det Alina skickar: hennes
 * byggkommando och `request_repair` (följdflödet, `chat-message-stream/handler.ts`)
 * och hennes snabbändring (`quick-edit/route.ts`). Kundens egna skrivna ord är
 * kundens bekräftelse och stoppas aldrig (samordnarens beslut 2026-12-12 på
 * ägarens delegation). Ingen allmän adressigenkänning: bara ett exakt
 * strängvillkor efter normalisering av skiftläge, blanksteg och skiljetecken.
 * Vid ett läsfel går turen igenom, med en loggrad.
 */
import type { BusinessAddress } from "@/lib/projects/business-facts-schema";

/**
 * Gemener, bara bokstäver och siffror med ett blanksteg emellan. Å, ä och ö
 * står kvar: «Ån 2» är inte «an 2».
 */
export function normalizeAddressProbe(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/(\p{L})(\d)/gu, "$1 $2")
    .replace(/[^\p{L}\p{M}\d]+/gu, " ")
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
 * Sant när Alinas text nämner registrets gata, kunden inte själv skrivit den
 * (`customerText`, kundens egna ord i samma beställning) och bolaget inte
 * bekräftat just den gatan. Läsningarna sker i ordning och bara när de behövs.
 * `readConfirmed` ska kasta vid ett läsfel (`readBusinessFactsForProject`), så
 * att läsfel skiljs från «inget sparat»: vid ett läsfel går turen igenom.
 * `presentText` är det som redan står i filerna turen skriver om (SM-190): en
 * gata som redan finns där lägger Alina inte till.
 */
export async function turnHasUnconfirmedRegisterStreet(input: {
  text: string;
  customerText?: string | null;
  presentText?: string | null;
  readRegisterStreet: () => Promise<string | null>;
  readConfirmed: () => Promise<BusinessAddress | null>;
}): Promise<boolean> {
  try {
    if (!/\d/.test(input.text)) return false;
    const registerStreet = await input.readRegisterStreet();
    if (!registerStreet || !textMentionsStreet(input.text, registerStreet)) return false;
    if (input.customerText && textMentionsStreet(input.customerText, registerStreet)) return false;
    if (input.presentText && textMentionsStreet(input.presentText, registerStreet)) return false;
    const confirmed = await input.readConfirmed();
    return !sameStreet(registerStreet, confirmed?.street);
  } catch (error) {
    console.warn("[register-address-guard] Read failed; the turn goes through", error);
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

/** Felkoden i svaret (`error` och `reason`), samma i följdflödet och snabbändringen. */
export const UNCONFIRMED_REGISTER_ADDRESS_REASON = "unconfirmed_register_address";

export const UNCONFIRMED_REGISTER_ADDRESS_MESSAGE =
  "Alina ville lägga registrets gatuadress på sajten, men den är inte bekräftad som besöksadress. " +
  "Bekräfta adressen under Företagsuppgifter i projektet, eller skriv adressen själv i chatten, så kommer den med.";
