// @vitest-environment node
/**
 * Kontraktet §7 prov 6 (L4 PR F): the sketch's effect manifest
 * `lib/site-effects.ts` is a pinned file. A first build carries the frozen
 * bytes whatever the model wrote; a follow-up keeps the base's own file.
 * No model, no database.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { COMPILE_SKETCH } from "@/lib/alina-library/sketch/test-helpers";
import { devLogAppend } from "@/lib/logging/dev-log";
import type { CodeFile } from "@/lib/gen/parser";
import {
  enforcePinnedFiles,
  mergeGeneratedProjectFiles,
  mergePinnedOutcomes,
  resolvePinnedFiles,
  type MergeGeneratedProjectFilesParams,
} from "./finalize-merge";

vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn(), devLogFinalizeSite: vi.fn() }));
vi.mock("@/lib/utils/debug", () => ({ warnLog: vi.fn(), debugLog: vi.fn(), infoLog: vi.fn(), errorLog: vi.fn() }));
vi.mock("@/lib/db/chat-repository-pg", () => {
  throw new Error("Project candidate preparation must not load the DB repository");
});
vi.mock("@/lib/observability/metrics", () => ({ incIngressEvent: vi.fn() }));

const FROZEN = renderSiteEffectsModule(COMPILE_SKETCH);
const pins = [{ path: SITE_EFFECTS_PATH, content: FROZEN }];
const digest = createHash("sha256").update(FROZEN).digest("hex");
const PAGE: CodeFile = {
  path: "app/page.tsx", language: "tsx",
  content: 'import { siteEffects } from "@/lib/site-effects";\nexport default function Page() { return <main data-motion={siteEffects.motion}>Kafé</main>; }',
};
const files = (filesJson: string) => JSON.parse(filesJson) as CodeFile[];
const effectsFiles = (filesJson: string) => files(filesJson).filter((file) => file.path.replace(/^\.\//, "") === SITE_EFFECTS_PATH);

/** As `prepareGeneratedProjectCandidate` calls it: the parsed model files are the original JSON too. */
const merge = (params: Omit<MergeGeneratedProjectFilesParams, "originalFilesJson" | "resolvedScaffold">) =>
  mergeGeneratedProjectFiles({ ...params, originalFilesJson: JSON.stringify(params.generatedFiles), resolvedScaffold: null });

function firstBuild(generatedFiles: CodeFile[]) {
  return merge({ chatId: "sketch-1", generatedFiles, previousFiles: undefined, pinnedFiles: pins });
}

beforeEach(() => vi.mocked(devLogAppend).mockClear());

