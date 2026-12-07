import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { LATEST_REPLY_MAX_CHARS, latestConversationReply, plainReplyText } from "./latest-reply";

function builder(id: string, role: "user" | "assistant", content: string): ChatMessage {
  return { id, role, content };
}

function agent(id: string, content: string, extra: Partial<OpenClawMessage> = {}): OpenClawMessage {
  return { id, role: "assistant", content, timestamp: 1, kind: "chat", ...extra };
}

describe("latestConversationReply", () => {
  it("is null without any reply", () => {
    expect(latestConversationReply([builder("u1", "user", "Gör sidan blå")], [])).toBeNull();
  });

  it("takes the last reply in the order the timeline draws, from Alina or the build engine", () => {
    const messages = [builder("u1", "user", "Hej"), builder("a1", "assistant", "Versionen är klar.")];
    expect(latestConversationReply(messages, [])).toEqual({ from: "builder", id: "a1", text: "Versionen är klar." });

    // Alina answered after the build engine's message.
    const reply = agent("r1", "Snyggt! Ska vi inte också rätta kontrastsidan?", { anchorBuilderMessageId: "a1" });
    expect(latestConversationReply(messages, [reply])).toMatchObject({ from: "agent", id: "r1" });
  });

  it("skips Alina's internal rows, empty replies and her action blocks", () => {
    const messages = [builder("u1", "user", "Hej"), builder("a1", "assistant", "Klart.")];
    const internal = agent("i1", "[Byggresultat] ready", { kind: "internal", anchorBuilderMessageId: "a1" });
    const empty = agent("e1", "   ", { anchorBuilderMessageId: "a1" });
    expect(latestConversationReply(messages, [internal, empty])).toMatchObject({ id: "a1" });

    const withAction = agent(
      "x1",
      'Jag lägger in det nu.\n<openclaw-action>{"type":"start_build"}</openclaw-action>',
      { anchorBuilderMessageId: "a1" },
    );
    const latest = latestConversationReply(messages, [withAction]);
    expect(latest?.text).toBe("Jag lägger in det nu.");
  });
});

describe("plainReplyText", () => {
  it("turns markdown into one short line of text", () => {
    expect(plainReplyText("## Klart\n\n- **Rubriken** är ny\n- Se [sidan](https://x.se)\n\n```tsx\nconst a = 1;\n```"))
      .toBe("Klart Rubriken är ny Se sidan");
  });

  it("shortens a long reply at a word", () => {
    const text = plainReplyText(`${"ord ".repeat(200)}slut`);
    expect(text.length).toBeLessThanOrEqual(LATEST_REPLY_MAX_CHARS + 2);
    expect(text.endsWith(" …")).toBe(true);
  });
});
