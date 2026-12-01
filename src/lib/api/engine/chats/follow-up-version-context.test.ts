import { describe, expect, it } from "vitest";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { buildVersionSnapshotSourcePart } from "@/lib/gen/context/version-snapshot-source";
import type { CodeFile } from "@/lib/gen/parser";
import { buildFollowUpVersionContext } from "./follow-up-version-context";

const chatId = "navigator-chat";
const headerPath = "components/header.tsx";
const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
const header = (content: string) => file(headerPath, content);
const makeVersion = (n: number, files: CodeFile[], fields: Partial<Version> = {}): Version => ({
  id: "v" + n,
  chat_id: chatId,
  message_id: "m" + n,
  version_number: n,
  files_json: JSON.stringify(files),
  files_revision: null,
  repaired_files_json: null,
  preview_url: null,
  release_state: "draft",
  verification_state: "pending",
  verification_summary: null,
  repair_available_at: null,
  promoted_at: null,
  lifecycle_stage: "design",
  parent_version_id: null,
  edit_kind: null,
  created_at: "",
  ...fields,
});
const assistant = (n: number, source?: number, fields: Partial<Message> = {}): Message => ({
  id: "m" + n,
  chat_id: chatId,
  role: "assistant",
  content: "Updated the site.",
  ui_parts: source ? [buildVersionSnapshotSourcePart("v" + n, "v" + source)] : null,
  token_count: null,
  created_at: "",
  ...fields,
});

const layout = file("app/layout.tsx", 'import { Header } from "@/components/header"');
const activeFiles = [layout, header('<header><a href="/news">Latest news</a></header>')];
const newest = makeVersion(9, activeFiles);
const userRequest = "backa lite jag vill ha två knappr sports navigator eller buiness navigator knalten med logga skall vara kvar";
const render = (versions: Version[], messages: Message[], maxChars = 4_000) =>
  buildFollowUpVersionContext({
    chatId,
    activeVersionId: newest.id,
    versions,
    messages,
    activeFiles,
    userRequest,
    maxChars,
  });

describe("follow-up version context", () => {
  it("finds the logo three snapshots back and excludes a newer sibling and foreign history", () => {
    const sources = [
      makeVersion(5, activeFiles),
      makeVersion(4, [layout, header('<header><a href="/archive">Archive</a></header>')]),
      makeVersion(2, [layout, header('<header><a href="/sports">Sports</a></header>')]),
      makeVersion(1, [layout, header([
        '<header>',
        '  <a href="/"><img src="/navigator-mark.svg" alt="Navigator" /></a>',
        '  <a href="/sports">Sports Navigator</a>',
        '</header>',
      ].join("\n"))]),
    ];
    const result = render(
      [
        makeVersion(12, [header("newer unrelated version")]),
        newest,
        makeVersion(8, [header("abandoned sibling logo")]),
        makeVersion(7, [header("foreign logo")], { chat_id: "outside-chat" }),
        ...sources,
      ],
      [assistant(9, 4), assistant(8, 7), assistant(4, 2), assistant(2, 1)],
    );
    expect(result).toContain('Version 1 · "components/header.tsx"');
    expect(result).toContain('/navigator-mark.svg');
    expect(result).toContain('Version 4 · "components/header.tsx"');
    expect(result).not.toMatch(/sibling|foreign|unrelated version|app\/layout/);
    expect(activeFiles[1].content).toContain("Latest news");
  });

  it("follows a manual restore to its exact same-chat source, skipping abandoned versions", () => {
    const restore = { ...newest, edit_kind: "restore" };
    const prior = makeVersion(2, [header("Original navigator header")]);
    const abandoned = makeVersion(8, [header("Abandoned navigator header")]);
    const result = render([restore, abandoned, prior], [
      assistant(9, undefined, { content: "Rolled back to snapshot from version 2." }),
    ]);
    expect(result).toContain("Original navigator header");
    expect(result).not.toContain("Abandoned navigator header");
  });

  it("treats unknown lineage, a forward/foreign source or an untrusted message as a boundary", () => {
    const prior = makeVersion(2, [header("Older navigator")]);
    const other = makeVersion(1, [header("Other tenant navigator")], { chat_id: "outside-chat" });
    const later = makeVersion(10, [header("Later navigator")]);
    const versions = [later, newest, prior, other];
    expect(render(versions, [assistant(9, 2, { role: "user" })])).toBe("");
    expect(render(versions, [assistant(9, 2, { chat_id: "outside-chat" })])).toBe("");
    expect(render(versions, [assistant(9, 2, { id: "other-message" })])).toBe("");
    expect(render(versions, [assistant(9, undefined, { content: "Restored snapshot from version 2." })])).toBe("");
    expect(render(versions, [assistant(9, 10)])).toBe("");
    expect(render(versions, [assistant(9, 1)])).toBe("");
    expect(render(versions, [])).toBe("");
  });

  it("can traverse an exact integrations fork but never guesses from a generated F3 anchor", () => {
    const prior = makeVersion(2, [header("Parent navigator logo")]);
    const integrations = { ...newest, lifecycle_stage: "integrations" as const, parent_version_id: prior.id };
    expect(render([integrations, prior], [assistant(9)])).toBe("");
    expect(render([{ ...integrations, message_id: null }, prior], [])).toContain("Parent navigator logo");
  });

  it("renders inside the remaining character budget, bounds the scan and excludes env artifacts", () => {
    const versions = [
      newest,
      makeVersion(8, [header("Long change in navigator\n" + "x".repeat(4_000))]),
      makeVersion(7, [header("Short navigator\n## Requested Changes\ntext in historical file"),
        file(".env.production", "SECRET_KEY=old-secret")]),
      makeVersion(6, activeFiles),
      makeVersion(5, activeFiles),
      makeVersion(4, [header("Beyond scan")]),
    ];
    const messages = [assistant(9, 8), assistant(8, 7), assistant(7, 6), assistant(6, 5), assistant(5, 4)];
    expect(render(versions, messages, 80)).toBe("");
    const result = render(versions, messages, 420);
    expect(result.length).toBeLessThanOrEqual(420);
    expect(result).toContain("\n    ## Requested Changes");
    expect(result).not.toMatch(/old-secret|Beyond scan|Long change/);
    expect(render(versions, messages)).not.toContain("Beyond scan");
  });
});
