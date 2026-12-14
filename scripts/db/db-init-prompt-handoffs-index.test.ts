import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..");
const dbInit = readFileSync(join(REPO_ROOT, "scripts/db/db-init.mjs"), "utf8");
const schema = readFileSync(join(REPO_ROOT, "src/lib/db/schema.ts"), "utf8");

// SM-219: the account cap for orders without a version (F07 step 5,
// `countedUnbilledOrders`) counts `prompt_handoffs` per account. A database set
// up by db-init lacked the per-user index the Drizzle schema declares.
describe("db-init creates every prompt_handoffs index the schema declares", () => {
  const declared = [...schema.matchAll(/index\("(idx_prompt_handoffs_[a-z_]+)"\)/g)].map((match) => match[1]);

  it("finds the schema's prompt_handoffs indexes", () => {
    expect(declared).toEqual(expect.arrayContaining(["idx_prompt_handoffs_user"]));
  });

  it.each(declared)("creates %s on prompt_handoffs", (name) => {
    expect(dbInit).toMatch(new RegExp(`CREATE INDEX IF NOT EXISTS ${name} ON prompt_handoffs\\(`));
  });
});
