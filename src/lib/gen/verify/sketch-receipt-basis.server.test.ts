// @vitest-environment node
/**
 * N4 on #2263: the receipt names the version and the files it checked. The
 * builder hashes the shown version's files the same way, so a version where
 * only the effect list changed keeps the receipt, any other change does not.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sketchReceiptBasis, stampSketchReceiptBasis } from "./sketch-receipt-basis.server";
import { readSketchBuildReceipt, sketchPartsBasisText, sketchReceiptPart, type SketchBuildReceiptV1 } from "./sketch-receipt";

const RECEIPT: SketchBuildReceiptV1 = {
  v: 1, preparation: { id: "prep_1", revision: 1, digest: "d" }, checked: true,
  parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null,
};
const page = { path: "app/page.tsx", content: "export default function P(){return <main />}", language: "tsx" };
const effects = (on: boolean) => ({ path: "lib/site-effects.ts", content: `export const on = ${on};`, language: "ts" });

async function browserDigest(files: { path: string; content: string }[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sketchPartsBasisText(files)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("sketchReceiptBasis", () => {
  it("names the version, md5 of the saved files_json and a digest the builder computes the same way", async () => {
    const filesJson = JSON.stringify([page, effects(true)]);
    const basis = sketchReceiptBasis("ver_1", filesJson)!;
    expect(basis.versionId).toBe("ver_1");
    // The same value as the generated column `files_revision` (md5(files_json)).
    expect(basis.filesRevision).toBe(createHash("md5").update(filesJson, "utf8").digest("hex"));
    expect(basis.partsDigest).toBe(await browserDigest([{ path: "app/page.tsx", content: page.content }]));
  });

  it("ignores only the effect list: a switch keeps the digest, any other change moves it", () => {
    const before = sketchReceiptBasis("ver_1", JSON.stringify([page, effects(true)]))!;
    const switched = sketchReceiptBasis("ver_2", JSON.stringify([effects(false), page]))!;
    const edited = sketchReceiptBasis("ver_1", JSON.stringify([{ ...page, content: `${page.content}\n` }, effects(true)]))!;
    expect(switched.partsDigest).toBe(before.partsDigest);
    expect(switched.filesRevision).not.toBe(before.filesRevision);
    expect(edited.partsDigest).not.toBe(before.partsDigest);
  });

  it("no basis for unreadable files or a missing version id", () => {
    expect(sketchReceiptBasis("ver_1", "not json")).toBeNull();
    expect(sketchReceiptBasis("", "[]")).toBeNull();
  });
});

describe("stampSketchReceiptBasis", () => {
  it("binds only the receipt, keeps the other parts, and replaces an older basis", () => {
    const filesJson = JSON.stringify([page]);
    const stale = { ...sketchReceiptPart(RECEIPT), basis: { versionId: "old", filesRevision: "x", partsDigest: "y" } };
    const stamped = stampSketchReceiptBasis([{ type: "plan" }, stale], "ver_1", filesJson)!;
    expect(stamped[0]).toEqual({ type: "plan" });
    expect(readSketchBuildReceipt(stamped)?.basis).toEqual(sketchReceiptBasis("ver_1", filesJson));
  });

  it("null without a receipt; unreadable files leave the receipt without a basis", () => {
    expect(stampSketchReceiptBasis([{ type: "plan" }], "ver_1", "[]")).toBeNull();
    expect(stampSketchReceiptBasis(null, "ver_1", "[]")).toBeNull();
    const stale = { ...sketchReceiptPart(RECEIPT), basis: { versionId: "old", filesRevision: "x", partsDigest: "y" } };
    const unbound = stampSketchReceiptBasis([stale], "ver_1", "not json")!;
    expect(readSketchBuildReceipt(unbound)).not.toHaveProperty("basis");
  });

  it("an old receipt without a basis reads without one", () => {
    expect(readSketchBuildReceipt([sketchReceiptPart(RECEIPT)])).not.toHaveProperty("basis");
  });
});
