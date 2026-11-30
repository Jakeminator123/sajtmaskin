import { describe, expect, it, vi } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { getGuidedChoicesForFirstChat } from "./guided-chat-order";

// Run the real Drizzle query builder against a local pg driver stub.
const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { Pool } = await import("pg");
  const pool = new Pool();
  vi.spyOn(pool, "query").mockImplementation(query);
  return { db: drizzle(pool) };
});

describe("getGuidedChoicesForFirstChat", () => {
  const payload = { guidedChoices: DEFAULT_INIT_BUILD_CHOICES };
  it("binds both owners and the guided order to the actual project chat", async () => {
    query.mockResolvedValueOnce({ rows: [["chat", "guided-init", { ...payload, guidedChatId: "chat" }]] });
    expect(await getGuidedChoicesForFirstChat("project", "chat", "user")).toEqual(DEFAULT_INIT_BUILD_CHOICES);
    const [{ text }, args] = query.mock.lastCall!;
    expect(text).toContain('"prompt_handoffs"."project_id" = "app_projects"."id"');
    expect(text).toContain('"engine_chats"."project_id" = "app_projects"."id"');
    expect(text).toContain('"app_projects"."user_id" = $2');
    expect(text).toContain('"prompt_handoffs"."user_id" = $3');
    expect(text).toContain('"prompt_handoffs"."source" = $4');
    expect(args.slice(0, 4)).toEqual(["project", "user", "user", "guided-init"]);
    expect(text).toContain(`not ("prompt_handoffs"."payload" ? 'guidedChatId') or "engine_chats"."id" = "prompt_handoffs"."payload"->>'guidedChatId'`);
    expect(text).toContain('order by "engine_chats"."created_at" asc, "engine_chats"."id" asc');
  });

  it("withholds a legacy order from later chats, and ignores missing or malformed orders", async () => {
    for (const rows of [
      [["first-chat", "guided-init", payload]], [], [["chat", "guided-init", { guidedChoices: {} }]],
    ]) {
      query.mockResolvedValueOnce({ rows });
      expect(await getGuidedChoicesForFirstChat("project", "chat", "user")).toBeNull();
    }
  });
});
