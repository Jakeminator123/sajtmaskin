/**
 * A copyable change order for an editable control-map row: the ground rule
 * every order opens with, what the owner wants, the row's reason and limits,
 * where to change, the same kind of file for other variants, themes or
 * scaffolds, what only to read, the rules written inside the targets that
 * must stay, which environment
 * variables outrank the default and what each decides, the source at the
 * deployed commit, the tests that touch the row, and how to undo it. Nothing
 * is stored; the order is pasted to an agent, who opens a PR.
 *
 * Pure and client-safe: the page's copy button builds the order in the browser
 * with the owner's own words. Whether a variable is set comes from the server
 * as a status word, never as the value.
 */

import { CONTROL_AREAS, CONTROL_KIND_LABEL, isEditable, type ControlRow, type SourceRef } from "./control-map";

const REPO_BLOB = "https://github.com/Jakeminator123/sajtmaskin/blob/";

export const EMPTY_WISH = "(skriv vad som ska ändras)";

/**
 * The first rule of every order, the same for every row and written only here.
 * A row's `mustKeep` is the explicit list on top of it; this covers the
 * protective rules no row lists.
 */
export const ORDER_GROUND_RULE =
  "Grundregel för varje ändring härifrån: ändra bara det värde eller den formulering som önskan gäller. " +
  "Andra regler i målfilerna som skyddar mot påhitt, hemligheter, personuppgifter, extra leverantörer eller paket, " +
  "eller som sätter tak, tas inte bort och försvagas inte, även om de inte räknas upp under «Måste stå kvar». " +
  "Är du osäker på om en rad är en sådan regel: fråga i stället för att ändra.";

export const MUST_KEEP_HEADING = "Måste stå kvar (regler i texten, ta inte bort dem):";

/** Whether an environment variable decides the value where the map runs. */
export type EnvStatus = "satt" | "inte satt" | "avvisad";

export const ENV_STATUS_TEXT: Record<EnvStatus, string> = {
  satt: "satt i miljön där kartan visades",
  "inte satt": "inte satt i miljön där kartan visades",
  avvisad: "satt i miljön där kartan visades, men värdet avvisas och kodens standard gäller",
};

export function isCommitSha(revision: string): boolean {
  return /^[a-f0-9]{40}$/i.test(revision);
}

/** Same URL shape as `SourceLink` in `src/components/atlas/source-link.tsx`. */
export function githubBlobUrl(revision: string, path: string): string {
  return REPO_BLOB + encodeURIComponent(revision) + "/" + path.split("/").map(encodeURIComponent).join("/");
}

function refLines(refs: readonly SourceRef[], revision: string): string[] {
  return refs.flatMap(({ file, symbol }) => [`- ${file} · ${symbol}`, `  ${githubBlobUrl(revision, file)}`]);
}

/** `null` for locked and view-only rows: they are never offered for change. */
export function buildChangeOrder(
  row: ControlRow,
  {
    revision,
    wish,
    envStatus = {},
  }: { revision: string; wish?: string; envStatus?: Readonly<Partial<Record<string, EnvStatus>>> },
): string | null {
  if (!isEditable(row)) return null;
  const exact = isCommitSha(revision);
  const context = row.context ?? [];
  const keep = row.mustKeep ?? [];
  const siblings = row.siblings;
  const lines: string[] = [
    "Ändringsorder från Styrkartan (/admin/atlas)",
    "",
    ORDER_GROUND_RULE,
    "",
    `Rad: ${row.id} · ${row.label}`,
    `Område: ${CONTROL_AREAS[row.area]}`,
    `Klass: ${CONTROL_KIND_LABEL[row.kind]} · risk ${row.risk} av 5`,
    `Skäl: ${row.reason}`,
    `Önskan: ${wish?.trim() || EMPTY_WISH}`,
  ];
  if (row.riskNote) lines.push(`Om det blir fel: ${row.riskNote}`);
  lines.push(
    "",
    exact ? `Källorna gäller commit ${revision}.` : `Källorna gäller gren ${revision}, inte exakt commit.`,
    "",
    "Ändra här:",
    ...refLines(row.sources, revision),
  );
  if (siblings) {
    lines.push("", `Samma slags fil för andra ${siblings.noun} (samma fält, samma regler):`, `- ${siblings.pattern}`, `  ${siblings.choose}`);
  }
  if (context.length) lines.push("", "Läs, ändra inte:", ...refLines(context, revision));
  if (keep.length) {
    lines.push("", MUST_KEEP_HEADING, ...keep.flatMap(({ file, text, why }) => [`- ${file} · ${text}`, `  ${why}`]));
  }
  if (row.envKeys?.length) {
    lines.push(
      "",
      "Miljövariabler som går före koden:",
      ...row.envKeys.flatMap(({ key, scope }) => {
        const status = envStatus[key];
        return [`- ${key}: ${status ? ENV_STATUS_TEXT[status] : "okänt om den är satt"}`, `  Styr: ${scope}`];
      }),
      "En PR ändrar bara standardvärdet. Där en variabel är satt gäller den i stället, och den ändras i Vercel: det kräver ett eget uppdrag och ingår inte i den här ordern.",
    );
  }
  if (row.proseWarning) lines.push("", `Varning: ${row.proseWarning}`);
  if (row.guards?.length) {
    lines.push("", "Tester som rör raden (gröna tester visar inte att utseendet blev bra):", ...row.guards.map((guard) => `- ${guard}`));
  }
  lines.push(
    "",
    "Så här:",
    `1. Ändra bara det som står under «Ändra här»${siblings ? ", eller samma fält i den fil under «Samma slags fil» som önskan gäller" : ""}, i en PR mot preview.${context.length ? " Rör inte det som står under «Läs, ändra inte»." : ""}${keep.length ? " Det som står under «Måste stå kvar» finns kvar efteråt; gäller önskan någon av dem, fråga först." : ""}`,
    `2. Kör \`npm run verify:pr -- --plan\`${row.guards?.length ? " och testerna ovan" : " och riktade tester"}.`,
    exact
      ? `3. Återställning: reverta PR:n, eller ta tillbaka filerna från commit ${revision} (det kartan visade).`
      : "3. Återställning: reverta PR:n.",
  );
  return lines.join("\n");
}
