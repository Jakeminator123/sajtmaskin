// @vitest-environment node
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The public handoff API (`GET /api/prompts/[id]`) reads and consumes rows
// through these two functions. Private rows of the same table must never be
// served or consumed there: `consumed_at` means something else to them (F07
// reads it as an admin's reopening). The driver records what reaches it.
const sent = vi.hoisted(() => ({ queries: [] as { text: string; params: unknown[] }[] }));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: drizzle(async (text: string, params: unknown[]) => {
    sent.queries.push({ text, params });
    return { rows: [] };
  }),
}));

import { BUILD_REQUEST_PREFIX } from "./build-request";
import { preparationConfirmationId, preparationDraftId } from "./build-preparation";
import { consumePromptHandoffForOwner, getPromptHandoffByIdForOwner } from "./projects";
import { unbilledOrderId } from "./unbilled-order-block";

const owner = { userId: "user-1", sessionId: "session-1" };

beforeEach(() => {
  sent.queries.length = 0;
});

describe("private rows in prompt_handoffs", () => {
  it.each([
    ["a build receipt", `${BUILD_REQUEST_PREFIX}${"a".repeat(64)}`],
    ["an F07 unbilled order", unbilledOrderId("user-1", "run-1")],
    ["a build basis draft", preparationDraftId("project-1")],
    ["a confirmed build basis", preparationConfirmationId("project-1", 1, "b".repeat(64))],
    ["a future private row type", "some-new-kind:1"],
  ])("never serves or consumes %s, without asking the database", async (_label, id) => {
    expect(await getPromptHandoffByIdForOwner(id, owner)).toBeNull();
    expect(await consumePromptHandoffForOwner(id, owner)).toBeNull();
    expect(sent.queries).toHaveLength(0);
  });

  it.each([
    ["a nanoid from createPromptHandoff", "V1StGXR8_Z5jdHi6B-myT"],
    ["a guided order", `guided_${"c".repeat(64)}`],
    ["an audit handoff", `audit_${"d".repeat(64)}`],
  ])("still reads and consumes %s for its owner", async (_label, id) => {
    await getPromptHandoffByIdForOwner(id, owner);
    await consumePromptHandoffForOwner(id, owner);

    expect(sent.queries).toHaveLength(2);
    expect(sent.queries[0]!.text).toMatch(/^select .* from "prompt_handoffs" where/);
    expect(sent.queries[1]!.text).toMatch(/^update "prompt_handoffs" set "consumed_at" = \$1 where/);
    for (const query of sent.queries) expect(query.params).toContain(id);
  });
});
