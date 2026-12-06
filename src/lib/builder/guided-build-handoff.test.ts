// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES } from "./init-build-choices";
import { GuidedBuildLoginRequired, startGuidedBuild, takeGuidedStart } from "./guided-build-handoff";

const input = {
  prompt: "  Ett filmatiskt bageri  ",
  choices: {
    ...DEFAULT_INIT_BUILD_CHOICES,
    siteType: "landing" as const,
    hero: { kind: "video" as const, placement: "before-title" as const, url: "https://example.org/brod.mp4" },
  },
};
const receipt = { success: true, projectId: "project-7", promptId: "prompt-9", consumed: false };
const fetchMock = vi.fn<typeof fetch>();

describe("guided build handoff", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    takeGuidedStart(receipt.projectId, receipt.promptId);
    vi.unstubAllGlobals();
  });

  it("stores the structured override exactly once and binds the click to the returned ids", async () => {
    fetchMock.mockResolvedValue(Response.json(receipt));
    const hrefs = await Promise.all([startGuidedBuild(input), startGuidedBuild(input)]);
    expect(hrefs[0]).toBe(hrefs[1]);
    const url = new URL(hrefs[0], "https://example.org");
    expect(url.pathname).toBe("/builder");
    expect(url.searchParams.get("promptId")).toBe(receipt.promptId);
    expect(url.searchParams.get("source")).toBe("guided-init");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/prompts");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      prompt: input.prompt.trim(), guidedBuild: { choices: { hero: input.choices.hero } },
    });
    expect(takeGuidedStart("other", receipt.promptId)).toBe(false);
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(true);
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(false);
  });

  it("retains the attempt on a lost response and supports login without losing choices", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce(new Response(null, {status: 401}))
      .mockResolvedValueOnce(Response.json(receipt));
    await expect(startGuidedBuild(input)).rejects.toThrow("network");
    await expect(startGuidedBuild(input)).rejects.toBeInstanceOf(GuidedBuildLoginRequired);
    await startGuidedBuild(input);
    const ids = fetchMock.mock.calls.map(([,init]) => JSON.parse(String(init?.body)).guidedBuild.attemptId);
    expect(new Set(ids).size).toBe(1);
  });

  it("reopens an existing chat without authorizing another build", async () => {
    const order = { ...input, prompt: "Läs min sajt" };
    fetchMock.mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json({ ...receipt, consumed: true, chatId: "chat-3" }));
    await startGuidedBuild(order);
    const url = new URL(await startGuidedBuild(order), "https://example.org");
    expect(url.searchParams.get("chatId")).toBe("chat-3");
    expect(url.searchParams.has("promptId")).toBe(false);
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(false);
  });

  it("reuses the order after Back without authorizing another init while the chat is being created", async () => {
    const order = { ...input, prompt: "Bankkollen med omdömen" };
    fetchMock.mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json({ ...receipt, consumed: true, chatId: "bank-chat" }));

    await startGuidedBuild(order);
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(true);
    await startGuidedBuild(order);
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(false);
    const reopened = new URL(await startGuidedBuild(order), "https://example.org");
    expect(reopened.searchParams.get("chatId")).toBe("bank-chat");
    expect(takeGuidedStart(receipt.projectId, receipt.promptId)).toBe(false);
    const ids = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).guidedBuild.attemptId);
    expect(new Set(ids).size).toBe(1);
  });
});
