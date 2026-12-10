import { describe, expect, it } from "vitest";

import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { createChatSchema, sendMessageSchema } from "./chat-schemas";

describe("chatSchemas prompt metadata guards", () => {
  for (const [name, schema] of [["create", createChatSchema], ["followup", sendMessageSchema]] as const) {
    it(`${name}: accepts a routed build and rejects a read operation on the build endpoint`, () => {
      expect(schema.safeParse({ message: "Vad gick snett?", meta: { engineOperation: "build" } }).success).toBe(true);
      expect(schema.safeParse({ message: "Vad gick snett?", meta: { engineOperation: "ask" } }).success).toBe(false);
    });
    it(`${name}: accepts a plan and rejects a conflicting build command`, () => {
      const request = { message: "Kan du planera nästa ändring?", meta: { planMode: true } };
      expect(schema.safeParse(request).success).toBe(true);
      expect(schema.safeParse({ ...request, meta: { ...request.meta, engineOperation: "build" } }).success).toBe(false);
    });
    it.each([true, false, undefined])(`${name}: validates materializeImages with missing=off, independently of imageGenerations (%s)`, (choice) => {
      const result = schema.parse({ message: "Build a site", materializeImages: choice, imageGenerations: choice !== true });
      expect(result.materializeImages).toBe(choice === true);
      expect(result.imageGenerations).toBe(choice !== true);
      expect(schema.parse({ message: "Build a site", meta: { materializeImages: true } }).materializeImages).toBe(false);
    });
    it.each(["true", 1, null, {}, []])(`${name}: rejects invalid materializeImages %j`, (choice) => {
      expect(schema.safeParse({ message: "Build a site", materializeImages: choice }).success).toBe(false);
    });
  }
  it("rejects oversized create-chat prompt metadata payloads", () => {
    const result = createChatSchema.safeParse({
      message: "Build a company site",
      meta: {
        promptOriginal: "x".repeat(MAX_CHAT_MESSAGE_CHARS + 1),
      },
    });

    expect(result.success).toBe(false);
  });

  it("rejects oversized send-message formatted prompt payloads", () => {
    const result = sendMessageSchema.safeParse({
      message: "Update the hero copy",
      meta: {
        promptFormatted: "y".repeat(MAX_CHAT_MESSAGE_CHARS + 1),
      },
    });

    expect(result.success).toBe(false);
  });

  it("still accepts bounded prompt metadata payloads", () => {
    const result = createChatSchema.safeParse({
      message: "Build a company site",
      meta: {
        promptOriginal: "x".repeat(128),
        promptFormatted: "y".repeat(128),
        promptAssistModel: "gpt-5.4",
        buildMethod: "freeform",
      },
    });

    expect(result.success).toBe(true);
  });

  for (const [name, schema] of [["create", createChatSchema], ["followup", sendMessageSchema]] as const) {
    it.each([
      { url: `https://example.com/${"x".repeat(16_384)}` },
      { url: "https://example.com/file", filename: "x".repeat(513) },
      { url: "https://example.com/file", mimeType: "x".repeat(129) },
      { url: "https://example.com/file", purpose: "x".repeat(201) },
    ])(`${name}: rejects oversized attachment fields`, (attachment) => {
      expect(
        schema.safeParse({ message: "Build a site", attachments: [attachment] }).success,
      ).toBe(false);
    });

    it(`${name}: rejects oversized referenced ids`, () => {
      expect(
        schema.safeParse({ message: "Build a site", designSystemId: "x".repeat(129) }).success,
      ).toBe(false);
    });
  }

  it("rejects an oversized create-chat project id", () => {
    expect(
      createChatSchema.safeParse({ message: "Build a site", projectId: "x".repeat(129) }).success,
    ).toBe(false);
  });

  // Ägarbeslut 2026-12-10 (Mellan + Fast, ändrar H19 D1): ett nytt bygge utan
  // skickad nivå startar på Mellan; följdmeddelanden får ingen förvald nivå här
  // (de läser chattens sparade nivå). Ett uttryckligt Hög står kvar.
  it("defaults a new build without a tier to Mellan and keeps an explicit Hög", () => {
    const created = createChatSchema.parse({ message: "Build a site" });
    expect(created.modelId).toBe("max");
    expect(createChatSchema.parse({ message: "Build a site", modelId: "premium" }).modelId).toBe("premium");
    expect(sendMessageSchema.parse({ message: "Change the title" }).modelId).toBeUndefined();
  });
});
