import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { frozenFollowUpOrders, readCustomerOrderVersion, type FrozenOrderVersion } from "./customer-order-fixtures";
import fixture from "./fixtures/byggkvalitet/data.json";

describe("frysta kundorder på Preview före första beteendeändringen", () => {
  it("binds every archived order and screenshot to its original bytes", () => {
    for (const site of fixture.cases) {
      for (const order of site.orders) {
        expect(createHash("sha256").update(order.text).digest("hex")).toBe(order.sha256);
      }
      for (const image of site.evidence) {
        const bytes = readFileSync(join(process.cwd(), "src/lib/gen/eval/fixtures/byggkvalitet", image.path));
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(image.sha256);
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([image.imageWidth, image.imageHeight]);
      }
    }
  });

  it("can reconstruct the eleven saved versions without a database", () => {
    const versions = fixture.cases.flatMap((site) => site.runs
      .filter((run) => run.id === "rerun" || site.id === "runa")
      .flatMap((run) => run.outcomes.flatMap<FrozenOrderVersion>((outcome) => outcome.resultVersions)));
    expect(versions).toHaveLength(11);
    for (const version of versions) {
      expect(readCustomerOrderVersion(version).some((file) => file.path === "app/page.tsx")).toBe(true);
    }
    expect(frozenFollowUpOrders().map((order) => order.id)).toEqual([
      "tenn-ton-f1", "tenn-ton-f2", "linje-eker-f1", "linje-eker-f2",
      "atelje-lyktrutan-f1", "atelje-lyktrutan-f2",
    ]);
  });
});
