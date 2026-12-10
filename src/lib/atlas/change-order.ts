/**
 * A copyable change order for an editable control-map row: what the owner
 * wants, which files and symbols to touch, the source at the deployed commit,
 * the tests that touch the row, and how to undo it. Nothing is stored; the
 * order is pasted to an agent, who opens a PR.
 *
 * Pure and client-safe: the page's copy button builds the order in the browser
 * with the owner's own words.
 */

import { CONTROL_AREAS, CONTROL_KIND_LABEL, isEditable, type ControlRow } from "./control-map";

const REPO_BLOB = "https://github.com/Jakeminator123/sajtmaskin/blob/";

export const EMPTY_WISH = "(skriv vad som ska ändras)";

export function isCommitSha(revision: string): boolean {
  return /^[a-f0-9]{40}$/i.test(revision);
}

/** Same URL shape as `SourceLink` in `src/components/atlas/source-link.tsx`. */
export function githubBlobUrl(revision: string, path: string): string {
  return REPO_BLOB + encodeURIComponent(revision) + "/" + path.split("/").map(encodeURIComponent).join("/");
}

/** `null` for locked and view-only rows: they are never offered for change. */
export function buildChangeOrder(
  row: ControlRow,
  { revision, wish }: { revision: string; wish?: string },
): string | null {
  if (!isEditable(row)) return null;
  const exact = isCommitSha(revision);
  const lines: string[] = [
    "Ändringsorder från Styrkartan (/admin/atlas)",
    "",
    `Rad: ${row.id} · ${row.label}`,
    `Område: ${CONTROL_AREAS[row.area]}`,
    `Klass: ${CONTROL_KIND_LABEL[row.kind]} · risk ${row.risk} av 5`,
    `Önskan: ${wish?.trim() || EMPTY_WISH}`,
  ];
  if (row.riskNote) lines.push(`Om det blir fel: ${row.riskNote}`);
  lines.push(
    "",
    exact ? `Källor (commit ${revision}):` : `Källor (gren ${revision}, inte exakt commit):`,
    ...row.sources.flatMap(({ file, symbol }) => [`- ${file} · ${symbol}`, `  ${githubBlobUrl(revision, file)}`]),
  );
  if (row.proseWarning) lines.push("", `Varning: ${row.proseWarning}`);
  if (row.guards?.length) {
    lines.push("", "Tester som rör raden (gröna tester visar inte att utseendet blev bra):", ...row.guards.map((guard) => `- ${guard}`));
  }
  lines.push(
    "",
    "Så här:",
    "1. Ändra bara det raden gäller, i en PR mot preview.",
    `2. Kör \`npm run verify:pr -- --plan\`${row.guards?.length ? " och testerna ovan" : " och riktade tester"}.`,
    exact
      ? `3. Återställning: reverta PR:n, eller ta tillbaka filerna från commit ${revision} (det kartan visade).`
      : "3. Återställning: reverta PR:n.",
  );
  return lines.join("\n");
}
