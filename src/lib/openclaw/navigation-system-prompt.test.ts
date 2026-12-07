import { describe, expect, it } from "vitest";
import { buildOpenClawNavigationSystemPrompt } from "./navigation-system-prompt";
import { parseOpenClawMessage } from "./text-field-actions";

describe("buildOpenClawNavigationSystemPrompt", () => {
  it("beskriver manifestet, read_files, taken och svarsprefixet", () => {
    const prompt = buildOpenClawNavigationSystemPrompt();
    expect(prompt).toContain("[FILMANIFEST]");
    expect(prompt).toContain('"type":"read_files"');
    expect(prompt).toContain("Högst 4 filer per runda och högst 3 rundor");
    expect(prompt).toContain("[Filinnehåll]");
  });

  it("H23: säger att en liten sajt kommer hel och att äldre läsrundor är rensade", () => {
    const prompt = buildOpenClawNavigationSystemPrompt();
    expect(prompt).toContain("hela koden under [GENERERADE FILER]");
    expect(prompt).toContain("Äldre läsrundor i samtalet är ersatta");
  });

  it("innehåller ett exempelblock som parsern godtar", () => {
    const prompt = buildOpenClawNavigationSystemPrompt();
    const start = prompt.indexOf("<openclaw-action>");
    const end = prompt.indexOf("</openclaw-action>") + "</openclaw-action>".length;
    const parsed = parseOpenClawMessage(prompt.slice(start, end));
    expect(parsed.action).toEqual({
      type: "read_files",
      paths: ["app/page.tsx", "components/hero.tsx"],
      reason: "Kort motivering",
    });
  });

  it("H11: beskriver radintervall och search_code, och lovar inget som verktyget inte gör", () => {
    const prompt = buildOpenClawNavigationSystemPrompt();
    // Före H11 rådde prompten till «färre filer» för att få hela innehållet och
    // förbjöd att läsa samma fil igen — båda gjorde nedre halvan oläsbar.
    expect(prompt).not.toMatch(/färre filer/);
    expect(prompt).not.toMatch(/samma fil två gånger/);
    expect(prompt).toContain("läs vidare med startLine");
    const blocks = [...prompt.matchAll(/<openclaw-action>([\s\S]*?)<\/openclaw-action>/g)];
    const search = blocks.map((block) => parseOpenClawMessage(block[0]).action).find((action) => action?.type === "search_code");
    expect(search).toEqual({ type: "search_code", query: "Öppettider", reason: "Kort motivering" });
    const ranged = /\{"type":"read_files","paths":\[\{[^\n]*?\}\]\}/.exec(prompt);
    expect(ranged).not.toBeNull();
    expect(parseOpenClawMessage(`<openclaw-action>${ranged![0]}</openclaw-action>`).action).toEqual({
      type: "read_files",
      paths: ["app/page.tsx"],
      ranges: { "app/page.tsx": { startLine: 141 } },
    });
  });
});