describe("the sketch's pinned effect manifest on a first build", () => {
  it.each([
    ["changes it", [PAGE, { path: SITE_EFFECTS_PATH, content: FROZEN.replace('"marquee", enabled: false', '"marquee", enabled: true'), language: "ts" }]],
    ["rewrites it in another shape", [PAGE, { path: SITE_EFFECTS_PATH, content: "export const siteEffects = { motion: \"lively\" };", language: "ts" }]],
    ["omits it", [PAGE]],
  ] as const)("carries the frozen bytes when the model %s, and reports it restored", (_, generated) => {
    const result = firstBuild([...generated]);
    expect(effectsFiles(result.filesJson)).toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(result.pinnedFiles).toEqual([{ path: SITE_EFFECTS_PATH, digest, restored: true }]);
    expect(devLogAppend).toHaveBeenCalledWith("in-progress", expect.objectContaining({
      type: "pinned-file-restored", chatId: "sketch-1", paths: [SITE_EFFECTS_PATH],
    }));
    // The page's import resolves to the pinned file: nothing is stubbed in its place.
    expect(result.crossFileStubs.some((stub) => stub.missingImport.includes("site-effects"))).toBe(false);
    expect(files(result.filesJson).find((file) => file.path === "app/page.tsx")?.content).toBe(PAGE.content);
  });

  it("reports the file as not restored when the model wrote exactly the frozen bytes", () => {
    const result = firstBuild([PAGE, { path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(effectsFiles(result.filesJson)).toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(result.pinnedFiles).toEqual([{ path: SITE_EFFECTS_PATH, digest, restored: false }]);
    expect(devLogAppend).not.toHaveBeenCalledWith("in-progress", expect.objectContaining({ type: "pinned-file-restored" }));
  });

  it("keeps one file when the model wrote it twice under two spellings of the path", () => {
    const result = firstBuild([PAGE, { path: `./${SITE_EFFECTS_PATH}`, content: "export {}", language: "ts" },
      { path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(effectsFiles(result.filesJson)).toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(result.pinnedFiles).toEqual([{ path: SITE_EFFECTS_PATH, digest, restored: true }]);
  });

  it("changes nothing for a build without pins: no outcome key, the merge as before", () => {
    const result = merge({ chatId: "plain", generatedFiles: [PAGE], previousFiles: undefined });
    expect(result).not.toHaveProperty("pinnedFiles");
    expect(result.pinnedFiles).toBeUndefined();
  });
});

describe("the pinned effect manifest on a follow-up", () => {
  const base: CodeFile[] = [PAGE, { path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }];

  it("keeps the base's file when the follow-up's model rewrites it, and ignores pins handed to a follow-up", () => {
    const rewritten = FROZEN.replace('motion: "', 'motion: "off" ?? "');
    const result = merge({ chatId: "follow-1",
      generatedFiles: [{ path: SITE_EFFECTS_PATH, content: rewritten, language: "ts" }], previousFiles: base,
      pinnedFiles: [{ path: SITE_EFFECTS_PATH, content: "export {}" }] });
    expect(effectsFiles(result.filesJson)).toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(result.pinnedFiles).toEqual([{ path: SITE_EFFECTS_PATH, digest, restored: true }]);
  });

  it("pins nothing when the base's file is not in the shape Sajtmaskin writes (the customer's own code)", () => {
    const own = "export const siteEffects = { motion: 'lively', extra: true };";
    const previousFiles: CodeFile[] = [PAGE, { path: SITE_EFFECTS_PATH, content: own, language: "ts" }];
    expect(resolvePinnedFiles({ previousFiles, pinnedFiles: pins })).toEqual([]);
    const changed = "export const siteEffects = { motion: 'off' };";
    const result = merge({ chatId: "follow-2",
      generatedFiles: [{ path: SITE_EFFECTS_PATH, content: changed, language: "ts" }], previousFiles });
    expect(effectsFiles(result.filesJson).map((file) => file.content)).toEqual([changed]);
    expect(result).not.toHaveProperty("pinnedFiles");
  });

  it("keeps the base's file when the follow-up's model leaves it out", () => {
    const result = merge({ chatId: "follow-3",
      generatedFiles: [{ ...PAGE, content: PAGE.content.replace("Kafé", "Kafé Linnea") }], previousFiles: base });
    expect(effectsFiles(result.filesJson)).toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }]);
    expect(result.pinnedFiles).toEqual([{ path: SITE_EFFECTS_PATH, digest, restored: false }]);
  });
});

describe("the pinned file helpers", () => {
  it("appends a missing pin and replaces a different one in place", () => {
    const other: CodeFile = { path: "app/layout.tsx", content: "layout", language: "tsx" };
    expect(enforcePinnedFiles([other], pins)).toEqual({
      files: [other, { path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }],
      outcomes: [{ path: SITE_EFFECTS_PATH, digest, restored: true }],
    });
    expect(enforcePinnedFiles([{ path: SITE_EFFECTS_PATH, content: "x", language: "ts" }, other], pins).files)
      .toEqual([{ path: SITE_EFFECTS_PATH, content: FROZEN, language: "ts" }, other]);
    expect(enforcePinnedFiles([other], [])).toEqual({ files: [other], outcomes: [] });
  });

  it("merges outcomes per path: restored once any pass restored it", () => {
    const kept = { path: SITE_EFFECTS_PATH, digest, restored: false };
    expect(mergePinnedOutcomes([kept], undefined, [{ ...kept, restored: true }], [kept]))
      .toEqual([{ ...kept, restored: true }]);
    expect(mergePinnedOutcomes([kept], [kept])).toEqual([kept]);
  });
});
