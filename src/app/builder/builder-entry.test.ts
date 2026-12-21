import { describe, expect, it } from "vitest";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { deriveBuilderEntryState, welcomePreparationMode } from "./builder-entry";

it("offers the sketch shortcut only for free text and keeps manual preparation on blank entry", () => {
  const entry = deriveBuilderEntryState(params("project=p&buildMethod=freeform&buildIntent=website&promptId=t"));
  expect(welcomePreparationMode(entry.buildMethodParam, entry.source, false, null)).toBe("freeform");
  expect(welcomePreparationMode(null, null, false, null)).toBe("manual");
  expect(welcomePreparationMode("freeform", GUIDED_BUILD_SOURCE, false, null)).toBeNull();
  expect(welcomePreparationMode("freeform", null, true, null)).toBeNull();
  expect(welcomePreparationMode("freeform", null, false, "template-id")).toBeNull();
  for (const method of ["kostnadsfri", "audit", "category", "wizard"] as const) {
    expect(welcomePreparationMode(method, null, false, null)).toBeNull();
  }
});

function params(value: string) {
  return new URLSearchParams(value) as never;
}

describe("deriveBuilderEntryState", () => {
  it("marks the explicit homepage entry as a new blank builder", () => {
    const entry = deriveBuilderEntryState(params("new=1"));

    expect(entry.entryKind).toBe("blank");
    expect(entry.forceNew).toBe(true);
    expect(entry.projectParam).toBeNull();
    expect(entry.chatIdParam).toBeNull();
  });

  it("classifies source=audit as an audit entry and still fetches the handoff", () => {
    const entry = deriveBuilderEntryState(
      params("source=audit&promptId=handoff_1&project=project_1&buildMethod=audit"),
    );

    expect(entry.entryKind).toBe("audit");
    expect(entry.isAuditEntry).toBe(true);
    expect(entry.source).toBe("audit");
    expect(entry.buildMethodParam).toBe("audit");
    expect(entry.shouldFetchPromptHandoff).toBe(true);
    expect(entry.promptId).toBe("handoff_1");
  });

  it("keeps explicit project links as restore entries", () => {
    const entry = deriveBuilderEntryState(params("project=project_1"));

    expect(entry.entryKind).toBe("project-restore");
    expect(entry.forceNew).toBe(false);
  });

  it("counts a homepage handoff with project + new=1 without losing prompt hydration", () => {
    const entry = deriveBuilderEntryState(
      params("project=proj_1&promptId=prompt_1&buildMethod=freeform&new=1"),
    );

    expect(entry.entryKind).toBe("prompt-handoff");
    expect(entry.forceNew).toBe(true);
    expect(entry.shouldFetchPromptHandoff).toBe(true);
    expect(entry.projectParam).toBe("proj_1");
  });
});
