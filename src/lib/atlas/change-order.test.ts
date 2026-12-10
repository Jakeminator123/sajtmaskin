import { describe, expect, it } from "vitest";
import { buildChangeOrder, EMPTY_WISH, githubBlobUrl, ORDER_GROUND_RULE } from "./change-order";
import { CONTROL_MAP, getControlRow, isEditable } from "./control-map";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function row(id: string) {
  const found = getControlRow(id);
  if (!found) throw new Error(`missing row ${id}`);
  return found;
}

/** The order's lines between a heading and the next blank line. */
function block(order: string, heading: string): string[] {
  const lines = order.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) return [];
  const end = lines.indexOf("", start);
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

describe("change order", () => {
  it("names the row, its reason, every target and context file, the revision and the guards", () => {
    const e1 = row("E1");
    const order = buildChangeOrder(e1, { revision: SHA, wish: "Mörkare primärfärg i hero-fullbleed-bg" }) ?? "";
    expect(order).toContain("Rad: E1 ·");
    expect(order).toContain(`Skäl: ${e1.reason}`);
    expect(order).toContain("Önskan: Mörkare primärfärg i hero-fullbleed-bg");
    expect(order).toContain(`Källorna gäller commit ${SHA}.`);
    const targets = block(order, "Ändra här:");
    for (const { file, symbol } of e1.sources) {
      expect(targets).toContain(`- ${file} · ${symbol}`);
      expect(targets).toContain(`  ${githubBlobUrl(SHA, file)}`);
    }
    const context = block(order, "Läs, ändra inte:");
    for (const { file, symbol } of e1.context ?? []) expect(context).toContain(`- ${file} · ${symbol}`);
    for (const guard of e1.guards ?? []) expect(order).toContain(`- ${guard}`);
    expect(order).toContain("npm run verify:pr -- --plan");
    expect(order).toContain(`ta tillbaka filerna från commit ${SHA}`);
  });

  it("gives every editable row its reason, and lists read-only context only as context", () => {
    for (const entry of CONTROL_MAP.filter(isEditable)) {
      const order = buildChangeOrder(entry, { revision: SHA }) ?? "";
      expect(order, entry.id).toContain(`Skäl: ${entry.reason}`);
      const targets = block(order, "Ändra här:");
      expect(targets.length, entry.id).toBeGreaterThan(0);
      for (const { file, symbol } of entry.context ?? []) {
        expect(targets, entry.id).not.toContain(`- ${file} · ${symbol}`);
        expect(block(order, "Läs, ändra inte:"), entry.id).toContain(`- ${file} · ${symbol}`);
      }
    }
    const l6 = buildChangeOrder(row("L6"), { revision: SHA }) ?? "";
    expect(block(l6, "Ändra här:").join("\n")).not.toContain("NO_INVENTION");
    expect(block(l6, "Läs, ändra inte:").join("\n")).toContain("NO_INVENTION");
  });

  it("says which environment variables outrank the default, and whether they are set where the map runs", () => {
    const k4 = buildChangeOrder(row("K4"), {
      revision: SHA,
      envStatus: {
        SAJTMASKIN_AI_OPENING_IMAGE: "satt",
        SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: "inte satt",
        SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: "avvisad",
      },
    }) ?? "";
    const env = block(k4, "Miljövariabler som går före koden:");
    expect(env).toContain("- SAJTMASKIN_AI_OPENING_IMAGE: satt i miljön där kartan visades");
    expect(env).toContain("- SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: inte satt i miljön där kartan visades");
    expect(env.join("\n")).toContain("SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: satt i miljön där kartan visades, men värdet avvisas");
    expect(env.join("\n")).toContain("En PR ändrar bara standardvärdet");
    const j4 = buildChangeOrder(row("J4"), { revision: SHA }) ?? "";
    const j4Env = block(j4, "Miljövariabler som går före koden:");
    expect(j4Env).toContain("- SAJTMASKIN_BRIEF_MODEL: okänt om den är satt");
    expect(buildChangeOrder(row("F3"), { revision: SHA })).not.toContain("Miljövariabler");
    // Each variable says what it decides, so «satt» is not read as «decides everything».
    for (const { key, scope } of row("J4").envKeys ?? []) {
      expect(j4Env[j4Env.findIndex((line) => line.startsWith(`- ${key}:`)) + 1], key).toBe(`  Styr: ${scope}`);
    }
    expect(j4Env.join("\n")).toMatch(/SAJTMASKIN_ASSIST_MODEL[^\n]*\n {2}Styr: [^\n]*Når inte byggarens förval/);
  });

  it("lists the texts that must stay, for every row that names them", () => {
    const heading = "Måste stå kvar (regler i texten, ta inte bort dem):";
    for (const entry of CONTROL_MAP.filter(isEditable)) {
      const order = buildChangeOrder(entry, { revision: SHA }) ?? "";
      const keep = block(order, heading);
      if (!entry.mustKeep?.length) {
        expect(order, entry.id).not.toContain(heading);
        continue;
      }
      for (const { file, text, why } of entry.mustKeep) {
        expect(keep, entry.id).toContain(`- ${file} · ${text}`);
        expect(keep, entry.id).toContain(`  ${why}`);
      }
      expect(order, entry.id).toContain("Det som står under «Måste stå kvar» finns kvar efteråt; gäller önskan någon av dem, fråga först.");
    }
    const l6 = block(buildChangeOrder(row("L6"), { revision: SHA }) ?? "", heading).join("\n");
    expect(l6).toContain("src/lib/kostnadsfri/alina-plan.ts · ${NO_INVENTION}");
    expect(l6).toContain("src/lib/kostnadsfri/alina-plan.ts · Never invent");
  });

  it("opens every order with the same ground rule, before any target", () => {
    // The rule covers what no row lists: «Måste stå kvar» is the explicit list on top of it.
    for (const pattern of [/påhitt/, /hemligheter/, /personuppgifter/, /leverantörer eller paket/, /sätter tak/, /även om de inte räknas upp/, /fråga i stället för att ändra/]) {
      expect(ORDER_GROUND_RULE).toMatch(pattern);
    }
    for (const entry of CONTROL_MAP.filter(isEditable)) {
      const order = buildChangeOrder(entry, { revision: SHA, wish: "Kortare text" }) ?? "";
      const lines = order.split("\n");
      expect(lines.filter((line) => line === ORDER_GROUND_RULE), entry.id).toHaveLength(1);
      expect(lines.indexOf(ORDER_GROUND_RULE), entry.id).toBeLessThan(lines.indexOf(`Rad: ${entry.id} · ${entry.label}`));
    }
  });

  it("names the same kind of file for other variants, themes and scaffolds, and only on those rows", () => {
    for (const entry of CONTROL_MAP.filter(isEditable)) {
      const order = buildChangeOrder(entry, { revision: SHA }) ?? "";
      if (!entry.siblings) {
        expect(order, entry.id).not.toContain("Samma slags fil");
        continue;
      }
      const { noun, pattern, choose } = entry.siblings;
      const lines = order.split("\n");
      const heading = `Samma slags fil för andra ${noun} (samma fält, samma regler):`;
      expect(block(order, heading), entry.id).toEqual([`- ${pattern}`, `  ${choose}`]);
      // Right after the targets, so the agent reads the two together.
      expect(lines.indexOf(heading), entry.id).toBeGreaterThan(lines.indexOf("Ändra här:"));
      expect(lines.indexOf(heading), entry.id).toBeLessThan(lines.indexOf("Så här:"));
      expect(order, entry.id).toContain("1. Ändra bara det som står under «Ändra här», eller samma fält i den fil under «Samma slags fil» som önskan gäller,");
    }
    expect(CONTROL_MAP.filter(({ siblings }) => siblings).map(({ id }) => id)).toEqual(["D3", "E1", "L2"]);
  });

  it("warns that a scaffold's hints feed its embeddings, which a PR does not rebuild", () => {
    expect(buildChangeOrder(row("D3"), { revision: SHA })).toMatch(/Varning: [^\n]*embedding/);
  });

  it("gives no order for locked or view-only rows", () => {
    const refused = CONTROL_MAP.filter((entry) => !isEditable(entry))
      .filter((entry) => buildChangeOrder(entry, { revision: SHA }) !== null)
      .map(({ id }) => id);
    expect(refused).toEqual([]);
    expect(CONTROL_MAP.filter(isEditable).every((entry) => buildChangeOrder(entry, { revision: SHA }))).toBe(true);
  });

  it("warns where the variant's prose names the same typefaces and colours, and only there", () => {
    expect(buildChangeOrder(row("E1"), { revision: SHA })).toContain("Varning: Variantens prosa");
    expect(buildChangeOrder(row("F3"), { revision: SHA })).not.toContain("Varning:");
  });

  it("says when the source is a branch rather than an exact commit", () => {
    const order = buildChangeOrder(row("B7b"), { revision: "preview", wish: "  " }) ?? "";
    expect(order).toContain("Källorna gäller gren preview, inte exakt commit.");
    expect(order).toContain(`Önskan: ${EMPTY_WISH}`);
    expect(order).not.toContain("ta tillbaka filerna");
  });
});
