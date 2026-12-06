import { describe, expect, it } from "vitest";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { buildVersionSnapshotSourcePart } from "@/lib/gen/context/version-snapshot-source";
import type { CodeFile } from "@/lib/gen/parser";
import { mergeVersionFilesWithWarnings } from "@/lib/gen/version-file-merge";
import { buildFollowUpVersionContext } from "./follow-up-version-context";

const chatId = "navigator-chat";
const headerPath = "components/header.tsx";
const revision = (version: number) => version.toString(16).padStart(32, "0");
const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
const header = (content: string) => file(headerPath, content);
const makeVersion = (n: number, files: CodeFile[], fields: Partial<Version> = {}): Version => ({
  id: "v" + n,
  chat_id: chatId,
  message_id: "m" + n,
  version_number: n,
  files_json: JSON.stringify(files),
  files_revision: revision(n),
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
  ui_parts: source ? [buildVersionSnapshotSourcePart("v" + n, {
    versionId: "v" + source,
    filesRevision: revision(source),
  })] : null,
  token_count: null,
  created_at: "",
  ...fields,
});

const layout = file("app/layout.tsx", 'import { Header } from "@/components/header"');
const activeFiles = [layout, header('<header><a href="/news">Latest news</a></header>')];
const newest = makeVersion(9, activeFiles);
const userRequest = "backa lite jag vill ha två knappr sports navigator eller buiness navigator knalten med logga skall vara kvar";
const render = (versions: Version[], messages: Message[], maxChars = 4_000, activeFilesRevision = revision(9)) =>
  buildFollowUpVersionContext({
    chatId,
    activeVersionId: newest.id,
    activeFilesRevision,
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
      assistant(9, 2, { content: "Rolled back to snapshot from version 2." }),
    ]);
    expect(result).toContain("Original navigator header");
    expect(result).not.toContain("Abandoned navigator header");
  });

  it("offers a verified header as reference while merging the requested header onto the latest footer", () => {
    const historicalHeader = header('<header><a href="/sports">Sports Navigator</a></header>');
    const historicalFooter = file("components/footer.tsx", "<footer>Archive address</footer>");
    const activeFooter = { ...historicalFooter, content: "<footer>Correct new address</footer>" };
    const active = [...activeFiles, activeFooter];
    const current = makeVersion(9, active);
    const previous = makeVersion(2, [layout, historicalHeader, historicalFooter]);
    const input = {
      chatId, activeVersionId: current.id, activeFilesRevision: revision(9),
      versions: [current, previous], messages: [assistant(9, 2)], activeFiles: active,
      userRequest: "Återställ components/header.tsx från tidigare version och behåll ändringen i sidfoten", maxChars: 4_000,
    };

    const context = buildFollowUpVersionContext(input);
    expect(context).toContain(historicalHeader.content);
    expect(context).not.toContain(historicalFooter.content);
    expect(context).toContain("keep the active project and unrelated changes intact");
    expect(buildFollowUpVersionContext({ ...input, messages: [assistant(9)] })).toBe("");

    const { files, warnings } = mergeVersionFilesWithWarnings(active, [historicalHeader], {
      checkCompleteness: true, rejectDroppedStructuralElements: true,
    });
    expect(files).toEqual([layout, activeFooter, historicalHeader]);
    expect(warnings).toEqual([]);
  });

  it("requires a changed mounted target and omits the historical footer in the same file", () => {
    const page = (headerText: string, footerText: string) => file("app/page.tsx",
      `export default function Page(){return <main><header>${headerText}</header><footer>${footerText}</footer></main>;}`);
    const currentPage = page("Ny navigering", "Ny adress");
    const footerOnly = page("Ny navigering", "Tidigare adress");
    const historicalPage = page("Sports Navigator", "Äldre adress");
    const input = {
      chatId, activeVersionId: "v9", activeFilesRevision: revision(9),
      versions: [makeVersion(9, [currentPage]), makeVersion(4, [footerOnly]), makeVersion(3, [historicalPage]),
        makeVersion(8, [page("Annan gren", "Annan adress")])],
      messages: [assistant(9, 4), assistant(4, 3)], activeFiles: [currentPage], maxChars: 4_000,
      userRequest: "Återställ header från en tidigare version och behåll ändringen i sidfoten.",
    };

    const context = buildFollowUpVersionContext(input);
    expect(context).toContain('Version 3 · "app/page.tsx"');
    expect(context).toContain("<header>Sports Navigator</header>");
    expect(context).not.toMatch(/<footer>|Äldre adress|Tidigare adress|Version 4/);
    expect(input.activeFiles).toEqual([currentPage]);
    expect(buildFollowUpVersionContext({ ...input, versions: input.versions.slice(0, 2) })).toBe("");
    expect(buildFollowUpVersionContext({ ...input, userRequest: "Återställ header från v4." })).toBe("");
    expect(buildFollowUpVersionContext({ ...input, userRequest: "Återställ header från v3." })).toBe(context);

    for (const userRequest of [
      "Återställ header från förra versionen.",
      "Återställ header från den föregående versionen.",
      "Återställ header från den närmast föregående versionen.",
      "Restore the header from the previous version.",
      "Restore the header from the prior version.",
      "Restore the header from last version.",
    ]) {
      expect(buildFollowUpVersionContext({ ...input, userRequest })).toBe("");
      const versions = input.versions.map((version) => version.id === "v4"
        ? makeVersion(4, [page("Grenens föregångare", "Tidigare adress")]) : version);
      const preceding = buildFollowUpVersionContext({ ...input, versions, userRequest });
      expect(preceding).toContain('Version 4 · "app/page.tsx"');
      expect(preceding).not.toMatch(/Annan gren|Sports Navigator/);
    }
    expect(buildFollowUpVersionContext({ ...input, userRequest: "Restore the header from an earlier version." })).toBe(context);
    expect(buildFollowUpVersionContext({ ...input, userRequest: "Restore the header from a previous version." })).toBe(context);
    expect(buildFollowUpVersionContext({ ...input, userRequest: "Restore the header from that earlier version." })).toBe("");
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

  it("stops at legacy markers, restore text, or F3 and quick-edit anchors without a revision", () => {
    const prior = makeVersion(2, [header("Parent navigator logo")]);
    const anchored = { ...newest, parent_version_id: prior.id };
    expect(render([{ ...anchored, lifecycle_stage: "integrations", message_id: null }, prior], [])).toBe("");
    expect(render([{ ...anchored, edit_kind: "quick_edit" }, prior], [assistant(9)])).toBe("");
    expect(render([{ ...anchored, edit_kind: "restore" }, prior], [
      assistant(9, undefined, { content: "Rolled back to snapshot from version 2." }),
    ])).toBe("");
    expect(render([newest, prior], [
      assistant(9, undefined, { ui_parts: [{ type: "version-snapshot-source", versionId: "v9", sourceVersionId: "v2" }] }),
    ])).toBe("");
  });

  it("stops on an in-place source rewrite and rejects a stale read of the active base", () => {
    const v2 = makeVersion(2, [header("Version 2 original navigator")]);
    const v1 = makeVersion(1, [header("Original navigator logo")]);
    const rewritten = makeVersion(1, [header("Unrelated content overwritten in-place")], {
      files_revision: revision(10),
    });
    const messages = [assistant(9, 2), assistant(2, 1)];
    expect(render([newest, v2, v1], messages)).toContain("Original navigator logo");
    const result = render([newest, v2, rewritten], messages);
    expect(result).toContain("Version 2 original navigator");
    expect(result).not.toContain("overwritten in-place");
    expect(render([newest, v2, v1], messages, 4_000, revision(10))).toBe("");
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
