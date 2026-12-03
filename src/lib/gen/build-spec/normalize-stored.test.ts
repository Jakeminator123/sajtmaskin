import { describe, expect, it } from "vitest";
import { isPreviewLifecycleStage, normalizeStoredBuildSpec } from "./normalize-stored";

describe("normalizeStoredBuildSpec", () => {
  it("maps legacy previewPolicy to stage and drops the old key", () => {
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity3", contextPolicy: "heavy" })).toEqual({
      stage: "integrations",
      contextPolicy: "heavy",
    });
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity2" })).toEqual({ stage: "design" });
  });

  it("maps the removed strict verification policy to standard", () => {
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity3", verificationPolicy: "strict" })).toEqual({
      stage: "integrations",
      verificationPolicy: "standard",
    });
    expect(normalizeStoredBuildSpec({ verificationPolicy: "fast" })).toEqual({ verificationPolicy: "fast" });
    expect(normalizeStoredBuildSpec({ verificationPolicy: "paranoid" })).toEqual({ verificationPolicy: "paranoid" });
  });

  it("keeps a current-shape spec unchanged", () => {
    const current = { stage: "design", verificationPolicy: "fast", qualityTarget: "premium" };
    expect(normalizeStoredBuildSpec(current)).toEqual(current);
  });

  it("lets a valid stage win over a contradicting legacy previewPolicy", () => {
    expect(normalizeStoredBuildSpec({ stage: "design", previewPolicy: "fidelity3" })).toEqual({ stage: "design" });
  });

  it("drops garbage stage values instead of passing them on", () => {
    expect(normalizeStoredBuildSpec({ stage: "fidelity3" })).toEqual({});
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity9" })).toEqual({});
    expect(normalizeStoredBuildSpec({ stage: 3, previewPolicy: "fidelity3" })).toEqual({ stage: "integrations" });
  });

  it("maps the retired release-candidate target to premium", () => {
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity3", qualityTarget: "release-candidate" }))
      .toEqual({ stage: "integrations", qualityTarget: "premium" });
    expect(normalizeStoredBuildSpec({ stage: "design", qualityTarget: "premium" }))
      .toEqual({ stage: "design", qualityTarget: "premium" });
  });

  it("recovers the stage from a fidelity3-only value when a persisted subset carries no stage", () => {
    expect(normalizeStoredBuildSpec({ verificationPolicy: "strict" }))
      .toEqual({ stage: "integrations", verificationPolicy: "standard" });
    expect(normalizeStoredBuildSpec({ qualityTarget: "release-candidate" }))
      .toEqual({ stage: "integrations", qualityTarget: "premium" });
    expect(normalizeStoredBuildSpec({ previewPolicy: "fidelity2", verificationPolicy: "strict" }))
      .toEqual({ stage: "design", verificationPolicy: "standard" });
    expect(normalizeStoredBuildSpec({ verificationPolicy: "standard", qualityTarget: "premium" }))
      .toEqual({ verificationPolicy: "standard", qualityTarget: "premium" });
  });

  it("returns null for non-objects", () => {
    for (const value of [null, undefined, "fidelity3", 3, [], true]) {
      expect(normalizeStoredBuildSpec(value)).toBeNull();
    }
  });

  it("does not mutate its input", () => {
    const stored = { previewPolicy: "fidelity3" };
    normalizeStoredBuildSpec(stored);
    expect(stored).toEqual({ previewPolicy: "fidelity3" });
  });

  it("guards the stage union", () => {
    expect(isPreviewLifecycleStage("design")).toBe(true);
    expect(isPreviewLifecycleStage("integrations")).toBe(true);
    expect(isPreviewLifecycleStage("fidelity2")).toBe(false);
  });
});
