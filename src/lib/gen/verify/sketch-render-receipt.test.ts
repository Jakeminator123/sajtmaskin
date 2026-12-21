import { describe, expect, it } from "vitest";
import { sketchReceiptPart, type SketchBuildReceiptV1 } from "./sketch-receipt";
import {
  graftSketchRenderParts, readSketchRenderReceipt, sketchRenderReceiptPart, type SketchRenderReceiptV1,
} from "./sketch-render-receipt";

const RECEIPT: SketchBuildReceiptV1 = {
  v: 1, preparation: { id: "prep:1", revision: 1, digest: "d".repeat(64) }, checked: true,
  parts: [{ id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null }],
  effects: [], functions: [], pinned: [], sourcesDigest: null,
};
const RENDERED: SketchRenderReceiptV1 = {
  v: 1, versionId: "v1", filesRevision: "rev1", checked: true, reason: null,
  parts: [{ id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true }],
  functions: [{ id: "gallery-lightbox", render: "missing", needsSetup: false }],
};

describe("readSketchRenderReceipt", () => {
  it("reads the saved part back", () => {
    expect(readSketchRenderReceipt([{ type: "other" }, sketchRenderReceiptPart(RENDERED)])).toEqual(RENDERED);
    expect(readSketchRenderReceipt(null)).toBeNull();
    expect(readSketchRenderReceipt([{ ...sketchRenderReceiptPart(RENDERED), filesRevision: 3 }])).toBeNull();
  });

  it("reads a part that showed without its content back as present_empty, never as present", () => {
    const empty: SketchRenderReceiptV1 = { ...RENDERED,
      parts: [{ id: "p1", render: "present_empty", desktop: "present_empty", mobile: "present", reachable: true }],
      functions: [{ id: "gallery-lightbox", render: "present_empty", needsSetup: false }] };
    expect(readSketchRenderReceipt([sketchRenderReceiptPart(empty)])).toEqual(empty);
  });

  it("never reads an unknown outcome, or a row of a run that did not read the site, as seen", () => {
    const odd = { ...sketchRenderReceiptPart(RENDERED), parts: [{ id: "p1", render: "shown", desktop: "present" }] };
    expect(readSketchRenderReceipt([odd])?.parts[0]).toEqual(
      { id: "p1", render: "unverified", desktop: "present", mobile: "unverified", reachable: null });
    const notRun = { ...sketchRenderReceiptPart(RENDERED), checked: false };
    expect(readSketchRenderReceipt([notRun])).toMatchObject({
      checked: false,
      parts: [{ id: "p1", render: "unverified", desktop: "unverified", mobile: "unverified" }],
      // A function no page uses stays missing either way.
      functions: [{ id: "gallery-lightbox", render: "missing" }],
    });
  });
});

describe("graftSketchRenderParts", () => {
  const local = [
    { id: "u-local", role: "user", content: "Bygg", uiParts: [] as unknown[] },
    { id: "assistant-req1", role: "assistant", content: "Klart", uiParts: [{ type: "progress" }, { type: "tool" }, sketchReceiptPart(RECEIPT)] as unknown[] },
  ];
  const server = [
    { id: "u1", role: "user", uiParts: [] as unknown[] },
    { id: "m1", role: "assistant", uiParts: [sketchReceiptPart(RECEIPT), sketchRenderReceiptPart(RENDERED)] as unknown[] },
  ];

  it("copies the server's rendered receipt onto the local message with the same static receipt, and nothing else", () => {
    const next = graftSketchRenderParts(local, server);
    expect(next).not.toBe(local);
    expect(next[0]).toBe(local[0]);
    expect(next[1]).toMatchObject({ id: "assistant-req1", content: "Klart" });
    expect(next[1].uiParts.map((part) => (part as { type: string }).type))
      .toEqual(["progress", "tool", "sketch-build-receipt", "sketch-render-receipt"]);
    expect(readSketchRenderReceipt(next[1].uiParts)).toEqual(RENDERED);
  });

  it("returns the same list when nothing changed, so a render loop cannot start", () => {
    const once = graftSketchRenderParts(local, server);
    expect(graftSketchRenderParts(once, server)).toBe(once);
    expect(graftSketchRenderParts(local, [server[0]])).toBe(local);
    expect(graftSketchRenderParts(local, undefined)).toBe(local);
  });

  it("replaces an older rendered receipt, and never pairs a different build's receipt", () => {
    const stale = [{ ...local[1], uiParts: [...local[1].uiParts, sketchRenderReceiptPart({ ...RENDERED, filesRevision: "old" })] }];
    expect(readSketchRenderReceipt(graftSketchRenderParts(stale, server)[0].uiParts)?.filesRevision).toBe("rev1");
    const other = [{ ...local[1], uiParts: [sketchReceiptPart({ ...RECEIPT, preparation: { ...RECEIPT.preparation, revision: 2 } })] }];
    expect(graftSketchRenderParts(other, server)).toBe(other);
  });
});
