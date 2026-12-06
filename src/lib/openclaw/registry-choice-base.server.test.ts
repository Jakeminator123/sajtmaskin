import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Version } from "@/lib/db/chat-repository/types";
import { readRegistryChoiceBase } from "./registry-choice.server";

const readStoredVersionDesignPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/chat-repository/versions", () => ({ readStoredVersionDesignPlan }));

const FILES_REVISION = "a".repeat(32);
const PLAN_REVISION = "b".repeat(64);

function version(overrides: Partial<Version> = {}): Version {
  return {
    id: "f3", chat_id: "chat_1", message_id: null, files_revision: FILES_REVISION, lifecycle_stage: "integrations",
    ...overrides,
  } as Version;
}

describe("readRegistryChoiceBase", () => {
  beforeEach(() => {
    readStoredVersionDesignPlan.mockReset().mockResolvedValue(null);
  });

  it("ger en bas när versionens sparade designplan kan styrkas", async () => {
    readStoredVersionDesignPlan.mockResolvedValue({ revision: PLAN_REVISION, routes: ["/"] });
    expect(await readRegistryChoiceBase("chat_1", version(), [])).toEqual({
      versionId: "f3", filesRevision: FILES_REVISION, planRevision: PLAN_REVISION, routes: ["/"],
    });
    expect(readStoredVersionDesignPlan).toHaveBeenCalledExactlyOnceWith("chat_1", "f3", FILES_REVISION);
  });

  it("ger ingen bas när planen inte hör till filrevisionen", async () => {
    expect(await readRegistryChoiceBase("chat_1", version(), [])).toBeNull();
    expect(readStoredVersionDesignPlan).toHaveBeenCalledExactlyOnceWith("chat_1", "f3", FILES_REVISION);
  });

  it.each([
    ["annan chatt", version({ chat_id: "chat_2" })],
    ["ogrundad äldre plan", version({ lifecycle_stage: "design" })],
    ["saknad filrevision", version({ files_revision: null })],
    ["saknad version", undefined],
  ] as const)("läser aldrig en sparad plan för %s", async (_name, candidate) => {
    expect(await readRegistryChoiceBase("chat_1", candidate, [])).toBeNull();
    expect(readStoredVersionDesignPlan).not.toHaveBeenCalled();
  });
});
