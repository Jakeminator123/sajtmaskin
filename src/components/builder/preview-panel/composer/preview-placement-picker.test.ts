import { afterEach, describe, expect, it, vi } from "vitest";
import {
  componentPlacementFromPick,
  getPreviewPlacementPicker,
  publishPreviewPlacementPicker,
} from "./preview-placement-picker";

describe("componentPlacementFromPick", () => {
  it.each([
    [{ placement: "top", placementLabel: "Längst upp" }, { mode: "top" }],
    [{ placement: "bottom", placementLabel: "Längst ner" }, { mode: "bottom" }],
    [{ placement: "after-hero", placementLabel: "Efter Hero", anchorSectionLabel: "Hero" }, { mode: "after", anchor: "Hero" }],
    [{ placement: "after-content", placementLabel: "Efter Våra  tjänster" }, { mode: "after", anchor: "Våra tjänster" }],
    [{ placement: "after-content", placementLabel: "Efter ", anchorSectionLabel: "  " }, { mode: "bottom" }],
  ])("maps the preview anchor to a proposal placement (%#)", (picked, expected) => {
    expect(componentPlacementFromPick(picked)).toEqual(expected);
  });

  it("keeps an anchor within the placement schema's length", () => {
    const picked = componentPlacementFromPick({
      placement: "after-content", placementLabel: "Efter x", anchorSectionLabel: "å".repeat(200),
    });
    expect(picked?.anchor).toHaveLength(80);
  });

  it("returns null when the customer aborted or the mode could not be shown", () => {
    expect(componentPlacementFromPick("aborted")).toBeNull();
    expect(componentPlacementFromPick(null)).toBeNull();
  });
});

describe("publishPreviewPlacementPicker", () => {
  afterEach(() => expect(getPreviewPlacementPicker()).toBeNull());

  it("serves the latest panel and an old panel's cleanup leaves the new one alone", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unpublishFirst = publishPreviewPlacementPicker(first);
    const unpublishSecond = publishPreviewPlacementPicker(second);
    unpublishFirst();
    expect(getPreviewPlacementPicker()).toBe(second);
    unpublishSecond();
  });
});
