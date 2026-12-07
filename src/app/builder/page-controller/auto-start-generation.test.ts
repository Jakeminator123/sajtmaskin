import { describe, expect, it } from "vitest";
import { canAutoStartKostnadsfriGeneration, canAutoStartQuickFollowup } from "./auto-start-generation";

const base = {
  isAuthenticated: true,
  templateId: null,
  buildMethod: "kostnadsfri" as const,
  resolvedPrompt: "Bygg en sajt",
  chatId: null,
  handoffPromptId: "prompt_1",
  promptParam: null,
};

describe("canAutoStartKostnadsfriGeneration", () => {
  it("allows the landing-page promptId handoff", () => {
    expect(canAutoStartKostnadsfriGeneration(base)).toBe(true);
  });

  it("rejects a raw query prompt even when buildMethod is kostnadsfri", () => {
    expect(
      canAutoStartKostnadsfriGeneration({
        ...base,
        handoffPromptId: null,
        promptParam: "attacker-controlled",
        resolvedPrompt: "attacker-controlled",
      }),
    ).toBe(false);
  });

  it("rejects a combined promptId + raw prompt race", () => {
    expect(
      canAutoStartKostnadsfriGeneration({
        ...base,
        promptParam: "attacker-controlled",
        resolvedPrompt: "attacker-controlled",
      }),
    ).toBe(false);
  });

  it("rejects freeform and logged-out visitors", () => {
    expect(canAutoStartKostnadsfriGeneration({ ...base, buildMethod: "freeform" })).toBe(false);
    expect(canAutoStartKostnadsfriGeneration({ ...base, isAuthenticated: false })).toBe(false);
  });
});

describe("canAutoStartQuickFollowup", () => {
  const quick = {
    isAuthenticated: true,
    quickStartId: "0f8c2b1e-6a4d-4c3b-9e2f-1a2b3c4d5e6f",
    hydrationChatId: "chat_marker",
    chatId: "chat_marker",
    appProjectId: "project_1",
    latestVersionId: "version_1",
    isStreaming: false,
    templateId: null,
    promptParam: null,
  };

  it("allows the first-hydration quick start on its own marker chat", () => {
    expect(canAutoStartQuickFollowup(quick)).toBe(true);
  });

  it("never starts from a raw query prompt or a template entry", () => {
    expect(canAutoStartQuickFollowup({ ...quick, promptParam: "attacker-controlled" })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, templateId: "template_1" })).toBe(false);
  });

  it("requires the chat from the first hydration", () => {
    expect(canAutoStartQuickFollowup({ ...quick, chatId: "chat_other" })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, hydrationChatId: null })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, hydrationChatId: null, chatId: null })).toBe(false);
  });

  it("rejects a missing or malformed id", () => {
    expect(canAutoStartQuickFollowup({ ...quick, quickStartId: null })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, quickStartId: "Bygg en sajt åt mig" })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, quickStartId: quick.quickStartId.toUpperCase() })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, quickStartId: `${quick.quickStartId}x` })).toBe(false);
  });

  it("waits for auth, project, the loaded version and an idle chat", () => {
    expect(canAutoStartQuickFollowup({ ...quick, isAuthenticated: false })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, appProjectId: null })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, latestVersionId: null })).toBe(false);
    expect(canAutoStartQuickFollowup({ ...quick, isStreaming: true })).toBe(false);
  });
});
