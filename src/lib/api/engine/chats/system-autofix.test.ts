import { describe, expect, it } from "vitest";
import {
  readSystemAutofixCssErrors,
  SYSTEM_AUTOFIX_PART,
  systemAutofixPart,
  verifySystemAutofix,
} from "./system-autofix";

// SM-201 and SM-215: the server's own receipt for the builder's automatic
// CSS autofix. The client's label grants nothing; these checks decide.
const revision = "ab".repeat(16);
const broken = { path: "app/globals.css", content: ":root {\n  --brand: ;\n}\n" };
const clean = { path: "app/page.tsx", content: "export default function Page() { return <main />; }" };
const latest = { id: "v3", files_revision: revision };
const input = (overrides: Partial<Parameters<typeof verifySystemAutofix>[0]> = {}) => ({
  chatId: "chat_1",
  baseVersionId: "v3",
  latest,
  base: { versionId: "v3", filesRevision: revision, files: [clean, broken] },
  messages: [],
  ...overrides,
});

describe("verifySystemAutofix", () => {
  it("verifies the newest version's CSS errors and writes the repair prompt from the server's own findings", () => {
    const verified = verifySystemAutofix(input());
    expect(verified?.receipt).toEqual({ versionId: "v3", filesRevision: revision });
    expect(verified?.message).toContain("AUTO-FIX REQUEST — TARGETED REPAIR");
    expect(verified?.message).toContain("Issues detected: css errors.");
    expect(verified?.message).toContain("- [css] app/globals.css:2:2 empty-value (--brand): --brand: ;");
  });

  it.each([
    ["a base that is not the newest version", { baseVersionId: "v2" }],
    ["a base the server resolved to another version", { base: { versionId: "v2", filesRevision: revision, files: [broken] } }],
    ["files read at another revision", { base: { versionId: "v3", filesRevision: "cd".repeat(16), files: [broken] } }],
    ["a newest version without a revision", { latest: { id: "v3", files_revision: null } }],
    ["no newest version", { latest: undefined }],
    ["files without CSS errors", { base: { versionId: "v3", filesRevision: revision, files: [clean] } }],
    ["an unreadable chat history", { messages: null }],
    ["a receipt already on an earlier turn", {
      messages: [{ ui_parts: [systemAutofixPart({ versionId: "v3", filesRevision: revision })] }],
    }],
  ])("never verifies %s", (_label, overrides) => {
    expect(verifySystemAutofix(input(overrides as never))).toBeNull();
  });

  it("allows one system autofix per version and revision, not per chat", () => {
    const earlier = { ui_parts: [systemAutofixPart({ versionId: "v2", filesRevision: revision }), { type: "prompt-source" }] };
    expect(verifySystemAutofix(input({ messages: [earlier] }))).not.toBeNull();
    const otherRevision = { ui_parts: [systemAutofixPart({ versionId: "v3", filesRevision: "cd".repeat(16) })] };
    expect(verifySystemAutofix(input({ messages: [otherRevision] }))).not.toBeNull();
  });

  it("writes its receipt as one part type with the version and revision only", () => {
    expect(systemAutofixPart({ versionId: "v3", filesRevision: revision }))
      .toEqual({ type: SYSTEM_AUTOFIX_PART, versionId: "v3", filesRevision: revision });
  });

  it("lists at most twelve findings and says how many more there are", () => {
    const many = { path: "app/globals.css", content: Array.from({ length: 15 }, (_, i) => `--c${i}: ;`).join("\n") };
    const verified = verifySystemAutofix(input({ base: { versionId: "v3", filesRevision: revision, files: [many] } }));
    const lines = verified!.message.split("\n").filter((line) => line.startsWith("- [css]"));
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe("- [css] 3 more of the same kind");
  });
});

describe("readSystemAutofixCssErrors", () => {
  it("keeps errors only, never warnings", () => {
    const warningOnly = { path: "app/globals.css", content: ":root {\n  --a: red\n  --b: blue;\n}" };
    expect(readSystemAutofixCssErrors([warningOnly])).toEqual([]);
    expect(readSystemAutofixCssErrors([broken])).toHaveLength(1);
  });
});
