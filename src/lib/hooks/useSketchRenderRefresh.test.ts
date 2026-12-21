import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { sketchReceiptPart, type SketchBuildReceiptV1 } from "@/lib/gen/verify/sketch-receipt";
import { sketchRenderReceiptPart } from "@/lib/gen/verify/sketch-render-receipt";
import { awaitsSketchRender, useSketchRenderRefresh, versionsSettleKey } from "./useSketchRenderRefresh";

const RECEIPT: SketchBuildReceiptV1 = {
  v: 1, preparation: { id: "prep:1", revision: 1, digest: "d".repeat(64) }, checked: true,
  parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null,
};
const waiting: ChatMessage[] = [
  { id: "a1", role: "assistant", content: "Klart", uiParts: [sketchReceiptPart(RECEIPT)] as never },
];
const done: ChatMessage[] = [{ ...waiting[0], uiParts: [sketchReceiptPart(RECEIPT), sketchRenderReceiptPart({
  v: 1, versionId: "v1", filesRevision: "rev1", checked: true, reason: null, parts: [], functions: [],
})] as never }];

describe("useSketchRenderRefresh", () => {
  it("waits only for a sketch receipt without its rendered check", () => {
    expect(awaitsSketchRender(waiting)).toBe(true);
    expect(awaitsSketchRender(done)).toBe(false);
    expect(awaitsSketchRender([{ role: "assistant", uiParts: [] }])).toBe(false);
    expect(versionsSettleKey([{ id: "v1", verificationState: "pending" }, { versionId: "v2" }])).toBe("v1:pending|v2:");
  });

  it("reads the chat again once when a version settles, never on the first render or while streaming", () => {
    const refresh = vi.fn();
    const pending = [{ id: "v1", verificationState: "pending" }];
    const settled = [{ id: "v1", verificationState: "passed" }];
    const { rerender } = renderHook((props: { versions: unknown[]; isStreaming: boolean; messages: ChatMessage[] }) =>
      useSketchRenderRefresh({ ...props, refresh }), { initialProps: { versions: pending, isStreaming: false, messages: waiting } });
    expect(refresh).not.toHaveBeenCalled();
    rerender({ versions: settled, isStreaming: false, messages: waiting });
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ versions: settled, isStreaming: false, messages: waiting });
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ versions: pending, isStreaming: true, messages: waiting });
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender({ versions: settled, isStreaming: false, messages: done });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
