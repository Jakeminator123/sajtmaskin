import type { QuickFont, QuickSteps } from "./types";

// Bara systemtypsnitt: sidans CSP (`default-src 'none'`) släpper inte in webbtypsnitt.
// Rubrikerna sätts med `font-synthesis:none`, så en vikt som typsnittet saknar
// ger närmaste riktiga snitt i stället för fejkad fetstil. Därför kan affischen
// be om 800: Impact har bara ett snitt och ser ut som förut, medan reserven på
// iPhone (Avenir Next Condensed) och Android (sans-serif-condensed) blir fet.
export const serif: QuickFont = { family: 'Georgia,"Iowan Old Style","Palatino Linotype","Times New Roman",serif', weight: 400 };
export const grotesk: QuickFont = { family: '"Segoe UI","Helvetica Neue",Arial,sans-serif', weight: 700 };
export const poster: QuickFont = { family: 'Impact,"Haettenschweiler","Avenir Next Condensed","Arial Narrow Bold","Arial Black",sans-serif-condensed,sans-serif', weight: 800 };
export const rounded: QuickFont = { family: 'ui-rounded,"SF Pro Rounded","Trebuchet MS","Segoe UI",Arial,sans-serif', weight: 700 };
export const mono: QuickFont = { family: 'ui-monospace,"Cascadia Code",Consolas,"Courier New",monospace', weight: 600 };
/** Lugn, modern sans utan Trebuchets karaktär. */
export const humanist: QuickFont = { family: '"Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif', weight: 650 };

/** Tre steg för tjänsteföretag: hör av er, få ett förslag, vi sätter igång. */
export function serviceSteps(first: string, last: string): QuickSteps {
  return [
    { title: "Hör av er", description: first },
    { title: "Få ett förslag", description: "Vi återkommer med ett upplägg och nästa steg." },
    { title: "Vi sätter igång", description: last },
  ];
}
