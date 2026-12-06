import { describe, expect, it } from "vitest";
import { alinaConversation, demoAlinaScope } from "./alina-scope";

describe("Alina's server-owned conversation keys", () => {
  it("separates owners, projects, and chats, including identical display names", () => {
    const key = alinaConversation("one", "builder", "project", "chat");
    expect(alinaConversation("one", "builder", "project", "chat")).toBe(key);
    for (const [user, project, chat] of [
      ["two", "project", "chat"],
      ["one", "other", "chat"],
      ["one", "project", "two"],
    ]) {
      expect(alinaConversation(user, "builder", project, chat)).not.toBe(key);
    }
  });
  it("rejects invented or cross-user demo IDs, and starts a fresh run after reset", () => {
    const first = demoAlinaScope("one", undefined, "test-key")!;
    expect(demoAlinaScope("one", first.ticket, "test-key")).toEqual(first);
    expect(demoAlinaScope("two", first.ticket, "test-key")).toBeNull();
    expect(demoAlinaScope("one", "a-client-picked-id", "test-key")).toBeNull();
    expect(demoAlinaScope("one", undefined, "test-key")!.user).not.toBe(first.user);
  });
});
