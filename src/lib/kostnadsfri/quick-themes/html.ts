/**
 * Säker markup för temanas egna delar. `html` escapar varje insatt värde, så
 * ett tema kan aldrig skriva ut företagets text oescapad. En `SafeHtml` från
 * ett annat `html`-anrop eller en lista av dem sätts in som den är.
 */

const SAFE = Symbol("quick-safe-html");

export type SafeHtml = { readonly [SAFE]: true; readonly value: string };

export type HtmlValue = string | number | SafeHtml | null | undefined | false | readonly HtmlValue[];

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function isSafeHtml(value: unknown): value is SafeHtml {
  return typeof value === "object" && value !== null && (value as Partial<SafeHtml>)[SAFE] === true;
}

function serialize(value: HtmlValue): string {
  if (value === null || value === undefined || value === false) return "";
  if (Array.isArray(value)) return value.map(serialize).join("");
  if (isSafeHtml(value)) return value.value;
  return escapeHtml(String(value));
}

/** Taggad mall: html`<li>${titel}</li>`. Värden escapas, `SafeHtml` och listor av den gör det inte. */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0];
  values.forEach((value, index) => { out += serialize(value) + strings[index + 1]; });
  return { [SAFE]: true, value: out };
}

/** Bara för rendraren: text som redan är byggd av escapad markup. */
export function trustedHtml(value: string): SafeHtml {
  return { [SAFE]: true, value };
}

export const EMPTY_HTML: SafeHtml = trustedHtml("");
