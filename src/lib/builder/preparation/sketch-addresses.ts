import type { PreparationBasisV1 } from "./types";
import { addressSchema, type BusinessAddress } from "@/lib/projects/business-facts-schema";

// Suggestions from applied parts only. A note, a URL or a registry record is never an owner's confirmation.
// Limit capture to the street and number, optionally followed by an explicit Swedish postal address.
const street = /(?<![\p{L}\p{N}/@.-])(?<street>(?:(?:norra|södra|östra|västra|lilla|stora|gamla|nya|s:t|s:ta)\s+)?(?:[\p{L}][\p{L}’'-]{0,55}(?:gatan|vägen|gränden|stigen|torget|platsen|allén|kajen|backen|plan|leden|stranden|parken|byn|udden|ängen|brinken)|[\p{L}][\p{L}’'-]{1,39} (?:väg|gata|gränd|torg|allé|plats|stig|park))\s+\d{1,5}(?:[-–]\d{1,5})?(?:(?:[a-zåäö]| [a-hj-zåäö])(?![\p{L}\p{N}]))?)(?![\p{L}\p{N}/-])/giu;
const postal = /^[, ]+(\d{3} ?\d{2}) +([\p{Lu}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*){0,2})(?![\p{L}\p{N}])/u;

export function sketchAddresses(sketch: PreparationBasisV1["sketch"]): BusinessAddress[] {
  const found = new Map<string, BusinessAddress>();
  for (const part of sketch?.parts ?? []) {
    for (const text of [part.title, part.note]) {
      if (!text) continue;
      const normalized = text.normalize("NFC").replace(/\s+/gu, " ");
      for (const match of normalized.matchAll(street)) {
        const name = match.groups!.street;
        if (/^(?:vånings|pris|betalnings|start|bygg|tids|entré|handlings|leverans)plan /iu.test(name)) continue;
        const key = name.toLocaleLowerCase("sv");
        const tail = normalized.slice(match.index + match[0].length);
        const area = postal.exec(tail);
        const complete = area && addressSchema.safeParse({ street: name, postalCode: area[1], city: area[2] });
        if (complete?.success) found.set(key, complete.data);
        else if (!found.has(key)) found.set(key, { street: name, postalCode: "", city: "" });
      }
    }
  }
  return [...found.values()];
}
