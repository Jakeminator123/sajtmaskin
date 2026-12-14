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
  // Alina's start on the follow-up: only the opaque start id passes, as in the builder's address.
  it("followup: carries a start id that has the start's shape, and nothing else", () => {
    const id = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
    const parsed = sendMessageSchema.parse({ message: "Bygg", meta: { quickStartId: id } });
    expect(parsed.meta?.quickStartId).toBe(id);
    for (const quickStartId of ["", "start-1", 42, `${id} `]) {
      expect(sendMessageSchema.safeParse({ message: "Bygg", meta: { quickStartId } }).success).toBe(false);
    }
  });
  // L2 PR C: only the revision of the confirmed build basis comes from the request.
  it("create: carries a confirmed revision and nothing else under meta.preparation", () => {
    const parsed = createChatSchema.parse({ message: "Bygg", meta: { preparation: { revision: 2 } } });
    expect(parsed.meta?.preparation).toEqual({ revision: 2 });
    for (const preparation of [{ revision: 0 }, { revision: 1.5 }, { revision: "2" }, {}, { revision: 2, digest: "a".repeat(64) },
      { revision: 2, userId: "user-2" }, { revision: 2, projectId: "project-2" }, null, 2]) {
      expect(createChatSchema.safeParse({ message: "Bygg", meta: { preparation } }).success, JSON.stringify(preparation)).toBe(false);
    }
  });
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

  // Ägarbeslut 2026-12-11 (Hög som förval igen, H19 D1): ett nytt bygge utan
  // skickad nivå startar på Hög; följdmeddelanden får ingen förvald nivå här
  // (de läser chattens sparade nivå). Ett uttryckligt Mellan står kvar.
  it("defaults a new build without a tier to Hög and keeps an explicit Mellan", () => {
    const created = createChatSchema.parse({ message: "Build a site" });
    expect(created.modelId).toBe("premium");
    expect(createChatSchema.parse({ message: "Build a site", modelId: "max" }).modelId).toBe("max");
    expect(sendMessageSchema.parse({ message: "Change the title" }).modelId).toBeUndefined();
  });
});
