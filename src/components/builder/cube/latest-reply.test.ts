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

// Buggjakten på H29: kortet visade mer än tidslinjen visar kunden.
describe("latestConversationReply shows no more than the timeline shows the customer", () => {
  const messages = [builder("u1", "user", "Gör sidfoten mörkare"), builder("a1", "assistant", "Sidfoten är mörkare nu.")];

  it("skips the build outcome row written for the model, with its version ids", () => {
    const outcome = agent("build-outcome:ver_8f3a", "Byggresultat för version ver_8f3a. Versionen är klar. Bygget utgick från ver_77c1.", {
      anchorBuilderMessageId: "a1",
    });
    const rejected = agent("r2", "Byggresultat för version ver_8f3a. Alina avvisade den föreslagna åtgärden.", {
      anchorBuilderMessageId: "a1",
    });
    expect(latestConversationReply(messages, [outcome, rejected])).toEqual({
      from: "builder", id: "a1", text: "Sidfoten är mörkare nu.",
    });
  });

  it("reads the build engine's reply the way the build card does: no reasoning, code or technical paragraph", () => {
    const raw = [
      "<Thinking>Kunden vill ha mörkare sidfot, jag ändrar bg-slate-900.</Thinking>",
      "Sidfoten är mörkare nu.",
      "",
      "Tekniska detaljer: components/footer.tsx ändrades och en import rättades automatiskt.",
      "",
      'tsx file="components/footer.tsx"',
      'export function Footer() { return <footer className="bg-slate-900" />; }',
    ].join("\n");
    const latest = latestConversationReply([messages[0], builder("a2", "assistant", raw)], []);
    expect(latest).toEqual({ from: "builder", id: "a2", text: "Sidfoten är mörkare nu." });
  });

  it("has no reply from a build that is still streaming: the earlier reply stays", () => {
    const streaming: ChatMessage = { id: "a2", role: "assistant", content: "Jag börjar med att skriva om sidfoten", isStreaming: true };
    expect(latestConversationReply([...messages, builder("u2", "user", "Och menyn"), streaming], []))
      .toMatchObject({ id: "a1" });
    expect(latestConversationReply([...messages, builder("u2", "user", "Och menyn"), { ...streaming, isStreaming: false }], []))
      .toMatchObject({ id: "a2", text: "Jag börjar med att skriva om sidfoten" });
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
