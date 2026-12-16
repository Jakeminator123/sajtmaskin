import type { PreparationBasisV1 } from "./types";
import { addressSchema, type BusinessAddress } from "@/lib/projects/business-facts-schema";

// Suggestions from applied parts only. A note, a URL or a registry record is never an owner's confirmation.
// Limit capture to the street and number, optionally followed by an explicit Swedish postal address.
const prefix = /(?:^|[\s:,(«])(\p{Lu}[\p{L}’'-]{1,28} )$/u;
const lead = /^(?:(?:på|i|till|vid|från|besök|adress|besöksadress|plats|kontakt|hitta|visa|vår|nya|butik|kontor|lokal|kafé) )+/iu;
const suffix = "gatan|vägen|gränden|stigen|torget|platsen|allén|kajen|backen|plan|leden|stranden|parken|byn|udden|ängen|brinken|avenyn|avenyen|esplanaden|boulevarden|stråket|terrassen|bryggan";
const separated = "väg|gata|gränd|torg|allé|plats|stig|park|aveny|esplanad|boulevard";
const street = new RegExp(
  String.raw`(?<![\p{L}\p{N}/@.-])(?:(?:norra|södra|östra|västra|lilla|stora|gamla|nya|s:t|s:ta) )?` +
  String.raw`[\p{L}][\p{L}’'-]{0,55}(?:(?:${suffix})| (?<separate>${separated})) \d{1,5}(?:[-–]\d{1,5})?` +
  String.raw`(?:(?:[a-zåäö]| [a-hj-zåäö])(?![\p{L}\p{N}]))?(?![\p{L}\p{N}/-])`, "giu",
);
const postal = /^[, ]+(\d{3} ?\d{2}) +([\p{Lu}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*){0,2})(?![\p{L}\p{N}])/u;

function mentions(text: string) {
  const found: { start: number; end: number; address: BusinessAddress }[] = [];
  for (const match of text.matchAll(street)) {
    if (/^(?:vånings|pris|betalnings|start|bygg|tids|entré|handlings|leverans)plan /iu.test(match[0])) continue;
    // Keep proper names like “Gustav Adolfs torg” together, excluding introductory words.
    const extra = match.groups?.separate && /^[\p{L}’'-]+s /iu.test(match[0])
      ? prefix.exec(text.slice(0, match.index))?.[1]?.replace(lead, "") ?? ""
      : "";
    const name = extra + match[0];
    const end = match.index + match[0].length;
    const area = postal.exec(text.slice(end));
    const complete = area && addressSchema.safeParse({ street: name, postalCode: area[1], city: area[2] });
    found.push({
      start: match.index - extra.length, end: end + (area?.[0].length ?? 0),
      address: complete?.success ? complete.data : { street: name, postalCode: "", city: "" },
    });
  }
  return found;
}

function normalize(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ");
}

/** The model gets the saved facts separately. Never let a discarded or superseded literal compete with them. */
export function withoutSketchAddresses(text: string, only?: readonly BusinessAddress[]): string {
  let clean = normalize(text);
  const hits = mentions(clean).filter(({ address }) => !only || only.some((chosen) =>
    streetKey(chosen.street) === streetKey(address.street)));
  if (!hits.length) return text;
  for (const hit of hits.reverse()) clean = clean.slice(0, hit.start) + "platsen" + clean.slice(hit.end);
  return clean;
}

const streetKey = (name: string) => name.toLocaleLowerCase("sv").replace(/\s+/gu, "").replaceAll("–", "-");

/** Strip repeated literals from the order and requirements without changing dossier markers or line layout. */
export function omitRepeatedSketchAddresses(order: string, addresses: readonly BusinessAddress[]): string {
  if (!addresses.length) return order;
  return order.split("\n").map((line) => withoutSketchAddresses(line, addresses)).join("\n");
}

export function sketchAddresses(sketch: PreparationBasisV1["sketch"]): BusinessAddress[] {
  const found = new Map<string, BusinessAddress>();
  if (!sketch) return [];
  const fields = [sketch.name, ...sketch.routes.map((route) => route.title),
    ...sketch.parts.flatMap((part) => [part.title, part.note])];
  for (const text of fields) {
    if (!text) continue;
    for (const { address } of mentions(normalize(text))) {
      const key = streetKey(address.street);
      if (address.postalCode || !found.has(key)) found.set(key, address);
    }
  }
  return [...found.values()];
}
