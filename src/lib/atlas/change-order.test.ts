import { describe, expect, it } from "vitest";
import { buildChangeOrder, EMPTY_WISH, githubBlobUrl } from "./change-order";
import { CONTROL_MAP, getControlRow, isEditable } from "./control-map";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function row(id: string) {
  const found = getControlRow(id);
  if (!found) throw new Error(`missing row ${id}`);
  return found;
}

describe("change order", () => {
  it("names the row, every file and symbol, the revision and the guards", () => {
    const e1 = row("E1");
    const order = buildChangeOrder(e1, { revision: SHA, wish: "Mörkare primärfärg i hero-fullbleed-bg" }) ?? "";
    expect(order).toContain("Rad: E1 ·");
    expect(order).toContain("Önskan: Mörkare primärfärg i hero-fullbleed-bg");
    for (const { file, symbol } of e1.sources) {
      expect(order).toContain(`- ${file} · ${symbol}`);
      expect(order).toContain(githubBlobUrl(SHA, file));
    }
    expect(order).toContain(`Källor (commit ${SHA})`);
    for (const guard of e1.guards ?? []) expect(order).toContain(`- ${guard}`);
    expect(order).toContain("npm run verify:pr -- --plan");
    expect(order).toContain(`ta tillbaka filerna från commit ${SHA}`);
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
    expect(order).toContain("Källor (gren preview, inte exakt commit)");
    expect(order).toContain(`Önskan: ${EMPTY_WISH}`);
    expect(order).not.toContain("ta tillbaka filerna");
  });
});
