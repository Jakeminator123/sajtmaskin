import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Ägarbeslut 2026-12-10 (`docs/decisions/README.md`): den lilla HTML-sidan som
 * visas före det riktiga bygget heter «skiss» överallt där kunden ser den, och
 * glossaryn (`docs/architecture/glossary.md`, «Skiss») bär betydelsen. Testet
 * läser källan i mejllänkens kundtexter och blir rött om «utkast» eller
 * «sajtförslag» kommer tillbaka. Kommentarer räknas inte: där får koden säga
 * `draft` och äldre ord, bara text som kan nå kunden prövas.
 *
 * Undantag, uttryckligen:
 * - `alina-plan.ts` («Bara en sida, som utkastet» och raden under den) ändras av
 *   den öppna PR #2165 och tas efter den.
 * - `campaign-first-build.ts`, `campaign-first-build-phase.ts` och Alinas
 *   kontext i `server-context.ts` läses av modellen, inte av kunden.
 * - `src/app/api/openclaw/chat/route.ts` («Ditt utkast finns kvar» om kundens
 *   chattext) ändras av #2165 och tas efter den.
 * - «Förslag» i andra betydelser står kvar: «Alinas förslag» (hennes
 *   rekommenderade val), förslag på en ändring och sidförslag.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..");

/** The mail link's customer texts: the page, `/q`, the cube, Alina's lines and the campaign's own texts in the builder. */
const MAIL_LINK_CUSTOMER_TEXT_FILES = [
  "src/components/kostnadsfri/quick-demo-page.tsx",
  "src/components/kostnadsfri/alina-cube.tsx",
  "src/components/kostnadsfri/alina-start-panel.tsx",
  "src/app/q/[token]/route.ts",
  "src/lib/kostnadsfri/alina-questions.ts",
  "src/lib/kostnadsfri/alina-functions.ts",
  "src/lib/kostnadsfri/alina-start-prompt.ts",
  "src/lib/kostnadsfri/alina-build-guide.ts",
  "src/lib/kostnadsfri/alina-build-voice.ts",
  "src/lib/kostnadsfri/draft-version.ts",
  "src/lib/db/services/kostnadsfri-builder.ts",
  "src/lib/db/services/kostnadsfri-quick-start.ts",
  "src/app/builder/page-controller/useQuickStartFollowup.ts",
  "src/components/builder/version-history/version-history-view.tsx",
  "src/lib/builder/version-history-status-labels.ts",
] as const;

const OLD_WORDS = /utkast|sajtförslag/i;

/** The source without its comments: block comments, JSX comments and line comments (a `://` in a URL is kept). */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function read(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

describe("ordet «skiss» i mejllänkens kundtexter (ägarbeslut 2026-12-10)", () => {
  it.each(MAIL_LINK_CUSTOMER_TEXT_FILES)("%s säger inte «utkast» eller «sajtförslag» i text kunden kan se", (path) => {
    const hits = withoutComments(read(path))
      .split(/\r?\n/)
      .filter((line) => OLD_WORDS.test(line))
      .map((line) => line.trim());
    expect(hits).toEqual([]);
  });

  it("räknar bort kommentarer men inte text", () => {
    expect(withoutComments("// utkastet\nconst a = \"Skissen\"; // utkast\n/* utkast */ <p>{/* utkast */}Skiss</p>"))
      .not.toMatch(OLD_WORDS);
    expect(withoutComments("const a = \"Utkastet finns kvar\";")).toMatch(OLD_WORDS);
    expect(withoutComments("const url = \"https://sajtmaskin.se/utkast\";")).toMatch(OLD_WORDS);
  });

  it("låter kundens oskickade chattext och skissen ha olika fraser i byggaren", () => {
    const chat = withoutComments(read("src/components/builder/chat/ChatInterface.tsx"));
    expect(chat).not.toMatch(/utkast(?:et)? finns kvar/i);
    expect(chat).toMatch(/Din text finns kvar/);
  });

  it("lovar inte på startsidan att kunden aldrig får en skiss", () => {
    expect(read("src/components/landing-v2/landing-chat-data.ts")).not.toMatch(/statisk skiss/i);
  });
});
