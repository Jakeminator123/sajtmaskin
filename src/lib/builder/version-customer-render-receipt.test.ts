import { describe, expect, it } from "vitest";
import { buildVersionCustomerRenderReceipt } from "./version-customer-render-receipt";

const current = {
  category: "product_postcheck.summary",
  meta: { attestedFilesRevision: "current", customerRender: {
    status: "unverified", behaviors: [
      { kind: "motion", route: "/", status: "passed" },
      { kind: "control", route: "/tjanster", status: "unverified" },
    ],
  } },
};

describe("version order receipt", () => {
  it("returns both behavior results of the requested revision", () => {
    const stale = { ...current, meta: { attestedFilesRevision: "older", customerRender: { status: "passed" } } };
    expect(buildVersionCustomerRenderReceipt([stale, current], "current")).toEqual(current.meta.customerRender);
    expect(buildVersionCustomerRenderReceipt([stale, current], "newer")).toBeUndefined();
  });

  it("preserves a legacy aggregate without synthesizing per-behavior results", () => {
    const legacy = { ...current, meta: { filesRevision: "current", customerRender: { status: "passed" } } };
    expect(buildVersionCustomerRenderReceipt([legacy], "current")).toEqual({ status: "passed", behaviors: [] });
  });
});
